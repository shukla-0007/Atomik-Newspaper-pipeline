import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import type { FrontPage, StoryBlock } from "../render/v2/types.js";
import { LayoutEngine } from "../render/v2/render.js";
import { fitFrontPage } from "../render/v2/fit.js";
import { foreignFonts } from "../render/v2/pdfFonts.js";
import { prose, stripEmoji } from "../render/v2/text.js";

// Stress test for the layout + fit step: deliberately awkward content, and
// hard assertions about what the fit step is allowed to do. Free, no API
// calls. Exits non-zero on any failure.
//
//   npm run design:stress
//
// Per scenario it asserts:
//   1. the print PDF is exactly one page
//   2. headlines are untouched
//   3. every story's kept text is a leading run of whole sentences of the
//      original — nothing reworded, reordered or invented
//   4. every list keeps its original order, only the lowest-ranked tail dropped
//   5. anything still not fitting is reported (unresolved), never silently clipped,
//      and matches what the scenario expects
//   6. only bundled fonts are embedded (no machine-specific fallback fonts) — every scenario

const OUT = path.resolve("data/design-preview/stress");
const base = JSON.parse(await readFile("test-fixtures/layout/front-sample.json", "utf-8")) as FrontPage;
const clone = (): FrontPage => structuredClone(base);
const sentence = (i: number) => `Sentence number ${i} adds one more plain fact to the story for testing.`;

interface Scenario {
  name: string;
  page: FrontPage;
  expectUnresolved: string[]; // modules allowed/expected to remain unresolved
  expectVariant?: FrontPage["variant"];
  expectForeignFonts?: boolean; // the font guard must fire
}

const scenarios: Scenario[] = [
  { name: "baseline", page: clone(), expectUnresolved: [] },
  (() => {
    const p = clone();
    p.lead.headline = "Founders Who Raised Seed Rounds Without a Product Are Now Discovering That Series A Investors Want Revenue, Retention, Referenceable Customers and a Credible Plan Before Anything Else";
    // Headlines are never cut. Classic can't fit this one, so the fit must switch to the
    // banner variant (full-width headline) — asserted below via expectVariant.
    return { name: "very-long-headline", page: p, expectUnresolved: [], expectVariant: "banner" };
  })(),
  (() => {
    const p = clone();
    p.stats = []; p.feed = []; p.wire = []; p.inBrief = []; delete p.anchor; delete p.shortVersion; delete p.adSlot;
    p.lead.paragraphs = [p.lead.paragraphs[0]];
    return { name: "almost-empty", page: p, expectUnresolved: [] };
  })(),
  (() => {
    const p = clone();
    p.wire = Array.from({ length: 15 }, (_, i) => ({ company: `Company ${i + 1}`, amount: `$${(i + 1) * 10}M`, meta: "Series A · test", note: sentence(i) }));
    return { name: "fifteen-wire-items", page: p, expectUnresolved: [] };
  })(),
  (() => {
    const p = clone();
    delete p.lead.image; p.feed.forEach((f) => delete f.image); if (p.anchor) delete p.anchor.image;
    return { name: "no-images", page: p, expectUnresolved: [] };
  })(),
  (() => {
    const p = clone();
    p.lead.paragraphs = [Array.from({ length: 60 }, (_, i) => sentence(i)).join(" ")];
    return { name: "one-giant-paragraph", page: p, expectUnresolved: [] };
  })(),
  (() => {
    const p = clone();
    p.lead.paragraphs = ["A short lead with barely any text. It has two sentences."];
    return { name: "very-short-lead", page: p, expectUnresolved: [] };
  })(),
  (() => {
    const p = clone();
    p.feed[0].paragraphs = ["See https://example.com/a/very/long/path/that/has/no/natural/break/points/at/all/whatsoever?utm_source=x for the full thread from @an_extremely_long_handle_name."];
    p.wire[0].note = "Supercalifragilisticexpialidociousnessesque-infrastructure-as-a-service raised again.";
    return { name: "long-unbreakable-strings", page: p, expectUnresolved: [] };
  })(),
  (() => {
    const p = clone();
    p.feed[0].headline = "Founders are shipping 🚀 faster than ever";
    p.feed[0].paragraphs = ["Posts with emoji 🔥🎉 and “smart quotes” — plus accents like café, naïve, São Paulo, symbols © ® ™ € £ ₹ ✓ → ★ ☀ — must render."];
    return { name: "emoji-and-unicode", page: p, expectUnresolved: [] };
  })(),
  (() => {
    // A script no bundled font covers. The guard MUST catch this (the system
    // font borrowed for it won't exist on the CI runner).
    const p = clone();
    p.feed[0].paragraphs = ["A founder quoted in Hindi: नमस्ते दुनिया — the post went viral."];
    return { name: "uncovered-script-guard", page: p, expectUnresolved: [], expectForeignFonts: true };
  })(),
];

