// Tests for the fallback edition's story choice (src/editorial/paperMock.ts).
// Free — no API calls. Run: npm run test:fallback
import type { Reader, SourceItem } from "../src/types/index.js";
import { buildMockPaper } from "../src/editorial/paperMock.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const reader: Reader = { readerCode: "R000", name: "Test", plusAddress: "", timeZone: "Asia/Kolkata", interests: ["AI"], topicsToSkip: [], tone: "plain", youtubeChannelIds: [] };
const text = (n: number) => Array.from({ length: Math.ceil(n / 10) }, (_, i) => `Sentence ${i} about the AI product launch goes here today.`).join(" ");
let hour = 23;
const web = (id: string, words: number): SourceItem => ({ id, source: "rss", readerId: "R000", url: `https://example.com/${id}`, author: "A", publication: "Example", publishedAt: `2026-09-28T${String(hour--).padStart(2, "0")}:00:00Z`, title: `AI story ${id}`, text: text(words) });

// The eighth paid run's fallback (2026-09-28): the newest item was a 35-word event advert.
const items = [web("advert", 35), web("short", 60), web("long", 180), web("longer", 400), ...Array.from({ length: 12 }, (_, i) => web(`s${i}`, 40))];
const paper = buildMockPaper(reader, items, { date: "2026-09-29", fallback: true });
expect(paper.front.lead.sourceIds?.[0] === "long", `front lead is the top-ranked item with enough text for a lead, not the first 30-word item (got ${paper.front.lead.sourceIds?.[0]})`);
expect(paper.page4.deepDive.sourceIds?.[0] === "longer", "the deep dive still gets the longest remaining item");

const thin = buildMockPaper(reader, [web("a", 35), web("b", 70), web("c", 50)], { date: "2026-09-29", fallback: true });
expect(thin.front.lead.sourceIds?.[0] === "b", "with no lead-length item, the front lead is the longest one");

console.log(failures ? `\n${failures} fallback test(s) FAILED` : "\nall fallback tests passed");
if (failures) process.exitCode = 1;
