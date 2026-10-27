import type { AlertItem } from "./emails.js";

// When to email the operator (user decision, 2026-10-24). The rules, over a
// snapshot of what the jobs recorded (db/migrations/004 job_runs) and what's
// been spent; lib/notify.ts gathers the snapshot and sends. Pure, so
// test-fixtures/emails-test.ts checks every rule. They match the admin page's
// health panel (web/lib/opsMath.ts), at its "Problem" (red) level.

export interface JobRun {
  id: string;
  status: "running" | "ok" | "failed";
  startedAt: string;
  finishedAt: string | null;
  detail: Record<string, unknown> | null;
}

export interface OpsState {
  now: Date;
  latest: Partial<Record<"collect" | "papers" | "backup", JobRun>>;
  lastOk: Partial<Record<"collect" | "papers" | "backup", string>>;
  space: { dbBytes: number; dbLimit: number; storageBytes?: number; storageLimit: number };
  credits: { service: "anthropic" | "x"; remainingUsd?: number; weeklyNeedUsd: number }[];
  readerEmailFailures: number; // "your paper is ready" emails that failed in the last day and weren't sent later
}

const HOUR = 3_600_000;
const hoursSince = (iso: string | undefined, now: Date) => (iso ? (now.getTime() - Date.parse(iso)) / HOUR : Infinity);
const usd = (n: number) => `$${n.toFixed(2)}`;
const SERVICE = { anthropic: "Claude", x: "X" } as const;

export function alertsFor(s: OpsState): AlertItem[] {
  const out: AlertItem[] = [];
  // Real (Claude) runs only: a free test run never emails the operator.
  const papers = s.latest.papers?.detail?.mode === "free" ? undefined : s.latest.papers;
  if (papers) {
    const d = papers.detail ?? {};
    const n = (k: string) => (typeof d[k] === "number" ? (d[k] as number) : 0);
    const date = typeof d.date === "string" ? d.date : "this week";
    if (papers.status === "running" && hoursSince(papers.startedAt, s.now) > 3) {
      out.push({ key: `papers-stuck:${papers.id}`, title: "The papers run never finished", lines: [`It started ${Math.round(hoursSince(papers.startedAt, s.now))} hours ago for the ${date} edition and has not finished: it crashed or was stopped.`, "Readers already built are kept; running it again builds only the rest."] });
    } else if (papers.status === "failed") {
      out.push({ key: `papers-failed:${papers.id}`, title: "The papers run failed", lines: [`Edition ${date}: ${typeof d.error === "string" ? d.error : `${n("built")} built, ${n("fallback")} fallback, ${n("failed")} failed`}.`, "Running it again builds only the readers who didn't get a paper."] });
    } else if (papers.status === "ok" && (n("failed") || n("fallback"))) {
      out.push({ key: `papers-issues:${papers.id}`, title: `${n("failed") ? `${n("failed")} paper(s) failed` : `${n("fallback")} reader(s) got the fallback edition`}`, lines: [`Edition ${date}: ${n("built")} built, ${n("fallback")} fallback, ${n("failed")} failed.`, "A fallback edition is printed from the shared feeds when the writing stage fails; the run log says why."] });
    }
    // The release gate (lib/gate.ts) held these: a rule it couldn't repair is still broken.
    if (papers.status !== "running" && n("held")) {
      const heldReaders = Array.isArray(d.heldReaders) ? (d.heldReaders as { readerCode?: string; reason?: string }[]) : [];
      out.push({
        key: `papers-held:${papers.id}`,
        title: `${n("held")} paper(s) held by the release gate`,
        lines: [
          `Edition ${date}: these papers were saved but their readers weren't emailed, because a rule the gate couldn't repair is still broken.`,
          ...heldReaders.map((h) => `${h.readerCode ?? "?"}: ${h.reason ?? "see the run log"}`),
          "Look at the paper on the admin page, then send it by hand or build it again.",
        ],
      });
    }
  }
  if (s.lastOk.collect && hoursSince(s.lastOk.collect, s.now) > 9) {
    out.push({ key: "collect-stale", repeatHours: 24, title: "Feeds haven't been collected for a while", lines: [`The last successful collection was ${Math.round(hoursSince(s.lastOk.collect, s.now))} hours ago; it should run every 4 hours.`] });
  }
  const backup = s.latest.backup;
  if (backup?.status === "failed") {
    out.push({ key: `backup-failed:${backup.id}`, title: "The database backup failed", lines: ["See the run on GitHub: Actions, Database backup.", s.lastOk.backup ? `The last good backup was ${Math.round(hoursSince(s.lastOk.backup, s.now) / 24)} days ago.` : "There is no good backup yet."] });
  } else if (s.lastOk.backup && hoursSince(s.lastOk.backup, s.now) > 8 * 24) {
    out.push({ key: "backup-missing", repeatHours: 24, title: "No database backup this week", lines: [`The last good backup was ${Math.round(hoursSince(s.lastOk.backup, s.now) / 24)} days ago; it should run every Monday.`] });
  }
  const pct = (used: number, limit: number) => Math.round((used / limit) * 100);
  if (s.space.dbBytes / s.space.dbLimit >= 0.9) {
    out.push({ key: "space-db", repeatHours: 72, title: "The database is nearly full", lines: [`${pct(s.space.dbBytes, s.space.dbLimit)}% of the plan's space is used. Upgrade Supabase or clear old data.`] });
  }
  if (s.space.storageBytes !== undefined && s.space.storageBytes / s.space.storageLimit >= 0.9) {
    out.push({ key: "space-storage", repeatHours: 72, title: "File storage is nearly full", lines: [`${pct(s.space.storageBytes, s.space.storageLimit)}% of the plan's storage is used. Upgrade Supabase or delete old PDFs.`] });
  }
  for (const c of s.credits) {
    if (c.remainingUsd === undefined || c.weeklyNeedUsd <= 0 || c.remainingUsd >= c.weeklyNeedUsd) continue;
    out.push({ key: `credit-${c.service}`, repeatHours: 24, title: `${SERVICE[c.service]} credit is running low`, lines: [`About ${usd(Math.max(0, c.remainingUsd))} left; a week of papers costs about ${usd(c.weeklyNeedUsd)}. Top up before the next run, then add the top-up on the admin page.`] });
  }
  if (s.readerEmailFailures > 0) {
    out.push({ key: `reader-emails-failed:${s.now.toISOString().slice(0, 10)}`, title: `${s.readerEmailFailures} "paper is ready" email(s) failed`, lines: ["Readers can still download their papers from their account page. Check the Gmail app password (SMTP_PASS)."] });
  }
  return out;
}
