import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import type { BriefItem, FrontPage, Paper, StoryBlock } from "../render/v2/types.js";
import { LayoutEngine } from "../render/v2/render.js";
import { fitPaper } from "../render/v2/fit.js";
import { foreignFonts } from "../render/v2/pdfFonts.js";
import { prose, stripEmoji } from "../render/v2/text.js";
import { arrangeForPrint } from "../lib/arrange.js";
import { sentenceSplit } from "../render/v2/cards.js";

// Stress test for the picture-card layout + fit step (2026-10-01): whole
// papers with deliberately awkward content, through the same path as a real
// edition (arrangeForPrint, then fitPaper, then the print PDF), and hard
// assertions about what the fit step is allowed to do. Free, no API calls.
// Exits non-zero on any failure.
//
//   npm run design:stress
//
// Per scenario it asserts:
//   1. the print PDF is exactly four pages
//   2. headlines are untouched
//   3. every story's kept text is a leading run of the original — whole
//      sentences; only a story left with its FIRST sentence alone may have
//      that sentence cut at a word and marked "…" (2026-10-25: no more
//      half-sentences after whole ones);
//      nothing reworded, reordered or invented
//   4. every list keeps its original order, only the lowest-ranked tail dropped
//   5. stories keep their order (a dropped card row removes whole stories)
//   6. every printed story card carries a picture
//   7. anything still not fitting is reported (unresolved), never silently
//      clipped, and matches what the scenario expects
//   8. only bundled fonts are embedded — every scenario

const OUT = path.resolve("data/design-preview/stress");
const front = JSON.parse(await readFile("test-fixtures/layout/front-sample.json", "utf-8")) as FrontPage;
const inside = JSON.parse(await readFile("test-fixtures/layout/inside-sample.json", "utf-8")) as Omit<Paper, "front">;
const sentence = (i: number) => `Sentence number ${i} adds one more plain fact to the story for testing.`;
const bulk = (n: number) => Array.from({ length: n }, (_, i) => sentence(i)).join(" ");
// A grey pixel: the layout crops every picture to its frame, so any picture tests the geometry.
const PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=";
const pic = (s: StoryBlock, credit = "Test"): StoryBlock => ({ ...s, image: { src: PIXEL, alt: s.headline, credit } });
const card = (i: number, tag: string): StoryBlock => pic({ kicker: "Test", headline: `${tag} story ${i + 1} with an ordinary headline`, paragraphs: [bulk(3)], source: { label: "Test Outlet" }, sourceIds: [`${tag}${i}`] });

/** The sample paper, every story pictured, page 3 deep enough to fill the front page's cards. */
function basePaper(): Paper {
  const p: Paper = structuredClone({ front, ...inside });
  p.front.lead = pic(p.front.lead);
  p.front.feed = p.front.feed.map((s) => pic(s));
  if (p.front.anchor) p.front.anchor = pic(p.front.anchor);
  p.page2.lead = pic(p.page2.lead);
  p.page2.stories = p.page2.stories.map((s) => pic(s));
  p.page3.lead = pic(p.page3.lead);
  p.page3.stories = [...p.page3.stories.map((s) => pic(s)), ...Array.from({ length: 8 }, (_, i) => card(i, "Web"))];
  p.page4.deepDive = pic(p.page4.deepDive);
  p.page4.stories = Array.from({ length: 5 }, (_, i) => card(i, "Back"));
  return p;
}

interface Scenario {
  name: string;
  paper: Paper;
  expectUnresolved?: string[]; // "front:main" — allowed/expected to remain unresolved
  expectForeignFonts?: boolean; // the font guard must fire
  expectCards?: { front?: number; page2?: number; page3?: number }; // printed story cards, at least
}

