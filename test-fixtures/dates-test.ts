// Tests for the edition date (the reading morning, in IST) and the feed
// freshness window. Free — no network. Run: npm run test:dates
import { editionDate } from "../src/lib/editionDate.js";
import { withinLookback } from "../src/ingest/rss.js";
import { windowLabel } from "../src/render/v2/brand.js";
import type { SourceItem } from "../src/types/index.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

delete process.env.PAPER_TIME_ZONE; // default: Asia/Kolkata (UTC+5:30)
const ist = (s: string) => new Date(`${s}+05:30`);
expect(editionDate(ist("2026-09-26T21:30:00")) === "2026-09-27", "a 21:30 IST run is the next morning's paper");
expect(editionDate(ist("2026-09-26T23:59:00")) === "2026-09-27", "a 23:59 IST run is the next morning's paper");
expect(editionDate(ist("2026-09-27T00:40:00")) === "2026-09-27", "a re-run just after midnight IST is still that morning's paper");
expect(editionDate(new Date("2026-09-26T17:53:00Z")) === "2026-09-27", "the fifth paid run's time (17:53 UTC = 23:23 IST) dates 27 September");
expect(editionDate(ist("2026-12-31T22:00:00")) === "2027-01-01", "year boundary");
process.env.PAPER_TIME_ZONE = "Not/AZone";
let threw = false;
try {
  editionDate();
} catch {
  threw = true;
}
expect(threw, "an invalid PAPER_TIME_ZONE fails loudly instead of silently using UTC");
delete process.env.PAPER_TIME_ZONE;

const now = new Date("2026-09-26T17:53:00Z");
const item = (id: string, source: SourceItem["source"], hoursOld: number): SourceItem => ({ id, source, readerId: "R000", url: `https://example.com/${id}`, author: "a", publishedAt: new Date(now.getTime() - hoursOld * 3_600_000).toISOString(), text: "t" });
const pool = [item("fresh-rss", "rss", 3), item("old-rss", "rss", 30), item("fresh-yt", "youtube", 20), item("old-yt", "youtube", 24 * 40)];
delete process.env.RSS_LOOKBACK_HOURS;
delete process.env.YOUTUBE_LOOKBACK_HOURS;
expect(withinLookback(pool, now).map((i) => i.id).join() === "fresh-rss,old-rss,fresh-yt", "default 7-day window (weekly paper, 2026-10-02): a 30-hour-old article is in, a 40-day-old video is out");
process.env.RSS_LOOKBACK_HOURS = "24";
expect(withinLookback(pool, now).map((i) => i.id).join() === "fresh-rss,fresh-yt", "a 24h window (set in .env) leaves out a 30-hour-old article");
delete process.env.RSS_LOOKBACK_HOURS;
process.env.YOUTUBE_LOOKBACK_HOURS = "1000";
threw = false;
try {
  withinLookback(pool, now);
} catch {
  threw = true;
}
expect(threw, "an out-of-range lookback in .env fails loudly");
process.env.YOUTUBE_LOOKBACK_HOURS = "168";
expect(withinLookback(pool, now).map((i) => i.id).join() === "fresh-rss,old-rss,fresh-yt", "a 7-day YouTube window still excludes a 40-day-old video");
delete process.env.YOUTUBE_LOOKBACK_HOURS;

expect(windowLabel(24) === "last 24 hours" && windowLabel(168) === "last 7 days" && windowLabel(36) === "last 36 hours", "page labels follow the window");

console.log(failures ? `\n${failures} date test(s) FAILED` : "\nall date tests passed");
if (failures) process.exitCode = 1;
