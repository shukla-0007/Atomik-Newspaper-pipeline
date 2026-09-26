// Deliberate-failure self-test for the per-paper checks (src/checks/paper.ts):
// proves each check actually CATCHES its problem rather than trivially
// passing. Free — no API calls, no rendering. Run: npm run test:checks
import type { SourceItem } from "../src/types/index.js";
import type { Paper, StoryBlock } from "../src/render/v2/types.js";
import { criticalFailure, runPaperChecks } from "../src/checks/paper.js";

const item = (id: string, text: string, url = `https://example.com/${id}`): SourceItem => ({
  id, source: "rss", readerId: "R000", url, author: "Test", publishedAt: "2026-09-25T00:00:00Z", title: `Title ${id}`, text,
});
const items = [item("a", "Alpha text with the exact quoted words in it."), item("b", "Beta text."), item("c", "Gamma text.", "ftp://not-a-web-url")];
const byId = new Map(items.map((i) => [i.id, i]));
const story = (headline: string, ids: string[], body = "Body text."): StoryBlock => ({ headline, paragraphs: [body], sourceIds: ids });

const good: Paper = {
  front: {
    variant: "classic",
    masthead: { title: "T", tagline: "", editionLabel: "", readerName: "R", sourceCount: 1, volume: "", dateLabel: "", slogan: "" },
    stats: [], lead: story("Front lead", ["a"]), feed: [], wire: [], inBrief: [], footer: { left: "" },
  },
  page2: { label: "", lead: story("Page two lead", ["a"]), stories: [], quickHits: [], quote: { quote: "the exact quoted words", attribution: "x", sourceIds: ["a"] } },
  page3: { label: "", lead: story("Page three lead", ["b"]), stories: [], quickHits: [] },
  page4: { deepDive: story("Deep dive", ["a", "b"]), worthWatching: [], moreThisWeek: [], feedback: { headline: "", text: "" }, colophon: "" },
};
const cleanRender = { pageCount: 4, unresolvedModules: [], foreignFonts: [], moduleSpace: [{ module: "page3:stories", spareMm: 12 }] };

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};
const failed = (p: Paper, render = cleanRender) => runPaperChecks(p, render, byId).filter((r) => !r.passed && !r.skipped).map((r) => r.name);

expect(failed(good).length === 0, `a clean paper passes every check (failed: ${failed(good).join(", ") || "none"})`);

const broken: Paper = structuredClone(good);
broken.page3.stories = [
  story("Front lead", ["b"]), // duplicate headline
  story("x".repeat(150), ["b"]), // headline too long
  story("Unsourced story", []),
  story("Ghost source", ["zzz"]),
  story("Sensitive", ["b"], "Your OTP is 123456."),
  story("Bad link", ["c"]),
];
broken.page2.quote = { quote: "words that were never said", attribution: "x", sourceIds: ["a"] };
broken.page4.stories = [story("Unsourced back story", [])];
const names = failed(broken, { pageCount: 5, unresolvedModules: ["page3:stories"], foreignFonts: ["HAAAAA+SomeSystemFont"], moduleSpace: [{ module: "page3:stories", spareMm: 174 }] });
for (const [check, what] of [
  ["exactly-4-pages", "a 5-page PDF"],
  ["everything-fits", "a module still overflowing after fitting"],
  ["bundled-fonts-only", "a non-bundled font in the PDF"],
  ["no-duplicate-headlines", "a duplicate headline"],
  ["headline-length", "an over-long headline"],
  ["sourced:page3.stories[2]", "an item with no source"],
  ["sourced:page3.stories[3]", "an item citing a source that wasn't fetched"],
  ["quote-verbatim:page2.quote", "a quote not found word for word in its source"],
  ["no-sensitive-content", "an OTP in printed text"],
  ["qr-urls-valid", "a non-http(s) source URL"],
  ["pages-filled", "a module left 174mm empty"],
  ["sourced:page4.stories[0]", "an unsourced back-page story"],
] as const) expect(names.some((n) => n.startsWith(check)), `catches ${what} (${check})`);

expect(criticalFailure(runPaperChecks(broken, { ...cleanRender, pageCount: 5 }, byId))?.startsWith("exactly-4-pages") === true, "a wrong page count is a critical failure (triggers the fallback edition)");
const emptyLead: Paper = structuredClone(good);
emptyLead.front.lead = { headline: "Empty", paragraphs: [] };
expect(criticalFailure(runPaperChecks(emptyLead, cleanRender, byId))?.startsWith("has-content:front.lead") === true, "an empty front lead is a critical failure");

console.log(failures ? `\n${failures} check test(s) FAILED` : "\nall check tests passed");
if (failures) process.exitCode = 1;