const scenarios: Scenario[] = [
  // The front holds one row of cards or two, depending on the lead's height (a dek costs the second).
  { name: "baseline", paper: basePaper(), expectCards: { front: 3, page2: 6, page3: 6 } },
  (() => {
    const p = basePaper();
    p.front.lead.headline = "Founders Who Raised Seed Rounds Without a Product Are Now Discovering That Series A Investors Want Revenue, Retention and a Plan";
    p.page3.stories[0].headline = "A card headline long enough to take five or six full lines in a narrow card column at this size";
    return { name: "very-long-headlines", paper: p };
  })(),
  (() => {
    const p = basePaper();
    for (const s of [p.front.lead, ...p.front.feed, ...p.page2.stories, ...p.page3.stories, p.page2.lead, p.page3.lead, p.page4.deepDive, ...(p.page4.stories ?? [])]) s.paragraphs = [bulk(30), bulk(30)];
    return { name: "giant-text-everywhere", paper: p, expectCards: { front: 3, page2: 6, page3: 6 } };
  })(),
  (() => {
    const p = basePaper();
    for (const s of [p.front.lead, p.page2.lead, p.page3.lead, p.page4.deepDive]) delete s.image;
    p.front.lead.paragraphs = [bulk(40)];
    p.page4.deepDive.paragraphs = [bulk(60)];
    return { name: "text-only-leads", paper: p };
  })(),
  (() => {
    const p = basePaper();
    p.front.lead.paragraphs = ["A short lead with barely any text. It has two sentences."];
    p.page4.deepDive.paragraphs = [bulk(2)];
    return { name: "very-short-leads", paper: p };
  })(),
  (() => {
    const p = basePaper();
    p.front.feed = []; p.front.wire = []; p.front.inBrief = []; delete p.front.anchor;
    p.page2.stories = []; p.page2.quickHits = []; delete p.page2.quote;
    p.page3.stories = []; p.page3.quickHits = [];
    p.page4.stories = []; p.page4.moreThisWeek = []; delete p.page4.funFact;
    return { name: "almost-empty", paper: p };
  })(),
  (() => {
    const p = basePaper();
    for (const s of [...p.front.feed, ...p.page2.stories, ...p.page3.stories]) delete s.image;
    return { name: "no-card-pictures", paper: p, expectCards: { front: 0, page2: 0, page3: 0 } };
  })(),
  (() => {
    const p = basePaper();
    p.front.wire = [];
    p.front.inBrief = Array.from({ length: 30 }, (_, i): BriefItem => ({ lead: "", text: `In brief item ${i + 1}, about one line long`, source: "Test" }));
    return { name: "no-wire-brief-continues", paper: p };
  })(),
  (() => {
    const p = basePaper();
    p.front.wire = Array.from({ length: 15 }, (_, i) => ({ company: `Company ${i + 1}`, amount: `$${(i + 1) * 10}M`, meta: "Series A · test", note: sentence(i) }));
    return { name: "fifteen-wire-items", paper: p };
  })(),
  (() => {
    const p = basePaper();
    p.page3.stories = p.page3.stories.slice(0, 4); // after the front takes its cards: rows of 1-2
    return { name: "few-page3-stories", paper: p };
  })(),
  (() => {
    const p = basePaper();
    p.page3.stories = Array.from({ length: 40 }, (_, i) => card(i, "Many"));
    p.page3.quickHits = Array.from({ length: 40 }, (_, i): BriefItem => ({ lead: "", text: `Quick hit ${i + 1}`, source: "Test" }));
    return { name: "forty-page3-stories", paper: p, expectCards: { front: 3, page3: 6 } };
  })(),
  (() => {
    const p = basePaper();
    if (p.page2.quote) p.page2.quote.quote = bulk(4);
    return { name: "huge-pull-quote", paper: p };
  })(),
  (() => {
    const p = basePaper();
    p.front.feed[0].paragraphs = ["See https://example.com/a/very/long/path/that/has/no/natural/break/points/at/all/whatsoever?utm_source=x for the thread from @an_extremely_long_handle_name."];
    return { name: "long-unbreakable-strings", paper: p };
  })(),
  (() => {
    const p = basePaper();
    p.front.feed[0].headline = "Founders are shipping 🚀 faster than ever";
    p.front.feed[0].paragraphs = ["Posts with emoji 🔥🎉 and “smart quotes” — plus café, naïve, São Paulo, © ® ™ € £ ₹ ✓ → ★ — must render."];
    return { name: "emoji-and-unicode", paper: p };
  })(),
  (() => {
    // A script no bundled font covers: the guard MUST catch it (the system
    // font borrowed for it won't exist on the CI runner).
    const p = basePaper();
    p.front.feed[0].paragraphs = ["A founder quoted in Hindi: नमस्ते दुनिया — the post went viral."];
    return { name: "uncovered-script-guard", paper: p, expectForeignFonts: true };
  })(),
  (() => {
    // One sentence far too long for a card: cut at a word, never overflowing.
    const p = basePaper();
    p.page3.stories[0].paragraphs = [Array.from({ length: 12 }, (_, i) => `clause number ${i} keeps the one sentence going without a full stop`).join(", ") + "."];
    return { name: "one-giant-sentence", paper: p };
  })(),
];

