// The website's pure rules: what readers type, and what a subscription can do
// next. Free, no database. Run: npm test
import { cleanName, isTimeZone, normalizeHandle, parseList, safeNext, timeZoneList } from "../lib/validate";
import { hasLapsed, nextStatus } from "../lib/lifecycle";
import { normalizePem } from "../lib/pem";
import { COMMENT_MAX, LINKS_SLUG, parseFeedback, ratingLabel, stars } from "../lib/feedbackForm";
import { aggregateStages, ago, backupHealth, collectHealth, creditHealth, dateIn, formatBytes, modelName, papersHealth, parseTopUp, parseXUsage, stageLabel, sumCostReport, usageHealth, usd, weeklyNeed, type CostReportPage, type JobRunRow } from "../lib/opsMath";
import { rootCertificates } from "node:tls";
import { X509Certificate } from "node:crypto";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

// --- Handles ---
expect(["@ZargaryanArthur", "ZargaryanArthur", "https://x.com/ZargaryanArthur", "x.com/ZargaryanArthur?s=20", "https://twitter.com/ZargaryanArthur/status/1"].every((h) => normalizeHandle(h) === "ZargaryanArthur"), "a handle typed as @name, name, or an x.com / twitter.com link becomes the bare handle");
expect([" ", "two words", "way_too_long_for_x_handles", "@", "x.com/", "name!"].every((h) => normalizeHandle(h) === undefined), "anything that can't be an X handle is refused");

// --- Lists and names ---
expect(parseList("AI startups, Product launches\nAI startups\n  \n" + "x".repeat(80)).join("|") === `AI startups|Product launches|${"x".repeat(60)}`, "topics: split on commas and lines, trimmed, de-duplicated, capped at 60 characters");
expect(parseList(Array.from({ length: 15 }, (_, i) => `t${i}`).join(",")).length === 10, "at most 10 topics");
expect(cleanName("  Arthur   Zargaryan ") === "Arthur Zargaryan" && cleanName("A") === undefined && cleanName("x".repeat(61)) === undefined, "masthead name: 2-60 characters, spaces tidied");
expect(isTimeZone("Asia/Kolkata") && isTimeZone("Europe/Dublin") && !isTimeZone("Mars/Base") && !isTimeZone("EST"), "time zones: real IANA zones only");

const zones = timeZoneList();
expect(zones.includes("Asia/Kolkata") && zones.includes("Europe/Kyiv") && !zones.includes("Asia/Calcutta") && zones.includes("Europe/Dublin") && zones.includes("America/Los_Angeles"), "the time zone list uses today's names (Asia/Kolkata, not Asia/Calcutta)");

// --- After sign-in ---
expect(safeNext("/start") === "/start" && safeNext("//evil.example") === "/account" && safeNext("https://evil.example") === "/account" && safeNext("/\\evil") === "/account" && safeNext(undefined) === "/account", "after sign-in, only a page on this site (never an outside address)");

// --- The database certificate, pasted into a settings form that loses line breaks ---
{
  const real = rootCertificates[0];
  const reads = (pem: string) => {
    try {
      return Boolean(new X509Certificate(pem).subject);
    } catch {
      return false;
    }
  };
  expect(reads(normalizePem(real.replace(/\n/g, " "))) && reads(normalizePem(real.replace(/\n/g, "\\n"))) && normalizePem(real) === real.trim(), "a certificate folded into one line, or written with \\n, reads again; an intact one is untouched");
}

// --- Subscriptions ---
const now = new Date("2026-10-03T12:00:00Z");
const later = new Date("2026-11-03T12:00:00Z");
const earlier = new Date("2026-09-03T12:00:00Z");
expect(nextStatus("awaiting_payment", "activate", null, now)?.reader === "active", "an admin's activation starts the papers");
expect(nextStatus("active", "activate", later, now) === undefined && nextStatus("active", "extend", later, now)?.subscription === "active", "an active one is extended, not activated again");
expect(nextStatus("active", "pause", later, now)?.reader === "paused" && nextStatus("awaiting_payment", "pause", null, now) === undefined, "only an active subscription can be paused");
expect(nextStatus("paused", "resume", later, now)?.reader === "active", "resuming within the paid period: papers again");
expect(nextStatus("paused", "resume", earlier, now)?.subscription === "awaiting_payment" && nextStatus("paused", "resume", earlier, now)?.reader === "pending", "resuming after the paid period ran out: back to awaiting payment, no paper");
expect(["awaiting_payment", "active", "paused"].every((s) => nextStatus(s as "active", "cancel", later, now)?.reader === "cancelled") && nextStatus("cancelled", "cancel", null, now) === undefined, "anything but a cancelled one can be cancelled");
expect(nextStatus("cancelled", "resubscribe", null, now)?.subscription === "awaiting_payment" && nextStatus("active", "resubscribe", later, now) === undefined, "a cancelled reader can ask again; it waits for confirmation");
expect(hasLapsed("active", earlier.toISOString(), now) && !hasLapsed("active", later.toISOString(), now) && !hasLapsed("paused", earlier.toISOString(), now), "an active subscription past its paid date shows as renewal due");