function isLeadingSentences(original: string[], fitted: string[]): boolean {
  const norm = (ps: string[]) => ps.join(" ").replace(/\s+/g, " ").trim();
  const o = norm(original), f = norm(fitted);
  return f.length === 0 ? true : o.startsWith(f) && (f.length === o.length || /[.!?"”’)]$/.test(f));
}

function isPrefixList<T>(original: T[], fitted: T[], key: (x: T) => string): boolean {
  return fitted.length <= original.length && fitted.every((x, i) => key(x) === key(original[i]));
}

// Unit checks on text handling (no rendering needed).
{
  const cases: [string, boolean][] = [
    ["https://example.com/a/very/long/path/extraordinarily", false],
    ["@an_extremely_long_handle_name", false],
    ["founder@example.com", false],
    ["infrastructure capitalisation", true],
  ];
  for (const [text, shouldHyphenate] of cases) {
    const hasSoftHyphen = prose(text).includes("\u00AD");
    if (hasSoftHyphen !== shouldHyphenate) {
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
    const { chosen } = await fitFrontPage(engine, sc.page);
    const ms = Date.now() - t0;
    const out = chosen.page;

    const pdfPath = path.join(OUT, `${sc.name}.pdf`);
    await engine.pdf(out, chosen.layout, pdfPath);
    await engine.png(out, chosen.layout, path.join(OUT, `${sc.name}.png`));
    const pages = (await PDFDocument.load(await readFile(pdfPath))).getPageCount();
    if (pages !== 1) errors.push(`PDF has ${pages} pages`);

    const stories: [string, StoryBlock | undefined, StoryBlock | undefined][] = [
      ["lead", sc.page.lead, out.lead],
      ["anchor", sc.page.anchor, out.anchor],
      ...sc.page.feed.map((f, i) => [`feed[${i}]`, f, out.feed[i]] as [string, StoryBlock, StoryBlock | undefined]),
    ];
    for (const [name, orig, fit] of stories) {
      if (!orig || !fit) continue;
      if (fit.headline !== orig.headline) errors.push(`${name}: headline changed`);
      if (!isLeadingSentences(orig.paragraphs, fit.paragraphs)) errors.push(`${name}: kept text is not a leading run of whole sentences`);
    }
    if (!isPrefixList(sc.page.feed, out.feed, (f) => f.headline)) errors.push("feed: order changed or non-tail item dropped");
    if (!isPrefixList(sc.page.wire, out.wire, (w) => w.company)) errors.push("wire: order changed or non-tail item dropped");
    if (!isPrefixList(sc.page.inBrief, out.inBrief, (b) => b.lead)) errors.push("in brief: order changed or non-tail item dropped");
    if (sc.page.shortVersion && out.shortVersion && !isPrefixList(sc.page.shortVersion.items, out.shortVersion.items, (x) => x)) errors.push("short version: order changed");

    const unresolved = chosen.unresolved.map((u) => u.module).sort();
    if (JSON.stringify(unresolved) !== JSON.stringify([...sc.expectUnresolved].sort())) {
      errors.push(`unresolved ${JSON.stringify(unresolved)}, expected ${JSON.stringify(sc.expectUnresolved)}`);
    }

    const foreign = await foreignFonts(await readFile(pdfPath));
    if (sc.expectForeignFonts) {
      if (!foreign.length) errors.push("font guard did not detect the uncovered script");
    } else if (foreign.length) {
      errors.push(`non-bundled fonts embedded (${foreign.join(", ")}): output would differ by machine`);
    }

    if (sc.expectVariant && chosen.variant !== sc.expectVariant) errors.push(`chose ${chosen.variant}, expected ${sc.expectVariant}`);

    const spare = chosen.final.filter((f) => f.spareMm > 25).map((f) => `${f.module} ${f.spareMm}mm`);
    console.log(
      `${errors.length ? "FAIL" : "ok  "} ${sc.name.padEnd(26)} ${chosen.variant.padEnd(7)} ${String(ms).padStart(4)}ms  ` +
        `-${chosen.wordsRemoved}w -${chosen.itemsDropped} items${unresolved.length ? `  unresolved: ${unresolved.join(",")}` : ""}${spare.length ? `  large gaps: ${spare.join(", ")}` : ""}`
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