const norm = (s: string) => stripEmoji(s).replace(/\s+/g, " ").trim();
/** Whole leading sentences — or the first sentence alone, cut at a word with "…". */
function isLeadingText(original: string[], fitted: string[]): boolean {
  const o = norm(original.join(" ")), f = norm(fitted.join(" "));
  if (!f) return true;
  if (f.endsWith("…")) return norm(sentenceSplit(o)[0] ?? "").startsWith(f.slice(0, -1).replace(/[,;:—–-]+$/, "").trim());
  return o.startsWith(f) && (f.length === o.length || /[.!?"”’)]$/.test(f));
}
function isPrefixList<T>(original: T[], fitted: T[], key: (x: T) => string): boolean {
  return fitted.length <= original.length && fitted.every((x, i) => key(x) === key(original[i]));
}
function isInOrderSubset<T>(original: T[], fitted: T[], key: (x: T) => string): boolean {
  let j = 0;
  for (const x of fitted) {
    while (j < original.length && key(original[j]) !== key(x)) j++;
    if (j === original.length) return false;
    j++;
  }
  return true;
}
// A page's cards in rank order (lib/arrange.ts railSplit): the first row, the
// rail cards, then the rest of the main column — where the fit step may move a
// rail card that didn't fit, as a flat card (fit.ts withFlatCard).
const ranked = (sp: Paper["page2"]): StoryBlock[] => [...sp.stories.slice(0, 3), ...(sp.rail ?? []), ...sp.stories.slice(3)];
const storiesOf = (p: Paper): [string, StoryBlock[]][] => [
  ["front.lead", [p.front.lead]],
  ["front.stories", p.front.stories ?? []],
  ["front.feed", p.front.feed],
  ["page2.lead", [p.page2.lead]],
  ["page2.stories+rail", ranked(p.page2)],
  ["page3.lead", [p.page3.lead]],
  ["page3.stories+rail", ranked(p.page3)],
  ["page4.deepDive", [p.page4.deepDive]],
  ["page4.stories", p.page4.stories ?? []],
];
const listsOf = (p: Paper): [string, { text: string }[]][] => [
  ["front.inBrief", p.front.inBrief],
  ["front.wire", p.front.wire.map((w) => ({ text: w.company }))],
  ["page2.quickHits", p.page2.quickHits],
  ["page3.quickHits", p.page3.quickHits],
  ["page4.moreThisWeek", p.page4.moreThisWeek],
];

// Unit checks on text handling (no rendering needed).
{
  const cases: [string, boolean][] = [
    ["https://example.com/a/very/long/path/extraordinarily", false],
    ["@an_extremely_long_handle_name", false],
    ["founder@example.com", false],
    ["infrastructure capitalisation", true],
  ];
  for (const [text, shouldHyphenate] of cases) {
    if (prose(text).includes("­") !== shouldHyphenate) {
      console.log(`FAIL text: "${text}" ${shouldHyphenate ? "should" : "must not"} get soft hyphens`);
      process.exitCode = 1;
    }
  }
  if (stripEmoji("Launch 🚀 day © ™") !== "Launch day © ™") {
    console.log("FAIL text: emoji stripping removed or kept the wrong characters");
    process.exitCode = 1;
  }
}

await mkdir(OUT, { recursive: true });
const engine = await LayoutEngine.open();
let failures = 0;
try {
  for (const sc of scenarios) {
    const errors: string[] = [];
    const t0 = Date.now();
    arrangeForPrint(sc.paper);
    const before = structuredClone(sc.paper);
    const fitted = await fitPaper(engine, sc.paper);
    const ms = Date.now() - t0;
    const after: Paper = { front: fitted.front.page, page2: fitted.page2.page, page3: fitted.page3.page, page4: fitted.page4.page };

    const original = new Map(storiesOf(before).flatMap(([, list]) => list.map((s) => [s.headline, s] as const)));
    for (const [where, list] of storiesOf(after)) {
      for (const s of list) {
        const o = original.get(s.headline);
        if (!o) errors.push(`${where}: "${s.headline.slice(0, 40)}" — headline changed or story invented`);
        else if (!isLeadingText(o.paragraphs, s.paragraphs)) errors.push(`${where}: "${s.headline.slice(0, 40)}" — kept text is not a leading run of the original`);
      }
      if (/stories|feed|rail/.test(where) && list.some((s) => !s.image?.src)) errors.push(`${where}: a story card without a picture`);
    }
    for (const [i, [where, list]] of storiesOf(after).entries()) {
      if (!isInOrderSubset(storiesOf(before)[i][1], list, (x) => x.headline)) errors.push(`${where}: story order changed`);
    }
    for (const [i, [where, list]] of listsOf(after).entries()) {
      if (!isPrefixList(listsOf(before)[i][1], list, (x) => x.text)) errors.push(`${where}: order changed or non-tail dropped`);
    }
    if (before.page2.quote && after.page2.quote && after.page2.quote.quote !== before.page2.quote.quote) errors.push("pull quote altered");
    for (const [k, n] of Object.entries(sc.expectCards ?? {})) {
      const got = k === "front" ? (after.front.stories ?? []).length : after[k as "page2" | "page3"].stories.length + (after[k as "page2" | "page3"].rail ?? []).length;
      if (got < n) errors.push(`${k}: ${got} story cards printed, expected at least ${n}`);
    }

    const pdfPath = path.join(OUT, `${sc.name}.pdf`);
    await engine.pdf(fitted.html, pdfPath);
    await engine.png(fitted.html, [1, 2, 3, 4].map((n) => path.join(OUT, `${sc.name}-p${n}.png`)));
    const bytes = await readFile(pdfPath);
    const pages = (await PDFDocument.load(bytes)).getPageCount();
    if (pages !== 4) errors.push(`PDF has ${pages} pages`);
    const foreign = await foreignFonts(bytes);
    if (sc.expectForeignFonts && !foreign.length) errors.push("font guard did NOT fire for an uncovered script");
    if (!sc.expectForeignFonts && foreign.length) errors.push(`non-bundled fonts embedded (${foreign.join(", ")})`);

    const unresolved = (["front", "page2", "page3", "page4"] as const).flatMap((k) => fitted[k].unresolved.map((u) => `${k}:${u.module}`)).sort();
    const expected = [...(sc.expectUnresolved ?? [])].sort();
    if (JSON.stringify(unresolved) !== JSON.stringify(expected)) errors.push(`unresolved ${JSON.stringify(unresolved)}, expected ${JSON.stringify(expected)}`);
    const words = (["front", "page2", "page3", "page4"] as const).reduce((n, k) => n + fitted[k].wordsRemoved, 0);
    const items = (["front", "page2", "page3", "page4"] as const).reduce((n, k) => n + fitted[k].itemsDropped, 0);
    const spare = (["front", "page2", "page3", "page4"] as const).flatMap((k) => fitted[k].final.filter((f) => f.spareMm > 40).map((f) => `${k}:${f.module} ${Math.round(f.spareMm)}mm`));
    const pictures = (fitted.html.match(/<figure class="figure/g) ?? []).length;
    console.log(
      `${errors.length ? "FAIL" : "ok  "} ${sc.name.padEnd(26)} ${String(ms).padStart(5)}ms  ${String(pictures).padStart(2)} pictures  -${words}w -${items} items` +
        `${unresolved.length ? `  unresolved: ${unresolved.join(",")}` : ""}${spare.length ? `  large gaps: ${spare.join(", ")}` : ""}`
    );
    for (const e of errors) console.log(`       - ${e}`);
    if (errors.length) failures++;
  }
} finally {
  await engine.close();
}
console.log(`\n${scenarios.length - failures}/${scenarios.length} scenarios passed. Renders in ${path.relative(process.cwd(), OUT)}/`);
if (failures) process.exitCode = 1;
if (process.exitCode) console.log("STRESS TEST FAILED");
