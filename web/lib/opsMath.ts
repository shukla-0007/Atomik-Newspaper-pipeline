// The admin page's health and spending panel (user decision, 2026-10-24): the
// rules that turn raw numbers into green / amber / red, and the parsing of
// Anthropic's and X's own usage answers. Pure: no database, no network, so
// tests/unit.test.ts checks every rule.

export type Health = "ok" | "warn" | "bad" | "unknown";
export interface Verdict {
  health: Health;
  text: string;
}

export interface JobRunRow {
  job: string;
  status: "running" | "ok" | "failed";
  startedAt: string;
  finishedAt: string | null;
  detail: Record<string, unknown> | null;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "40 min ago", "5 h ago", "3 days ago". */
export function ago(iso: string, now: Date): string {
  const ms = Math.max(0, now.getTime() - Date.parse(iso));
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / MINUTE))} min ago`;
  if (ms < 2 * DAY) return `${Math.round(ms / HOUR)} h ago`;
  return `${Math.round(ms / DAY)} days ago`;
}

const since = (iso: string | undefined, now: Date) => (iso ? now.getTime() - Date.parse(iso) : Infinity);
const stuck = (run: JobRunRow | undefined, now: Date, limitMs: number) => run?.status === "running" && since(run.startedAt, now) > limitMs;

/** Feed collection runs every 4 hours. */
export function collectHealth(latest: JobRunRow | undefined, lastOk: string | undefined, now: Date): Verdict {
  if (!latest && !lastOk) return { health: "unknown", text: "No collection recorded yet." };
  if (stuck(latest, now, 30 * MINUTE)) return { health: "bad", text: `Started ${ago(latest!.startedAt, now)} and never finished.` };
  const okAgo = since(lastOk, now);
  const last = lastOk ? `Last successful run ${ago(lastOk, now)}.` : "No successful run yet.";
  if (okAgo <= 5 * HOUR) return latest?.status === "failed" ? { health: "warn", text: `The latest run failed. ${last}` } : { health: "ok", text: last };
  if (okAgo <= 9 * HOUR) return { health: "warn", text: `${last} It should run every 4 hours.` };
  return { health: "bad", text: `${last} It should run every 4 hours.` };
}

/** A papers run (run.ts): the weekly build, or one started by hand. */
export function papersHealth(latest: JobRunRow | undefined, lastOkPaid: string | undefined, activeReaders: number, now: Date): Verdict {
  if (!latest) return activeReaders ? { health: "warn", text: "No papers run recorded yet." } : { health: "unknown", text: "No papers run recorded yet." };
  const d = latest.detail ?? {};
  const num = (k: string) => (typeof d[k] === "number" ? (d[k] as number) : 0);
  if (stuck(latest, now, 3 * HOUR)) return { health: "bad", text: `A run started ${ago(latest.startedAt, now)} and never finished: it crashed or was stopped.` };
  if (latest.status === "running") return { health: "ok", text: `Running now (started ${ago(latest.startedAt, now)}).` };
  let verdict: Verdict;
  if (latest.status === "failed") {
    const why = typeof d.error === "string" ? d.error : num("failed") ? `${num("failed")} paper(s) failed` : "see the run log";
    verdict = { health: "bad", text: `The latest run failed (${why}).` };
  } else if (num("failed") || num("fallback")) {
    verdict = { health: "warn", text: `Latest run: ${num("built")} built, ${num("fallback")} fallback edition(s), ${num("failed")} failed.` };
  } else {
    verdict = { health: "ok", text: `Latest run ${ago(latest.finishedAt ?? latest.startedAt, now)}: ${num("built")} paper(s) built.` };
  }
  // Once papers are paid for, a week without a paid run means readers went without.
  if (activeReaders > 0 && lastOkPaid && since(lastOkPaid, now) > 8 * DAY) return { health: "bad", text: `No paid run for ${Math.round(since(lastOkPaid, now) / DAY)} days. ${verdict.text}` };
  if (activeReaders > 0 && !lastOkPaid && verdict.health === "ok") return { health: "warn", text: `${verdict.text} No paid (Claude) run yet.` };
  return verdict;
}

/** The weekly database backup (GitHub Actions). */
export function backupHealth(latest: JobRunRow | undefined, lastOk: string | undefined, now: Date): Verdict {
  if (!latest && !lastOk) return { health: "warn", text: "No backup yet. Set BACKUP_PASSPHRASE and run it once." };
  if (latest?.status === "failed") return { health: "bad", text: `The latest backup failed${lastOk ? `; the last good one was ${ago(lastOk, now)}` : ""}.` };
  if (since(lastOk, now) <= 8 * DAY) return { health: "ok", text: `Last backup ${ago(lastOk!, now)}.` };
  return { health: "bad", text: lastOk ? `Last backup ${ago(lastOk, now)}; it should run every Monday.` : "No successful backup yet." };
}

/** Space used against a plan's limit. */
export function usageHealth(usedBytes: number, limitBytes: number): Verdict {
  const pct = (usedBytes / limitBytes) * 100;
  const text = `${formatBytes(usedBytes)} of ${formatBytes(limitBytes)} (${pct < 1 ? "<1" : Math.round(pct)}%).`;
  return { health: pct < 70 ? "ok" : pct < 90 ? "warn" : "bad", text };
}

/** Credit left, in weeks of papers at the recent rate. */
export function creditHealth(remainingUsd: number | undefined, weeklyNeedUsd: number): Verdict {
  if (remainingUsd === undefined) return { health: "unknown", text: "Add your top-ups below to see an estimate." };
  if (remainingUsd <= 0) return { health: "bad", text: `About ${usd(remainingUsd)} left: top up before the next run.` };
  if (weeklyNeedUsd <= 0) return { health: "ok", text: `About ${usd(remainingUsd)} left.` };
  const weeks = remainingUsd / weeklyNeedUsd;
  const text = `About ${usd(remainingUsd)} left, roughly ${weeks < 1 ? "less than one week" : `${Math.floor(weeks)} week${Math.floor(weeks) === 1 ? "" : "s"}`} of papers at the recent rate.`;
  return { health: weeks < 1 ? "bad" : weeks < 3 ? "warn" : "ok", text };
}

export function usd(n: number): string {
  if (n !== 0 && Math.abs(n) < 0.01) return n < 0 ? "-<$0.01" : "<$0.01";
  return `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;
}

