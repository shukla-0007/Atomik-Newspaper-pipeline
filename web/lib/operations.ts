import "server-only";
import { db } from "./db";
import {
  aggregateStages,
  ago,
  backupHealth,
  collectHealth,
  creditHealth,
  papersHealth,
  parseXUsage,
  sumCostReport,
  usageHealth,
  weeklyNeed,
  X_HANDLE_CHECK_USD,
  type AnthropicSpend,
  type CostReportPage,
  type JobRunRow,
  type StageRow,
  type TopUpService,
  type Verdict,
  type XUsage,
} from "./opsMath";

// The admin page's health and spending panel (user decision, 2026-10-24).
// Everything comes from the shared database (what each job recorded, what each
// paper cost), plus two optional outside sources, each cached for a while:
// Anthropic's own cost report (needs ANTHROPIC_ADMIN_KEY, an Admin API key) and
// X's usage counter (the X_API_BEARER_TOKEN the site already has). Neither
// Anthropic nor X lets other programs read the remaining credit, so the
// operator logs each top-up and the page estimates what's left.

const TZ = "Asia/Kolkata";
// Supabase plan limits (pricing page, checked 2026-10-21). SUPABASE_PLAN=pro after upgrading.
const PLAN_LIMITS = { free: { db: 500e6, storage: 1e9 }, pro: { db: 8e9, storage: 100e9 } };

export interface RunRow {
  date: string;
  papers: number;
  built: number;
  fallback: number;
  failed: number;
  claudeUsd: number;
  xUsd: number;
  paid: boolean;
  minutes?: number;
}
export interface ReaderSpendRow {
  readerCode: string;
  name: string;
  papers: number;
  claudeUsd: number;
  xUsd: number;
  lastDate: string;
}
export interface TopUp {
  id: string;
  service: TopUpService;
  amountUsd: number;
  paidOn: string;
  note: string | null;
  addedBy: string;
}
export interface Credit {
  service: TopUpService;
  topUpsUsd: number;
  spentUsd?: number;
  spentSource: string;
  verdict: Verdict;
}
export interface HealthRow {
  part: string;
  verdict: Verdict;
}
export interface SystemReport {
  generatedAt: string;
  migrationMissing: boolean; // migration 004 isn't applied yet
  health: HealthRow[];
  totals: { month: string; claudeMonth: number; xMonth: number; papersMonth: number; claudeAll: number; xAll: number; papersAll: number; handleChecksMonth: number; handleChecksAll: number };
  runs: RunRow[];
  readers: ReaderSpendRow[];
  stagesLastRun: { date?: string; rows: StageRow[] };
  stagesAll: StageRow[];
  anthropic: { configured: boolean; error?: string; spend?: AnthropicSpend; workspaceSet: boolean };
  x: { configured: boolean; error?: string; usage?: XUsage };
  credits: Credit[];
  topUps: TopUp[];
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : undefined);

/** "2026-10-01": the first day of this month in IST (editions are dated in IST). */
function monthStartIst(now: Date): string {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit" }).format(now).split("-");
  return `${y}-${m}-01`;
}

async function tablesReady() {
  const { rows } = await db().query(
    `select to_regclass('public.job_runs') is not null as ops,
            to_regclass('public.x_handle_checks') is not null as checks,
            to_regclass('storage.objects') is not null as storage,
            to_regclass('auth.users') is not null as auth`
  );
  return rows[0] as { ops: boolean; checks: boolean; storage: boolean; auth: boolean };
}

async function jobState(ready: { ops: boolean }) {
  const latest = new Map<string, JobRunRow>();
  const lastOk = new Map<string, string>();
  let lastOkPaid: string | undefined;
  if (!ready.ops) return { latest, lastOk, lastOkPaid };
  const [l, ok, paid] = await Promise.all([
    db().query("select distinct on (job) job, status, started_at, finished_at, detail from job_runs order by job, started_at desc"),
    db().query("select job, max(finished_at) as at from job_runs where status = 'ok' group by job"),
    db().query("select max(finished_at) as at from job_runs where job = 'papers' and status = 'ok' and detail->>'mode' = 'ai'"),
  ]);
  for (const r of l.rows) latest.set(r.job, { job: r.job, status: r.status, startedAt: iso(r.started_at)!, finishedAt: iso(r.finished_at) ?? null, detail: r.detail });
  for (const r of ok.rows) if (r.at) lastOk.set(r.job, iso(r.at)!);
  lastOkPaid = iso(paid.rows[0]?.at);
  return { latest, lastOk, lastOkPaid };
}