// --- System and spending panel (lib/opsMath.ts) ---
{
  const at = new Date("2026-10-24T12:00:00Z");
  const h = (hours: number) => new Date(at.getTime() - hours * 3_600_000).toISOString();
  const run = (status: JobRunRow["status"], startedHoursAgo: number, detail: Record<string, unknown> = {}): JobRunRow => ({ job: "x", status, startedAt: h(startedHoursAgo), finishedAt: status === "running" ? null : h(startedHoursAgo - 0.1), detail });

  expect(collectHealth(run("ok", 2), h(2), at).health === "ok" && collectHealth(run("ok", 7), h(7), at).health === "warn" && collectHealth(run("ok", 12), h(12), at).health === "bad", "feed collection: fine within 5 hours, check after 5, a problem after 9");
  expect(collectHealth(run("failed", 1), h(4), at).health === "warn" && collectHealth(run("running", 2), h(4), at).health === "bad", "feed collection: one failed run is worth a check; a run stuck for over 30 minutes is a problem");
  expect(collectHealth(undefined, undefined, at).health === "unknown", "feed collection: nothing recorded yet is shown as not set up, not as broken");

  expect(papersHealth(run("ok", 30, { built: 3, mode: "ai" }), h(30), 3, at).health === "ok", "papers: a clean run is fine");
  expect(papersHealth(run("ok", 30, { built: 2, fallback: 1 }), h(30), 3, at).health === "warn", "papers: a fallback edition is worth a check");
  expect(papersHealth(run("failed", 30, { error: "no active readers" }), h(30), 3, at).text.includes("no active readers"), "papers: a failed run says why");
  expect(papersHealth(run("running", 4), undefined, 3, at).health === "bad" && papersHealth(run("running", 1), undefined, 3, at).health === "ok", "papers: still running after 3 hours means it crashed; under that it's just running");
  expect(papersHealth(run("ok", 10 * 24, { built: 3 }), h(10 * 24), 3, at).health === "bad", "papers: no paid run for over 8 days while readers are active is a problem");
  expect(papersHealth(run("ok", 5, { built: 1, mode: "free" }), undefined, 1, at).health === "warn" && papersHealth(undefined, undefined, 0, at).health === "unknown", "papers: free runs only, with readers waiting, is worth a check; no readers and no runs is just not set up");

  expect(backupHealth(run("ok", 3 * 24), h(3 * 24), at).health === "ok" && backupHealth(run("ok", 9 * 24), h(9 * 24), at).health === "bad" && backupHealth(run("failed", 1), h(7 * 24), at).health === "bad", "backup: fine within 8 days; older, or a failed one, is a problem");
  expect(backupHealth(undefined, undefined, at).health === "warn", "backup: none yet is worth a check (set the passphrase)");

  expect(usageHealth(15e6, 500e6).health === "ok" && usageHealth(400e6, 500e6).health === "warn" && usageHealth(480e6, 500e6).health === "bad" && usageHealth(15e6, 500e6).text.startsWith("15 MB of 500 MB"), "space: under 70% fine, under 90% check, else a problem, with the numbers");

  expect(creditHealth(undefined, 6).health === "unknown" && creditHealth(-1, 6).health === "bad" && creditHealth(5, 6).health === "bad" && creditHealth(12, 6).health === "warn" && creditHealth(60, 6).health === "ok", "credit: under a week of papers is a problem, under three worth a check");
  expect(weeklyNeed([6, 4, 5, 5, 100]) === 5 && weeklyNeed([]) === 0, "a week's need: the average of the latest four paid runs");

  expect(usd(1.234) === "$1.23" && usd(0.004) === "<$0.01" && usd(0) === "$0.00" && usd(-2) === "-$2.00", "money: dollars and cents, tiny amounts not shown as $0.00");
  expect(formatBytes(2_500_000) === "3 MB" && formatBytes(1e9) === "1.0 GB" && formatBytes(512) === "1 KB", "sizes in KB, MB and GB");
  expect(ago(h(0.5), at) === "30 min ago" && ago(h(5), at) === "5 h ago" && ago(h(72), at) === "3 days ago", "times as minutes, hours or days ago");
  expect(dateIn("Asia/Kolkata", new Date("2026-10-24T20:00:00Z")) === "2026-10-25", "today in IST, which can be a day ahead of UTC");

  // Anthropic's cost report: cents as decimal strings; this month and since the first top-up.
  const page: CostReportPage = {
    data: [
      { starting_at: "2026-09-30T00:00:00Z", ending_at: "2026-10-01T00:00:00Z", results: [{ amount: "500", workspace_id: "wrkspc_news", model: "claude-opus-5" }] },
      { starting_at: "2026-10-01T00:00:00Z", ending_at: "2026-10-02T00:00:00Z", results: [{ amount: "123.45", workspace_id: "wrkspc_news", model: "claude-opus-5" }, { amount: "76.55", workspace_id: null, model: "claude-haiku-4-5" }] },
      { starting_at: "2026-10-02T00:00:00Z", ending_at: "2026-10-03T00:00:00Z", results: [{ amount: "10", workspace_id: "wrkspc_news", model: null, cost_type: "web_search" }] },
    ],
    has_more: false,
    next_page: null,
  };
  const s = sumCostReport([page], "2026-10-01T00:00:00Z", "2026-09-30T00:00:00Z", "wrkspc_news");
  expect(Math.abs(s.monthUsd - 2.1) < 1e-9 && Math.abs(s.sinceUsd - 7.1) < 1e-9 && Math.abs(s.workspaceMonthUsd! - 1.3345) < 1e-9, "Anthropic's figures: cents become dollars, this month and since a date, and the newspaper's workspace alone");
  expect(Math.abs(s.byModelMonth["web search"] - 0.1) < 1e-9 && s.byDay.length === 2 && s.byModelMonth["claude-opus-5"] > 1.23, "Anthropic's figures: by model, with web searches named, and one entry per day of this month");

  expect(JSON.stringify(parseXUsage({ data: { project_usage: "1234", project_cap: "2000000", cap_reset_day: 19 } })) === '{"postsUsed":1234,"postsCap":2000000,"resetDay":19}' && parseXUsage({ errors: [] }) === undefined, "X's usage answer: posts read, the cap and its reset day; an error answer gives nothing");

  const ok = parseTopUp({ service: "anthropic", amount: "$49.99", paidOn: "2026-10-24", note: "  card 4242  " }, "2026-10-24");
  expect(ok.ok && ok.value.amountUsd === 49.99 && ok.value.note === "card 4242", "a top-up: dollars (a $ sign is fine), the date paid, a tidy note");
  const bad = (f: Partial<Record<"service" | "amount" | "paidOn" | "note", string>>) => {
    const r = parseTopUp({ service: "x", amount: "10", paidOn: "2026-10-01", note: "", ...f }, "2026-10-24");
    return r.ok ? "ok" : r.error;
  };
  expect(bad({ service: "stripe" }) === "service" && bad({ amount: "0" }) === "amount" && bad({ amount: "1,000" }) === "amount" && bad({ amount: "10.001" }) === "amount" && bad({ paidOn: "2026-10-25" }) === "date" && bad({ paidOn: "yesterday" }) === "date", "a top-up is refused for an unknown account, a bad amount or a future date");

  const rows = aggregateStages([
    { write: { calls: 1, costUsd: 0.3, models: ["claude-opus-5"] }, select: { calls: 1, costUsd: 0.01, models: ["claude-haiku-4-5"] } },
    { write: { calls: 2, costUsd: 0.5, models: ["claude-opus-5"] }, pictures: { calls: 5, costUsd: 0.2, webSearches: 9, models: ["claude-haiku-4-5", "claude-sonnet-5-5"] } },
    null,
  ]);
  expect(rows.map((r) => r.key).join(",") === "select,write,pictures" && rows[1].calls === 3 && Math.abs(rows[1].costUsd - 0.8) < 1e-9 && rows[2].webSearches === 9, "stages: added up across papers, in the paper's order");
  expect(stageLabel("factcheck") === "Fact-checking" && stageLabel("something-new") === "something-new" && modelName("claude-opus-5") === "Opus 5", "stage and model names in plain words; unknown ones shown as they are");
}

