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

// picture-coverage is a report (this fixture has no pictures); it has its own tests below.
const failedButCoverage = (p: Paper) => failed(p).filter((n) => n !== "picture-coverage");
expect(failedButCoverage(good).length === 0, `a clean paper passes every check (failed: ${failedButCoverage(good).join(", ") || "none"})`);
{
  const cov = (p: Paper) => runPaperChecks(p, cleanRender, byId).find((r) => r.name === "picture-coverage")!;
  const bare = cov(good);
  expect(!bare.passed && /^0 of \d+ printed stories have a picture/.test(bare.detail ?? ""), `picture coverage is reported: "${bare.detail}"`);
  const pictured = structuredClone(good);
  for (const s of [pictured.front.lead, ...pictured.front.feed, pictured.front.anchor, pictured.page2.lead, ...pictured.page2.stories, pictured.page3.lead, ...pictured.page3.stories, pictured.page4.deepDive, ...(pictured.page4.stories ?? [])]) {
    if (s) s.image = { src: "data:image/jpeg;base64,x", alt: "" };
  }
  expect(cov(pictured).passed, `every story pictured: coverage passes ("${cov(pictured).detail}")`);
  expect(criticalFailure(runPaperChecks(good, cleanRender, byId)) === undefined, "low picture coverage never fails a paper (not a critical check)");
}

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

// One story, once (2026-10-02): a story retold from another outlet is reported, never blocks a paper.
{
  const copies = [
    { ...item("v", "Google released Gemini 4 Argon."), publication: "The Verge", title: "Google releases Gemini 4 Argon" },
    { ...item("e", "Gemini 4 Argon is out."), publication: "Engadget", title: "Google's first Gemini 4 model is Argon" },
  ];
  const withCopies = new Map([...byId, ...copies.map((i) => [i.id, i] as [string, SourceItem])]);
  const twice: Paper = structuredClone(good);
  twice.page3.stories = [story("Google ships Gemini 4 Argon", ["v"])];
  twice.page3.quickHits = [{ lead: "Argon", text: "Google's first Gemini 4 model.", sourceIds: ["e"] }];
  const results = runPaperChecks(twice, cleanRender, withCopies);
  const once = results.find((r) => r.name === "one-story-once")!;
  expect(!once.passed && once.detail === "page3.quickHits[0] retells page3.stories[0]", `a story printed twice is reported ("${once.detail}")`);
  expect(criticalFailure(results) === undefined, "a retold story never fails a paper (not a critical check)");
}

console.log(failures ? `\n${failures} check test(s) FAILED` : "\nall check tests passed");
if (failures) process.exitCode = 1;
