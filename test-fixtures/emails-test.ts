// Tests for the pipeline's emails (user decision, 2026-10-24): what "your paper
// is ready" and the operator alerts say, when each alert fires, and the mail
// settings. Free — nothing is sent (a recording transport), no database.
// Run: npm run test:emails
import nodemailer from "nodemailer";
import { alertEmail, paperReadyEmail } from "../src/lib/emails.js";
import { alertsFor, type OpsState } from "../src/lib/alerts.js";
import { mailSettings, maskEmail, sendLogged, siteUrl, useTransport } from "../src/lib/mail.js";
import { notifyPaperReady, runAlertChecks } from "../src/lib/notify.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};
delete process.env.DATABASE_URL; // never touch a database here
const withEnv = async (vars: Record<string, string | undefined>, fn: () => unknown) => {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
};

// --- "Your paper is ready" ---
const ready = paperReadyEmail({
  name: "Arthur <Z>",
  dateLabel: "Monday, October 26, 2026",
  downloadUrl: "https://x.supabase.co/storage/v1/object/sign/editions/p.pdf?token=abc&download=a.pdf",
  accountUrl: "https://atomik.vercel.app/account",
  linksUrl: "https://atomik.vercel.app/l/2026-10-26-abcdefghij12",
  feedbackUrl: "https://atomik.vercel.app/feedback/2026-10-26-abcdefghij12",
});
expect(ready.subject === "Your Atomik News for Monday, October 26, 2026 is ready", "subject names the edition");
expect(["Hello Arthur <Z>,", "Download it (PDF, link works for 7 days): https://x.supabase.co", "All your papers: https://atomik.vercel.app/account", "Every link in this edition:", "Tell us what you think of it: https://atomik.vercel.app/feedback/", "Pause or cancel any time"].every((s) => ready.text.includes(s)), "the plain-text version has every link and how to stop");
expect(ready.html.includes("Arthur &lt;Z&gt;") && !ready.html.includes("<Z>") && ready.html.includes("token=abc&amp;download=a.pdf"), "the HTML version escapes the name and the links");
const bare = paperReadyEmail({ name: "Meera", dateLabel: "Monday, October 26, 2026" });
expect(!bare.text.includes("Download") && !bare.html.includes("Download") && !bare.text.includes("undefined"), "with no stored PDF or website, it still makes sense (no empty links)");

// --- Alerts: wording ---
const one = alertEmail([{ key: "a", title: "The papers run failed", lines: ["Edition 2026-10-26: no active readers."] }], "https://atomik.vercel.app/admin/system");
const two = alertEmail([
  { key: "a", title: "One <thing>", lines: ["x"] },
  { key: "b", title: "Another", lines: ["y"] },
]);
expect(one.subject === "Atomik News: The papers run failed" && two.subject === "Atomik News: 2 things need a look", "one problem names itself in the subject; several are counted");
expect(one.text.includes("Details: https://atomik.vercel.app/admin/system") && two.html.includes("One &lt;thing&gt;"), "alerts link to the admin page and escape their text");

// --- Alerts: when each fires ---
const now = new Date("2026-10-26T12:00:00Z");
const h = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
const base = (): OpsState => ({
  now,
  latest: { collect: { id: "1", status: "ok", startedAt: h(1), finishedAt: h(1), detail: {} }, papers: { id: "2", status: "ok", startedAt: h(10), finishedAt: h(9), detail: { mode: "ai", date: "2026-10-26", built: 3 } }, backup: { id: "3", status: "ok", startedAt: h(48), finishedAt: h(48), detail: {} } },
  lastOk: { collect: h(1), papers: h(9), backup: h(48) },
  space: { dbBytes: 20e6, dbLimit: 500e6, storageBytes: 50e6, storageLimit: 1e9 },
  credits: [
    { service: "anthropic", remainingUsd: 40, weeklyNeedUsd: 6 },
    { service: "x", remainingUsd: 9, weeklyNeedUsd: 4 },
  ],
  readerEmailFailures: 0,
});
const keys = (s: OpsState) => alertsFor(s).map((a) => a.key);
expect(keys(base()).length === 0, "all healthy: no alerts");