// --- Reader feedback (lib/feedbackForm.ts) ---
{
  const ok = parseFeedback({ rating: "4", comment: "  Loved the deep dive.\r\nLess crypto.  " });
  expect(ok.ok && ok.value.rating === 4 && ok.value.comment === "Loved the deep dive.\nLess crypto.", "feedback: a rating from 1 to 5 and a tidied comment");
  const empty = parseFeedback({ rating: 5, comment: "   " });
  expect(empty.ok && empty.value.comment === null, "feedback: an empty comment is saved as no comment");
  expect(["0", "6", "4.5", "", "five", null].every((r) => !parseFeedback({ rating: r, comment: "x" }).ok), "feedback: no rating, or one outside 1-5, is refused");
  const long = parseFeedback({ rating: 3, comment: "x".repeat(5000) });
  expect(long.ok && long.value.comment!.length === COMMENT_MAX, "feedback: a comment is cut at 2,000 characters (the database's limit)");
  expect(stars(4) === "★★★★☆" && stars(1) === "★☆☆☆☆" && ratingLabel(5) === "Loved it" && ratingLabel(1) === "Not for me", "ratings shown as stars and words");
  expect(LINKS_SLUG.test("2026-10-26-abcdefghij12") && !LINKS_SLUG.test("2026-10-26-short") && !LINKS_SLUG.test("../etc/passwd") && !LINKS_SLUG.test("2026-10-26-ABCDEFGHIJ12"), "a paper's feedback address takes only a real links-page name");
}

console.log(failures ? `\n${failures} test(s) FAILED` : "\nall website tests passed");
if (failures) process.exitCode = 1;
