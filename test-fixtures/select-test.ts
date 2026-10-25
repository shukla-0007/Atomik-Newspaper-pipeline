// Tests for the select stage's pool split (src/editorial/v2/select.ts): the
// reader's longer X posts always reach the writer; Haiku ranks the rest.
// Free — no API calls (the split and merge are plain code). Run: npm run test:select
import type { SourceItem } from "../src/types/index.js";
import { MAX_ITEMS_FOR_WRITER, mergeSelection, splitForSelect, WEB_MIN, X_POST_MIN_WORDS } from "../src/editorial/v2/select.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
const x = (id: string, n = 20): SourceItem => ({ id, source: "x", readerId: "R000", url: `https://x.com/a/status/${id}`, author: "@a", publication: "X", publishedAt: "2026-09-30T00:00:00Z", text: words(n) });
const web = (id: string): SourceItem => ({ id, source: "rss", readerId: "R000", url: `https://example.com/${id}`, author: "A", publication: "Wired", publishedAt: "2026-09-30T00:00:00Z", title: id, text: words(40) });

// The eighteenth run's pool: 27 X posts long enough to print, 10 short ones, 110 web articles.
const longX = Array.from({ length: 27 }, (_, i) => x(`x${i}`));
const shortX = Array.from({ length: 10 }, (_, i) => x(`s${i}`, 6));
const webItems = Array.from({ length: 110 }, (_, i) => web(`w${i}`));
const pool = [...webItems, ...shortX, ...longX]; // web first, as the pool arrives

const { kept, toRank, places } = splitForSelect(pool);
expect(kept.length === 27 && kept.every((i) => i.source === "x" && i.text.split(" ").length >= X_POST_MIN_WORDS), "every X post of 12+ words is kept without asking Haiku");
expect(toRank.length === 120 && shortX.every((s) => toRank.includes(s)) && !toRank.some((i) => kept.includes(i)), "short X posts and all web items go to Haiku to rank; kept posts aren't ranked again");
expect(places === MAX_ITEMS_FOR_WRITER - 27, "Haiku ranks only the places left (90 - 27 = 63)");

// Haiku answers as it did that night: 60 ids, all web.
const answer = webItems.slice(0, 60).map((i) => i.id);
const merged = mergeSelection(kept, toRank, places, answer);
const substantialX = merged.selected.filter((i) => i.source === "x" && i.text.split(" ").length >= X_POST_MIN_WORDS).length;
expect(substantialX === 27 && substantialX >= 4, "replay of the eighteenth run: all 27 longer X posts reach the writer, so page 2 is the X page (it needs 4)");
expect(merged.selected.length === MAX_ITEMS_FOR_WRITER && merged.ranked === 60 && merged.toppedUp === 3, "Haiku's 60 plus a top-up of 3 fills exactly 90");
expect(merged.selected.slice(0, 27).every((i) => kept.includes(i)) && merged.selected[27].id === answer[0], "kept X posts first, then Haiku's order");

const messy = mergeSelection(kept, toRank, places, ["w5", "w5", "nope", longX[0].id, "w6"]);
expect(messy.ranked === 2 && messy.selected.filter((i) => i.id === "w5").length === 1 && messy.selected.filter((i) => i.id === longX[0].id).length === 1, "repeated, unknown and already-kept ids in Haiku's answer are ignored");
expect(new Set(messy.selected.map((i) => i.id)).size === messy.selected.length && messy.selected.length === MAX_ITEMS_FOR_WRITER, "no item twice, never more than 90");

const flood = Array.from({ length: 70 }, (_, i) => x(`f${i}`));
const big = splitForSelect([...webItems, ...flood]);
expect(big.kept.length === 40 && big.places === 50 && big.toRank.filter((i) => i.source === "x").length === 30, "a flood of X posts: 40 kept, the rest ranked with the web items (web still gets most places)");

// R002's second paid run (2026-10-26): Haiku spent nearly every open place on more X posts.
{
  const xAnswer = [...big.toRank.filter((i) => i.source === "x").map((i) => i.id), ...webItems.slice(0, 20).map((i) => i.id)];
  const m = mergeSelection(big.kept, big.toRank, big.places, xAnswer);
  const webCount = m.selected.filter((i) => i.source !== "x").length;
  expect(webCount === WEB_MIN && m.webAdded === 20 && m.selected.length === MAX_ITEMS_FOR_WRITER, `the writer still gets ${WEB_MIN} web articles: Haiku's lowest-ranked extra X posts give way (got ${webCount}, added ${m.webAdded})`);
  expect(big.kept.every((k) => m.selected.includes(k)), "the reader's kept X posts are never swapped out");
}

const quiet = splitForSelect(webItems);
expect(quiet.kept.length === 0 && quiet.places === MAX_ITEMS_FOR_WRITER, "no X tonight: Haiku ranks all 90 places, as before");

console.log(failures ? `\n${failures} select test(s) FAILED` : "\nall select tests passed");
if (failures) process.exitCode = 1;
