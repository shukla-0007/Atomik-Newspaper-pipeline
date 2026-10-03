// The website's pure rules: what readers type, and what a subscription can do
// next. Free, no database. Run: npm test
import { cleanName, isTimeZone, normalizeHandle, parseList, safeNext, timeZoneList } from "../lib/validate";
import { hasLapsed, nextStatus } from "../lib/lifecycle";
import { normalizePem } from "../lib/pem";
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

console.log(failures ? `\n${failures} test(s) FAILED` : "\nall website tests passed");
if (failures) process.exitCode = 1;