/** The checks that need only the database: for the notice on the main admin page. */
export async function healthFromDatabase(now = new Date(), known?: Awaited<ReturnType<typeof tablesReady>>): Promise<{ migrationMissing: boolean; rows: HealthRow[] }> {
  const ready = known ?? (await tablesReady());
  const jobs = await jobState(ready);
  const plan = process.env.SUPABASE_PLAN?.trim() === "pro" ? PLAN_LIMITS.pro : PLAN_LIMITS.free;
  // Supabase's own tables (storage, sign-in) are extras: if they can't be read, those rows say so.
  const optional = (sql: string) => db().query(sql).catch(() => undefined);
  const [size, storage, active, collected, auth] = await Promise.all([
    db().query("select pg_database_size(current_database())::bigint as bytes"),
    ready.storage ? optional("select coalesce(sum((metadata->>'size')::bigint), 0)::bigint as bytes, count(*)::int as files from storage.objects") : undefined,
    db().query("select count(*)::int as n from readers where status = 'active'"),
    ready.ops ? undefined : db().query("select max(collected_at) as at from collected_items"),
    ready.auth ? optional("select count(*)::int as n, max(last_sign_in_at) as last from auth.users") : undefined,
  ]);
  const activeReaders = num(active.rows[0].n);
  const rows: HealthRow[] = [
    { part: "Feed collection (every 4 hours)", verdict: collectHealth(jobs.latest.get("collect"), jobs.lastOk.get("collect") ?? iso(collected?.rows[0]?.at), now) },
    { part: `Weekly papers (${activeReaders} active reader${activeReaders === 1 ? "" : "s"})`, verdict: papersHealth(jobs.latest.get("papers"), jobs.lastOkPaid, activeReaders, now) },
    { part: "Database backup (every Monday)", verdict: ready.ops ? backupHealth(jobs.latest.get("backup"), jobs.lastOk.get("backup"), now) : { health: "unknown", text: "Recorded once database update 004 is applied." } },
    { part: "Database space (Supabase)", verdict: usageHealth(num(size.rows[0].bytes), plan.db) },
    {
      part: "File storage (Supabase)",
      verdict: storage
        ? { ...usageHealth(num(storage.rows[0].bytes), plan.storage), text: `${usageHealth(num(storage.rows[0].bytes), plan.storage).text} ${num(storage.rows[0].files)} files.` }
        : { health: "unknown", text: ready.storage ? "Couldn't read Supabase's storage figures." : "Not on Supabase (local database)." },
    },
    {
      part: "Sign-in",
      verdict: auth
        ? { health: "ok", text: `${num(auth.rows[0].n)} account(s)${auth.rows[0].last ? `; last sign-in ${ago(iso(auth.rows[0].last)!, now)}` : "; nobody has signed in yet"}.` }
        : { health: "unknown", text: ready.auth ? "Couldn't read Supabase's sign-in figures." : "Not on Supabase (local database)." },
    },
  ];
  return { migrationMissing: !ready.ops, rows };
}

// Anthropic's cost report: organisation-wide, daily, cents as decimal strings.
// Admin API key only (an ordinary API key is refused). Cached 15 minutes.
async function anthropicSpend(monthStartUtc: string, sinceIso: string): Promise<SystemReport["anthropic"]> {
  const key = process.env.ANTHROPIC_ADMIN_KEY?.trim();
  const workspaceId = process.env.ANTHROPIC_WORKSPACE_ID?.trim() || undefined;
  if (!key) return { configured: false, workspaceSet: Boolean(workspaceId) };
  const start = new Date(Math.min(Date.parse(monthStartUtc), Date.parse(sinceIso), Date.now()));
  const earliest = new Date(Date.now() - 366 * 86_400_000);
  const from = (start < earliest ? earliest : start).toISOString().slice(0, 10) + "T00:00:00Z";
  const pages: CostReportPage[] = [];
  let page: string | null = null;
  try {
    for (let i = 0; i < 13; i++) {
      const url = new URL("https://api.anthropic.com/v1/organizations/cost_report");
      url.searchParams.set("starting_at", from);
      url.searchParams.set("bucket_width", "1d");
      url.searchParams.set("limit", "31");
      url.searchParams.append("group_by[]", "workspace_id");
      url.searchParams.append("group_by[]", "description");
      if (page) url.searchParams.set("page", page);
      const res = await fetch(url, {
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "user-agent": "AtomikNews-admin/1.0" },
        next: { revalidate: 900 },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        return { configured: true, workspaceSet: Boolean(workspaceId), error: `Anthropic answered ${res.status}${body?.error?.message ? `: ${body.error.message}` : ""}` };
      }
      const json = (await res.json()) as CostReportPage;
      pages.push(json);
      if (!json.has_more || !json.next_page) break;
      page = json.next_page;
    }
  } catch (err) {
    return { configured: true, workspaceSet: Boolean(workspaceId), error: `Couldn't reach Anthropic (${String(err)})` };
  }
  return { configured: true, workspaceSet: Boolean(workspaceId), spend: sumCostReport(pages, monthStartUtc, sinceIso, workspaceId) };
}