export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(0, Math.round(n / 1e3))} KB`;
}

/** The pipeline's stage names (src/lib/usage.ts stageOf), in plain words, in paper order. */
export const STAGES: { key: string; label: string }[] = [
  { key: "interests-from-x", label: "Working out interests from X" },
  { key: "select", label: "Choosing the week's stories" },
  { key: "stories", label: "Finding items on the same story" },
  { key: "write", label: "Writing the paper" },
  { key: "write-repair", label: "Rewriting broken sections" },
  { key: "refill", label: "Filling gaps" },
  { key: "factcheck", label: "Fact-checking" },
  { key: "pictures", label: "Picture desk (search and choice)" },
  { key: "shorten", label: "Shortening sentences to fit" },
];
export function stageLabel(key: string): string {
  return STAGES.find((s) => s.key === key)?.label ?? key;
}
export function stageOrder(key: string): number {
  const i = STAGES.findIndex((s) => s.key === key);
  return i < 0 ? STAGES.length : i;
}

const MODEL_NAMES: Record<string, string> = {
  "claude-haiku-4-5": "Haiku 4.5",
  "claude-sonnet-5": "Sonnet 5",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-opus-5": "Opus 5",
  "claude-opus-5-5": "Opus 5.5",
  "claude-opus-4-8": "Opus 4.8",
};
export const modelName = (id: string) => MODEL_NAMES[id] ?? id;

// --- Anthropic's cost report (GET /v1/organizations/cost_report) ---
// Amounts are decimal strings in cents: "123.45" means $1.23.
export interface CostReportPage {
  data: { starting_at: string; ending_at: string; results: { amount: string; workspace_id?: string | null; model?: string | null; cost_type?: string | null }[] }[];
  has_more: boolean;
  next_page: string | null;
}
export interface AnthropicSpend {
  monthUsd: number; // the whole organisation, this calendar month (UTC days)
  workspaceMonthUsd?: number; // just the newspaper's workspace, when its id is set
  sinceUsd: number; // the whole organisation since `sinceIso`
  byModelMonth: Record<string, number>;
  byDay: { date: string; usd: number }[]; // this month
}
export function sumCostReport(pages: CostReportPage[], monthStartIso: string, sinceIso: string, workspaceId?: string): AnthropicSpend {
  const out: AnthropicSpend = { monthUsd: 0, sinceUsd: 0, byModelMonth: {}, byDay: [], ...(workspaceId ? { workspaceMonthUsd: 0 } : {}) };
  const monthStart = Date.parse(monthStartIso);
  const sinceStart = Date.parse(sinceIso);
  for (const page of pages) {
    for (const bucket of page.data) {
      const start = Date.parse(bucket.starting_at);
      let dayUsd = 0;
      for (const r of bucket.results) {
        const dollars = Number(r.amount) / 100;
        if (!Number.isFinite(dollars)) continue;
        if (start >= sinceStart) out.sinceUsd += dollars;
        if (start < monthStart) continue;
        dayUsd += dollars;
        out.monthUsd += dollars;
        if (workspaceId && r.workspace_id === workspaceId) out.workspaceMonthUsd! += dollars;
        const model = r.model ?? (r.cost_type === "web_search" ? "web search" : "other");
        out.byModelMonth[model] = (out.byModelMonth[model] ?? 0) + dollars;
      }
      if (start >= monthStart) out.byDay.push({ date: bucket.starting_at.slice(0, 10), usd: dayUsd });
    }
  }
  return out;
}

// --- X's usage endpoint (GET /2/usage/tweets): posts read this billing cycle ---
export interface XUsage {
  postsUsed: number;
  postsCap?: number;
  resetDay?: number;
}
export function parseXUsage(json: unknown): XUsage | undefined {
  const data = (json as { data?: Record<string, unknown> } | null)?.data;
  if (!data) return undefined;
  const used = Number(data.project_usage);
  if (!Number.isFinite(used)) return undefined;
  const cap = Number(data.project_cap);
  const reset = Number(data.cap_reset_day);
  return { postsUsed: used, ...(Number.isFinite(cap) && cap > 0 ? { postsCap: cap } : {}), ...(Number.isInteger(reset) && reset > 0 ? { resetDay: reset } : {}) };
}

// Each website handle check that finds an account returns one user: $0.01 (lib/x.ts).
export const X_HANDLE_CHECK_USD = 0.01;

// --- Top-ups ---
export const TOP_UP_SERVICES = { anthropic: "Claude (Anthropic)", x: "X" } as const;
export type TopUpService = keyof typeof TOP_UP_SERVICES;

// Why a top-up wasn't saved. The page shows the message for a code, never text from the address bar.
export const TOP_UP_ERRORS = {
  service: "Choose Claude or X.",
  amount: "Enter the amount in US dollars, for example 50 or 49.99.",
  date: "Enter the date you paid (not in the future).",
} as const;
export type TopUpError = keyof typeof TOP_UP_ERRORS;

export function parseTopUp(
  form: { service: unknown; amount: unknown; paidOn: unknown; note: unknown },
  today: string
): { ok: true; value: { service: TopUpService; amountUsd: number; paidOn: string; note: string | null } } | { ok: false; error: TopUpError } {
  const service = String(form.service ?? "");
  if (!(service in TOP_UP_SERVICES)) return { ok: false, error: "service" };
  const raw = String(form.amount ?? "").trim().replace(/^\$/, "");
  const amount = Number(raw);
  if (!/^\d+(\.\d{1,2})?$/.test(raw) || amount <= 0 || amount > 100_000) return { ok: false, error: "amount" };
  const paidOn = String(form.paidOn ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || Number.isNaN(Date.parse(paidOn)) || paidOn > today || paidOn < "2026-01-01") return { ok: false, error: "date" };
  const note = String(form.note ?? "").trim().slice(0, 200);
  return { ok: true, value: { service: service as TopUpService, amountUsd: Math.round(amount * 100) / 100, paidOn, note: note || null } };
}

/** "2026-10-24": today's date in a time zone. */
export function dateIn(timeZone: string, now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** What a run of papers usually costs: the average of the latest few paid runs. */
export function weeklyNeed(paidRunTotals: number[], take = 4): number {
  const recent = paidRunTotals.slice(0, take);
  return recent.length ? recent.reduce((n, t) => n + t, 0) / recent.length : 0;
}

// --- Stages across papers (issues.usage.byStage, written by the pipeline) ---
export interface StageRow {
  key: string;
  label: string;
  calls: number;
  costUsd: number;
  webSearches: number;
  models: string[];
}
type SavedStage = { calls?: unknown; costUsd?: unknown; webSearches?: unknown; models?: unknown };
export function aggregateStages(papers: (Record<string, SavedStage> | null | undefined)[]): StageRow[] {
  const by = new Map<string, StageRow>();
  for (const stages of papers) {
    for (const [key, s] of Object.entries(stages ?? {})) {
      const row = by.get(key) ?? { key, label: stageLabel(key), calls: 0, costUsd: 0, webSearches: 0, models: [] };
      row.calls += Number(s.calls) || 0;
      row.costUsd += Number(s.costUsd) || 0;
      row.webSearches += Number(s.webSearches) || 0;
      for (const m of Array.isArray(s.models) ? s.models : []) if (typeof m === "string" && !row.models.includes(m)) row.models.push(m);
      by.set(key, row);
    }
  }
  return [...by.values()].sort((a, b) => stageOrder(a.key) - stageOrder(b.key) || b.costUsd - a.costUsd);
}