let s = base();
s.latest.papers = { id: "7", status: "failed", startedAt: h(2), finishedAt: h(1), detail: { mode: "ai", date: "2026-10-26", error: "could not load readers" } };
expect(keys(s)[0] === "papers-failed:7" && alertsFor(s)[0].lines[0].includes("could not load readers") && alertsFor(s)[0].repeatHours === undefined, "a failed run: one alert for that run, saying why, never repeated");
s = base();
s.latest.papers = { id: "8", status: "running", startedAt: h(4), finishedAt: null, detail: { mode: "ai" } };
expect(keys(s)[0] === "papers-stuck:8", "a run still going after 3 hours: it crashed");
s.latest.papers = { id: "8", status: "running", startedAt: h(1), finishedAt: null, detail: { mode: "ai" } };
expect(keys(s).length === 0, "a run under 3 hours old is just running");
s = base();
s.latest.papers = { id: "9", status: "ok", startedAt: h(2), finishedAt: h(1), detail: { mode: "ai", built: 2, fallback: 1 } };
expect(keys(s)[0] === "papers-issues:9" && alertsFor(s)[0].title.includes("fallback edition"), "a fallback edition is reported once");
s.latest.papers = { id: "11", status: "ok", startedAt: h(2), finishedAt: h(1), detail: { mode: "ai", built: 3, held: 1, heldReaders: [{ readerCode: "R100", reason: "repeat at page4.deepDive" }] } };
expect(keys(s).join() === "papers-held:11" && alertsFor(s)[0].lines.some((l) => l.includes("R100: repeat at page4.deepDive")), "a paper held by the release gate is reported, with its reader and why");
s.latest.papers = { id: "10", status: "failed", startedAt: h(2), finishedAt: h(1), detail: { mode: "free" } };
expect(keys(s).length === 0, "a free test run never emails the operator");
s = base();
s.lastOk.collect = h(12);
expect(JSON.stringify(alertsFor(s).map((a) => [a.key, a.repeatHours])) === '[["collect-stale",24]]', "no collection for over 9 hours: repeated at most daily");
s = base();
s.latest.backup = { id: "11", status: "failed", startedAt: h(1), finishedAt: h(1), detail: {} };
expect(keys(s)[0] === "backup-failed:11", "a failed backup");
s = base();
s.lastOk.backup = h(9 * 24);
expect(keys(s)[0] === "backup-missing", "no backup for over 8 days");
s = base();
s.latest.backup = undefined;
s.lastOk.backup = undefined;
expect(keys(s).length === 0, "no backup ever (not set up yet): no alert");
s = base();
s.space.dbBytes = 460e6;
s.space.storageBytes = 950e6;
expect(keys(s).join() === "space-db,space-storage", "90% of the database or storage: an alert each");
s = base();
s.credits[1].remainingUsd = 3;
expect(keys(s).join() === "credit-x" && alertsFor(s)[0].lines[0].includes("$3.00 left"), "credit for less than a week of papers");
s.credits = [{ service: "anthropic", weeklyNeedUsd: 6 }, { service: "x", remainingUsd: 1, weeklyNeedUsd: 0 }];
expect(keys(s).length === 0, "no top-ups logged, or no paid run yet: no credit alert");
s = base();
s.readerEmailFailures = 2;
expect(keys(s)[0] === "reader-emails-failed:2026-10-26", "failed reader emails: one alert a day");

// --- Settings ---
await withEnv({ SMTP_USER: undefined, SMTP_PASS: "x" }, () => expect(mailSettings() === undefined, "no Gmail address or app password: email is off"));
await withEnv({ SMTP_USER: "ops@gmail.com", SMTP_PASS: "abcd efgh ijkl mnop", SMTP_HOST: undefined, SMTP_PORT: undefined, MAIL_FROM: undefined, OPERATOR_EMAIL: undefined }, () => {
  const m = mailSettings()!;
  expect(m.host === "smtp.gmail.com" && m.port === 465 && m.pass === "abcdefghijklmnop" && m.from === '"Atomik News" <ops@gmail.com>' && m.operator === "ops@gmail.com", "defaults: Gmail on 465, the app password without its spaces, alerts to the same address");
});
await withEnv({ SITE_URL: undefined, LINKS_BASE_URL: "https://atomik.vercel.app/l/" }, () => expect(siteUrl() === "https://atomik.vercel.app", "the website's address comes from the links pages' address"));
await withEnv({ SITE_URL: "https://atomik.news/", LINKS_BASE_URL: "https://atomik.vercel.app/l" }, () => expect(siteUrl() === "https://atomik.news", "SITE_URL wins"));
await withEnv({ SITE_URL: undefined, LINKS_BASE_URL: "https://atomik-links.pages.dev" }, () => expect(siteUrl() === undefined, "Cloudflare links pages say nothing about the website"));
expect(maskEmail("arthur@gmail.com") === "a•••@gmail.com", "addresses are masked in logs");

// --- Sending (a recording transport, not Gmail) ---
const sent: { envelope: { to: string[] }; message: string }[] = [];
const recorder = nodemailer.createTransport({ jsonTransport: true });
const realSend = recorder.sendMail.bind(recorder);
recorder.sendMail = (async (mail: nodemailer.SendMailOptions) => {
  const info = await realSend(mail);
  sent.push(info as unknown as { envelope: { to: string[] }; message: string });
  return info;
}) as typeof recorder.sendMail;
useTransport(recorder);
await withEnv({ SMTP_USER: "ops@gmail.com", SMTP_PASS: "x" }, async () => {
  const error = await sendLogged(mailSettings()!, "alert", ["k"], { to: "me@example.com", ...one });
  const msg = JSON.parse(sent[0]?.message ?? "{}");
  expect(error === undefined && sent[0]?.envelope.to[0] === "me@example.com" && msg.subject === one.subject && msg.from?.address === "ops@gmail.com" && typeof msg.html === "string", "an email goes from the Gmail address with both versions");
});
await withEnv({ READER_EMAILS: undefined, SMTP_USER: "ops@gmail.com", SMTP_PASS: "x" }, async () => {
  const r = await notifyPaperReady({ readerCode: "R100", date: "2026-10-26", name: "A" }, async () => "u");
  expect(r.startsWith("not sent (READER_EMAILS"), "readers are only emailed when READER_EMAILS=true (the hosted weekly job)");
});
await withEnv({ READER_EMAILS: "true", SMTP_USER: undefined, SMTP_PASS: undefined }, async () => {
  const r = await notifyPaperReady({ readerCode: "R100", date: "2026-10-26", name: "A" }, async () => "u");
  expect(r.startsWith("not sent (SMTP_USER"), "without Gmail settings nothing is sent, and nothing fails");
  expect((await runAlertChecks()).startsWith("alerts: off"), "alerts are off without Gmail settings");
});
useTransport(undefined);

console.log(failures ? `\n${failures} email test(s) FAILED` : "\nall email tests passed");
process.exit(failures ? 1 : 0);
