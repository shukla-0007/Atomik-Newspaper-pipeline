import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BackPage, FrontPage, Paper, SectionPage, StoryBlock } from "../render/v2/types.js";
import { LayoutEngine } from "../render/v2/render.js";
import { fitBackPage, fitSectionPage, fitVariant } from "../render/v2/fit.js";
import { frontPageHtml } from "../render/v2/front.js";
import { sectionPageHtml } from "../render/v2/inside.js";

// Measures how much each module actually holds, so the editorial stage (2d)
// can write to real capacities instead of guessed word counts. Method: give
// every module far more content than it can hold, run the real fit step,
// and count what survives. Uses plain 13-word sentences, so results are
// average-prose estimates (long words and many short paragraphs hold less).
// Free: no API calls.
//
//   npm run design:capacity                 (leads with images, as designed)
//   npm run design:capacity -- --no-images  (until X images exist, 2e)

const SENTENCE = "The team shipped a small change that made the product noticeably faster for customers.";
const para = (n: number) => Array.from({ length: n }, () => SENTENCE).join(" ");
const words = (ps: string[]) => ps.join(" ").split(/\s+/).filter(Boolean).length;

const noImages = process.argv.includes("--no-images");
const front = JSON.parse(await readFile("test-fixtures/layout/front-sample.json", "utf-8")) as FrontPage;
const inside = JSON.parse(await readFile("test-fixtures/layout/inside-sample.json", "utf-8")) as Omit<Paper, "front">;
if (noImages) {
  delete front.lead.image;
  delete inside.page2.lead.image;
  delete inside.page3.lead.image;
  delete inside.page4.deepDive.image;
}
const img = (mm?: number) => (noImages ? "no image" : `with ${mm}mm image`);

function story(n: number, sentences: number, withImage = false): StoryBlock {
  return {
    kicker: "Section",
    headline: `Story number ${n} has a headline of ordinary length`,
    paragraphs: [para(sentences)],
    source: { label: "Source · test" },
    ...(withImage ? { image: { alt: "Image", placeholderLabel: "Image" } } : {}),
  };
}

const rows: { page: string; module: string; holds: string }[] = [];
const engine = await LayoutEngine.open();
try {
  // Front page, both variants: prose modules get 12 paragraphs x 5 sentences; lists get 30 items.
  for (const variant of ["classic", "banner"] as const) {
    const p: FrontPage = structuredClone(front);
    p.lead.paragraphs = Array.from({ length: 12 }, () => para(5));
    if (p.anchor) p.anchor.paragraphs = Array.from({ length: 8 }, () => para(4));
    p.feed = Array.from({ length: 30 }, (_, i) => story(i + 1, 3));
    p.wire = Array.from({ length: 30 }, (_, i) => ({ company: `Company ${i + 1}`, amount: "$50M", meta: "Series A · test", note: "A one-sentence note of about twelve words on what the company does." }));
    p.inBrief = Array.from({ length: 30 }, (_, i) => ({ lead: `Company ${i + 1}`, text: "raised a round to expand its product, with two investors participating." }));
    if (p.shortVersion) p.shortVersion.items = Array.from({ length: 30 }, (_, i) => `Short step number ${i + 1}.`);
    const o = await fitVariant(engine, p, variant);
    await engine.png(await frontPageHtml(o.page, o.layout), [path.resolve(`data/design-preview/capacity-front-${variant}.png`)]);
    const pg = `1 (${variant})`;
    rows.push({ page: pg, module: "lead", holds: `~${words(o.page.lead.paragraphs)} words (${img(o.layout.leadImageMm)})` });
    if (o.page.anchor) rows.push({ page: pg, module: "anchor", holds: `~${words(o.page.anchor.paragraphs)} words` });
    rows.push({ page: pg, module: "feed", holds: `${o.page.feed.length} stories of ~39 words (+ headline, source)` });
    rows.push({ page: pg, module: "wire", holds: `${o.page.wire.length} items` });
    if (variant === "classic") {
      rows.push({ page: pg, module: "in brief", holds: `${o.page.inBrief.length} items of ~15 words` });
      rows.push({ page: pg, module: "short version", holds: `${o.page.shortVersion?.items.length ?? 0} steps` });
    } else {
      rows.push({ page: pg, module: "in brief (under feed)", holds: `${o.page.inBrief.length} items` });
    }
  }

  // Section page (same layout for pages 2 and 3), with and without a pull quote.
  for (const withQuote of [true, false]) {
    const sp: SectionPage = structuredClone(inside.page2);
    if (!withQuote) delete sp.quote;
    sp.lead.paragraphs = Array.from({ length: 12 }, () => para(5));
    sp.stories = Array.from({ length: 40 }, (_, i) => story(i + 1, 3));
    sp.quickHits = Array.from({ length: 30 }, (_, i) => ({ lead: "", text: `Quick hit number ${i + 1} is a single line of about twelve words`, source: "X post" }));
    const o = await fitSectionPage(engine, front, sp, 2);
    await engine.png(await sectionPageHtml(front, o.page, 2, o.layout), [path.resolve(`data/design-preview/capacity-section-${withQuote ? "quote" : "noquote"}.png`)]);
    const pg = `2-3 (${withQuote ? "with quote" : "no quote"})`;
    rows.push({ page: pg, module: "section lead", holds: `~${words(o.page.lead.paragraphs)} words (${img(o.layout.leadImageMm)})` });
    rows.push({ page: pg, module: "stories", holds: `${o.page.stories.length} stories of ~39 words` });
    rows.push({ page: pg, module: "quick hits", holds: `${o.page.quickHits.length} items` });
  }

  // Section page whose lead is short (a promoted story, or a short X post): stories fill the rest.
  {
    const sp: SectionPage = structuredClone(inside.page2);
    sp.lead.paragraphs = [para(3)];
    delete sp.lead.image;
    sp.stories = Array.from({ length: 40 }, (_, i) => story(i + 1, 3));
    const o = await fitSectionPage(engine, front, sp, 2);
    rows.push({ page: "2-3 (short lead)", module: "stories", holds: `${o.page.stories.length} stories of ~39 words under a ~39-word lead` });
  }

  // Back page.
  const bp: BackPage = structuredClone(inside.page4);
  bp.deepDive.paragraphs = Array.from({ length: 20 }, () => para(5));
  bp.stories = Array.from({ length: 12 }, (_, i) => story(i + 1, 3));
  bp.moreThisWeek = Array.from({ length: 30 }, (_, i) => ({ lead: "", text: `More-this-week item ${i + 1} is one line of about twelve words`, source: "Newsletter" }));
  const o4 = await fitBackPage(engine, front, bp);
  rows.push({ page: "4", module: "deep dive", holds: `~${words(o4.page.deepDive.paragraphs)} words (${img(o4.layout.leadImageMm)})` });
  rows.push({ page: "4", module: "stories", holds: `${o4.page.stories?.length ?? 0} stories of ~39 words (under a full deep dive)` });
  rows.push({ page: "4", module: "more this week", holds: `${o4.page.moreThisWeek.length} items (with fun fact)` });
} finally {
  await engine.close();
}

for (const r of rows) console.log(`page ${r.page.padEnd(20)} ${r.module.padEnd(22)} ${r.holds}`);
const out = path.resolve("data/design-preview");
await mkdir(out, { recursive: true });
await writeFile(path.join(out, noImages ? "capacity-no-images.json" : "capacity.json"), JSON.stringify(rows, null, 2));