// X's usage counter: posts read this billing cycle against the cap. It returns
// counts only (X bills per post or account returned). Cached an hour.
async function xUsage(): Promise<SystemReport["x"]> {
  const token = process.env.X_API_BEARER_TOKEN?.trim();
  if (!token) return { configured: false };
  try {
    const res = await fetch("https://api.x.com/2/usage/tweets?usage.fields=project_usage,project_cap,cap_reset_day", {
      headers: { authorization: `Bearer ${token}` },
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { configured: true, error: `X answered ${res.status}` };
    const usage = parseXUsage(await res.json());
    return usage ? { configured: true, usage } : { configured: true, error: "X's answer had no usage figures" };
  } catch (err) {
    return { configured: true, error: `Couldn't reach X (${String(err)})` };
  }
}

export async function systemReport(now = new Date()): Promise<SystemReport> {
  const ready = await tablesReady();
  const month = monthStartIst(now);
  const monthStartUtc = `${now.toISOString().slice(0, 7)}-01T00:00:00Z`;
  // issues.x_cost_usd comes with migration 004; before it, X counts as nothing recorded.
  const xSum = (col = "x_cost_usd") => (ready.ops ? `coalesce(sum(${col}), 0)::float8` : "0::float8");
  const xSumMonth = ready.ops ? "coalesce(sum(x_cost_usd) filter (where edition_date >= $1), 0)::float8" : "0::float8";

  const [base, totals, runs, runTimes, readers, stages, checks, topUpRows] = await Promise.all([
    healthFromDatabase(now, ready),
    db().query(
      `select coalesce(sum(cost_usd), 0)::float8 as claude_all, ${xSum()} as x_all, count(*)::int as papers_all,
              coalesce(sum(cost_usd) filter (where edition_date >= $1), 0)::float8 as claude_month, ${xSumMonth} as x_month,
              count(*) filter (where edition_date >= $1)::int as papers_month
         from issues`,
      [month]
    ),
    db().query(
      `select edition_date::text as date, count(*)::int as papers,
              count(*) filter (where status = 'built')::int as built, count(*) filter (where status = 'fallback')::int as fallback,
              count(*) filter (where status = 'failed')::int as failed,
              coalesce(sum(cost_usd), 0)::float8 as claude, ${xSum()} as x, coalesce(bool_or(cost_usd > 0), false) as paid
         from issues group by edition_date order by edition_date desc limit 12`
    ),
    ready.ops
      ? db().query(
          `select detail->>'date' as date, min(started_at) as started, max(finished_at) as finished
             from job_runs where job = 'papers' and detail ? 'date' and status <> 'running' group by 1`
        )
      : undefined,
    db().query(
      `select i.reader_code, r.name, count(*)::int as papers, coalesce(sum(i.cost_usd), 0)::float8 as claude, ${xSum("i.x_cost_usd")} as x,
              max(i.edition_date)::text as last_date
         from issues i join readers r using (reader_code)
        group by i.reader_code, r.name
        order by coalesce(sum(i.cost_usd), 0) ${ready.ops ? "+ coalesce(sum(i.x_cost_usd), 0)" : ""} desc`
    ),
    db().query("select edition_date::text as date, usage->'byStage' as stages from issues where usage ? 'byStage' order by edition_date desc"),
    ready.checks
      ? db().query(
          `select count(*) filter (where found)::int as found_all,
                  count(*) filter (where found and checked_at >= ($1::date)::timestamp at time zone '${TZ}')::int as found_month
             from x_handle_checks`,
          [month]
        )
      : undefined,
    ready.ops ? db().query("select id::text, service, amount_usd::float8 as amount, paid_on::text, note, added_by from top_ups order by paid_on desc, id desc") : undefined,
  ]);

  const t = totals.rows[0];
  const times = new Map<string, number>();
  for (const r of runTimes?.rows ?? []) if (r.started && r.finished) times.set(r.date, Math.max(1, Math.round((Date.parse(iso(r.finished)!) - Date.parse(iso(r.started)!)) / 60_000)));
  const runRows: RunRow[] = runs.rows.map((r) => ({
    date: r.date,
    papers: r.papers,
    built: r.built,
    fallback: r.fallback,
    failed: r.failed,
    claudeUsd: num(r.claude),
    xUsd: num(r.x),
    paid: r.paid,
    ...(times.has(r.date) ? { minutes: times.get(r.date) } : {}),
  }));
  const lastStageDate: string | undefined = stages.rows[0]?.date;
  const topUps: TopUp[] = (topUpRows?.rows ?? []).map((r) => ({ id: r.id, service: r.service, amountUsd: num(r.amount), paidOn: r.paid_on, note: r.note, addedBy: r.added_by }));

  const firstPaid = (s: TopUpService) => topUps.filter((u) => u.service === s).map((u) => u.paidOn).sort()[0];
  const anthropicSince = firstPaid("anthropic") ?? month;
  const [anthropic, x] = await Promise.all([anthropicSpend(monthStartUtc, `${anthropicSince}T00:00:00Z`), xUsage()]);

  // What's been spent since the first top-up, from the best source there is.
  const credits: Credit[] = [];
  const paidRuns = runRows.filter((r) => r.paid);
  for (const service of ["anthropic", "x"] as const) {
    const ups = topUps.filter((u) => u.service === service);
    const topUpsUsd = ups.reduce((n, u) => n + u.amountUsd, 0);
    const need = weeklyNeed(paidRuns.map((r) => (service === "anthropic" ? r.claudeUsd : r.xUsd)));
    if (!ups.length) {
      credits.push({ service, topUpsUsd: 0, spentSource: "", verdict: creditHealth(undefined, need) });
      continue;
    }
    const since = firstPaid(service)!;
    let spentUsd: number;
    let spentSource: string;
    if (service === "anthropic" && anthropic.spend) {
      spentUsd = anthropic.spend.sinceUsd;
      spentSource = "Anthropic's own figures for the whole organisation";
    } else {
      const sinceTs = `($1::date)::timestamp at time zone '${TZ}'`;
      const { rows } = await db().query(
        service === "anthropic"
          ? `select coalesce(sum(cost_usd), 0)::float8 as spent from issues where created_at >= ${sinceTs}`
          : `select coalesce(sum(x_cost_usd), 0)::float8
                    + ${X_HANDLE_CHECK_USD} * ${ready.checks ? `(select count(*) from x_handle_checks where found and checked_at >= ${sinceTs})` : "0"} as spent
               from issues where created_at >= ${sinceTs}`,
        [since]
      );
      spentUsd = num(rows[0].spent);
      spentSource = service === "anthropic" ? "papers recorded here only (add ANTHROPIC_ADMIN_KEY for Anthropic's own figures)" : "this site's estimate (an upper bound, so at least this much is left)";
    }
    credits.push({ service, topUpsUsd, spentUsd, spentSource, verdict: creditHealth(topUpsUsd - spentUsd, need) });
  }

  const health: HealthRow[] = [
    ...base.rows,
    { part: "Claude credit", verdict: credits[0].verdict },
    { part: "X credit", verdict: credits[1].verdict },
    {
      part: "Anthropic's spend figures",
      verdict: !anthropic.configured
        ? { health: "unknown", text: "Not connected. Add ANTHROPIC_ADMIN_KEY (an Admin API key) on Vercel." }
        : anthropic.error
          ? { health: "warn", text: anthropic.error }
          : { health: "ok", text: "Connected (refreshed every 15 minutes)." },
    },
    {
      part: "X usage figures",
      verdict: !x.configured ? { health: "unknown", text: "Not connected (X_API_BEARER_TOKEN isn't set)." } : x.error ? { health: "warn", text: x.error } : { health: "ok", text: "Connected (refreshed hourly)." },
    },
  ];

  return {
    generatedAt: now.toISOString(),
    migrationMissing: base.migrationMissing,
    health,
    totals: {
      month,
      claudeMonth: num(t.claude_month),
      xMonth: num(t.x_month),
      papersMonth: t.papers_month,
      claudeAll: num(t.claude_all),
      xAll: num(t.x_all),
      papersAll: t.papers_all,
      handleChecksMonth: num(checks?.rows[0]?.found_month),
      handleChecksAll: num(checks?.rows[0]?.found_all),
    },
    runs: runRows,
    readers: readers.rows.map((r) => ({ readerCode: r.reader_code, name: r.name, papers: r.papers, claudeUsd: num(r.claude), xUsd: num(r.x), lastDate: r.last_date })),
    stagesLastRun: { date: lastStageDate, rows: aggregateStages(stages.rows.filter((r) => r.date === lastStageDate).map((r) => r.stages)) },
    stagesAll: aggregateStages(stages.rows.map((r) => r.stages)),
    anthropic,
    x,
    credits,
    topUps,
  };
}

export async function addTopUpRow(v: { service: TopUpService; amountUsd: number; paidOn: string; note: string | null }, addedBy: string): Promise<void> {
  await db().query("insert into top_ups (service, amount_usd, paid_on, note, added_by) values ($1, $2, $3, $4, $5)", [v.service, v.amountUsd, v.paidOn, v.note, addedBy]);
}

export async function deleteTopUpRow(id: string): Promise<void> {
  await db().query("delete from top_ups where id = $1", [id]);
}
