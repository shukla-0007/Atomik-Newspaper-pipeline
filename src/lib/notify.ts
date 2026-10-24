import { databaseConfigured, pool } from "../db/client.js";
import { alertsFor, type JobRun, type OpsState } from "./alerts.js";
import { alertEmail, paperReadyEmail } from "./emails.js";
import { alreadySent, mailSettings, maskEmail, sendLogged, siteUrl } from "./mail.js";
import { dateLabel } from "../render/v2/brand.js";

// The pipeline's emails (user decision, 2026-10-24), sent through lib/mail.ts:
//   notifyPaperReady  — "your paper is ready" to the reader, once per paper,
//                       when READER_EMAILS=true (only the hosted weekly job sets it)
//   runAlertChecks    — after every feed collection and papers run: emails the
//                       operator about anything new that needs a look (lib/alerts.ts)
// Both are best effort: a run never fails because an email couldn't go.

// Supabase plan limits (pricing page, checked 2026-10-21), as on the admin page.
const PLAN_LIMITS = { free: { db: 500e6, storage: 1e9 }, pro: { db: 8e9, storage: 100e9 } };
const X_HANDLE_CHECK_USD = 0.01;
const TZ = "Asia/Kolkata";

export async function notifyPaperReady(
  p: { readerCode: string; date: string; name: string; pdfObject?: string; linksUrl?: string; feedbackUrl?: string },
  sign: (pdfObject: string) => Promise<string>
): Promise<string> {
  if (process.env.READER_EMAILS?.trim().toLowerCase() !== "true") return "not sent (READER_EMAILS isn't true)";
  const s = mailSettings();
  if (!s) return "not sent (SMTP_USER / SMTP_PASS not set)";
  if (!databaseConfigured()) return "not sent (no database)";
  try {
    const key = `${p.readerCode}/${p.date}`;
    if (await alreadySent("paper_ready", key)) return "already sent";
    const { rows } = await pool().query<{ email: string }>("select email from accounts where reader_code = $1", [p.readerCode]);
    if (!rows[0]) return "not sent (no website account: set up by hand)";
    const downloadUrl = p.pdfObject ? await sign(p.pdfObject).catch(() => undefined) : undefined;
    const site = siteUrl();
    const email = paperReadyEmail({ name: p.name, dateLabel: dateLabel(p.date), downloadUrl, accountUrl: site ? `${site}/account` : undefined, linksUrl: p.linksUrl, feedbackUrl: p.feedbackUrl });
    const error = await sendLogged(s, "paper_ready", [key], { to: rows[0].email, ...email });
    return error ? `FAILED (${error})` : `sent to ${maskEmail(rows[0].email)}`;
  } catch (err) {
    return `not sent (${String(err)})`;
  }
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : undefined);

async function opsState(now: Date): Promise<OpsState> {
  const db = pool();
  const plan = process.env.SUPABASE_PLAN?.trim() === "pro" ? PLAN_LIMITS.pro : PLAN_LIMITS.free;
  const [latest, ok, size, hasStorage, runs, ups, failures] = await Promise.all([
    db.query("select distinct on (job) id::text, job, status, started_at, finished_at, detail from job_runs order by job, started_at desc"),
    db.query("select job, max(finished_at) as at from job_runs where status = 'ok' group by job"),
    db.query("select pg_database_size(current_database())::bigint as bytes"),
    db.query("select to_regclass('storage.objects') is not null as yes"),
    db.query(
      `select edition_date, coalesce(sum(cost_usd), 0)::float8 as claude, coalesce(sum(x_cost_usd), 0)::float8 as x
         from issues group by edition_date having coalesce(sum(cost_usd), 0) > 0 order by edition_date desc limit 4`
    ),
    db.query("select service, sum(amount_usd)::float8 as total, min(paid_on)::text as first from top_ups group by service"),
    db.query(
      `select count(*)::int as n from email_log f
        where f.kind = 'paper_ready' and f.status = 'failed' and f.sent_at > now() - interval '1 day'
          and not exists (select 1 from email_log s where s.kind = 'paper_ready' and s.status = 'sent' and s.key = f.key)`
    ),
  ]);
  const state: OpsState = { now, latest: {}, lastOk: {}, space: { dbBytes: Number(size.rows[0].bytes), dbLimit: plan.db, storageLimit: plan.storage }, credits: [], readerEmailFailures: failures.rows[0].n };
  for (const r of latest.rows) state.latest[r.job as "collect"] = { id: r.id, status: r.status, startedAt: iso(r.started_at)!, finishedAt: iso(r.finished_at) ?? null, detail: r.detail } satisfies JobRun;
  for (const r of ok.rows) if (r.at) state.lastOk[r.job as "collect"] = iso(r.at);
  if (hasStorage.rows[0].yes) {
    const st = await db.query("select coalesce(sum((metadata->>'size')::bigint), 0)::bigint as bytes from storage.objects").catch(() => undefined);
    if (st) state.space.storageBytes = Number(st.rows[0].bytes);
  }
  // Credit left: top-ups minus what this system recorded since the first one (the admin page can do better with Anthropic's own figures).
  for (const service of ["anthropic", "x"] as const) {
    const need = runs.rows.length ? runs.rows.reduce((n, r) => n + (service === "anthropic" ? r.claude : r.x), 0) / runs.rows.length : 0;
    const up = ups.rows.find((r) => r.service === service);
    if (!up) {
      state.credits.push({ service, weeklyNeedUsd: need });
      continue;
    }
    const since = `($1::date)::timestamp at time zone '${TZ}'`;
    const { rows } = await db.query(
      service === "anthropic"
        ? `select coalesce(sum(cost_usd), 0)::float8 as spent from issues where created_at >= ${since}`
        : `select coalesce(sum(x_cost_usd), 0)::float8 + ${X_HANDLE_CHECK_USD} * (select count(*) from x_handle_checks where found and checked_at >= ${since}) as spent
             from issues where created_at >= ${since}`,
      [up.first]
    );
    state.credits.push({ service, remainingUsd: up.total - Number(rows[0].spent), weeklyNeedUsd: need });
  }
  return state;
}

/** Emails the operator about anything new that needs a look. Returns a line for the log. */
export async function runAlertChecks(now = new Date()): Promise<string> {
  const s = mailSettings();
  if (!s) return "alerts: off (SMTP_USER / SMTP_PASS not set)";
  if (!databaseConfigured()) return "alerts: off (no database)";
  try {
    const due = [];
    for (const a of alertsFor(await opsState(now))) if (!(await alreadySent("alert", a.key, a.repeatHours))) due.push(a);
    if (!due.length) return "alerts: nothing new";
    const site = siteUrl();
    const email = alertEmail(due, site ? `${site}/admin/system` : undefined);
    const error = await sendLogged(s, "alert", due.map((a) => a.key), { to: s.operator, ...email });
    return error ? `alerts: FAILED to send ${due.length} (${error})` : `alerts: sent ${due.length} to ${maskEmail(s.operator)} (${due.map((a) => a.key).join(", ")})`;
  } catch (err) {
    return `alerts: not checked (${String(err)})`;
  }
}
