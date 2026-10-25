import type { BackPage, FrontPage, Paper, SectionPage, StoryBlock } from "./types.js";
import { backPageHtml, sectionPageHtml, type InsideLayout } from "./inside.js";
import { frontPageHtml, type LayoutOptions } from "./front.js";
import { isOverflowing, type LayoutEngine, type ModuleFit, type TrimResult } from "./render.js";
import { isNumbered, numberPaper } from "./links.js";
import { sentenceSplit } from "./cards.js";
import { stripEmoji } from "./text.js";

// The fit step for the picture-card layout (user decision, 2026-10-01). It
// makes a paper's content fit the fixed page grid without an LLM and without
// inventing anything. It only ever REMOVES content, at clean boundaries, in
// one pass in the browser (render.ts TRIM_SCRIPT), then applies the same cuts
// to the paper's data:
//
//   card rows, rail cards -> a column that overflows drops its optional blocks,
//                            last first (second rows of cards, rail cards after the first)
//   story text            -> whole sentences from the end, until it fits its box;
//                            if one sentence alone is too long, it's cut at a word, "…"
//                            (an AI paper then has that sentence rewritten shorter and
//                            is fitted again: lib/pipeline.ts, editorial/v2/shorten.ts)
//   lists                 -> one-line headlines from the bottom; a list continued in
//                            the main column takes the room left there
//   headlines, pictures, pull quotes -> never touched; pictures keep their size
//
// What's left of a story is a leading run of its fact-checked sentences. A
// column that still overflows after this is reported (unresolved), never
// silently clipped. Modules the card layout doesn't print (the stat strip, the
// short version, the ad slot, worth watching) are cleared, so the saved paper,
// the checks and the links page describe exactly what's on the page.

export interface FitAction {
  module: string;
  action: "drop-item" | "trim-sentence" | "cut-sentence";
  detail: string;
  // A story whose only sentence left was cut at a word: its headline, and how
  // many words of that sentence fitted (the AI paper rewrites it that short).
  headline?: string;
  keptWords?: number;
}

export interface PageFitOutcome<T> {
  page: T;
  layout: InsideLayout;
  actions: FitAction[];
  wordsRemoved: number;
  itemsDropped: number;
  unresolved: ModuleFit[];
  final: ModuleFit[];
}

export interface FitOutcome extends PageFitOutcome<FrontPage> {
  variant: FrontPage["variant"];
  layout: LayoutOptions;
}

const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

type Container = Record<string, unknown>;

/** The story a trim key names, e.g. "page2.stories.3" or "front.lead" (prefix removed). */
function storyAt(page: Container, path: string[]): StoryBlock | undefined {
  const v = page[path[0]];
  if (path.length === 1) return v as StoryBlock | undefined;
  return Array.isArray(v) ? (v[Number(path[1])] as StoryBlock | undefined) : undefined;
}

/** Keeps the first `n` sentences of a story (and cuts the last to `cutWords` words). Returns the words removed. */
export function keepSentences(story: StoryBlock, n: number, cutWords?: number): number {
  const before = words(story.paragraphs.join(" "));
  const out: string[] = [];
  let left = n;
  for (const p of story.paragraphs) {
    if (left <= 0) break;
    const ss = sentenceSplit(p).slice(0, left);
    left -= ss.length;
    if (ss.length) out.push(ss.join(" "));
  }
  if (cutWords !== undefined && out.length) {
    const last = sentenceSplit(out[out.length - 1]);
    // Counted as printed (emoji removed), like the trimming pass counted it.
    const w = stripEmoji(last.pop()!).split(/\s+/).slice(0, cutWords).join(" ").replace(/\s*[,;:—–-]+$/, "");
    out[out.length - 1] = [...last, `${w}…`].join(" ");
  }
  story.paragraphs = out;
  return before - words(out.join(" "));
}

interface Applied {
  actions: FitAction[];
  wordsRemoved: number;
  itemsDropped: number;
}

/** Applies a trimming pass to one page's content (keys start with `prefix.`). */
function applyTrim(page: Container, prefix: string, r: TrimResult, layout: { splits?: Record<string, number> }): Applied {
  const a: Applied = { actions: [], wordsRemoved: 0, itemsDropped: 0 };
  const mine = (key: string) => key.startsWith(`${prefix}.`);
  for (const [key, t] of Object.entries(r.texts)) {
    if (!mine(key) || (t.sentences >= t.total && t.words === undefined)) continue;
    const story = storyAt(page, key.slice(prefix.length + 1).split("."));
    if (!story) continue;
    const removed = keepSentences(story, t.sentences, t.words);
    a.wordsRemoved += removed;
    const detail = `${story.headline}: ${t.total - t.sentences} sentence(s), ${removed} words`;
    a.actions.push(t.words === undefined ? { module: key, action: "trim-sentence", detail } : { module: key, action: "cut-sentence", detail, headline: story.headline, keptWords: t.words });
  }
  // Dropped cards, highest index first so the others keep their places.
  const dropped = r.dropped.filter(mine).map((k) => k.slice(prefix.length + 1).split(".")).sort((x, y) => Number(y[1]) - Number(x[1]));
  for (const [field, index] of dropped) {
    const list = page[field] as StoryBlock[] | undefined;
    const [gone] = list?.splice(Number(index), 1) ?? [];
    if (!gone) continue;
    a.itemsDropped++;
    a.wordsRemoved += words([gone.headline, ...gone.paragraphs].join(" "));
    a.actions.push({ module: `${prefix}.${field}`, action: "drop-item", detail: gone.headline });
  }
  for (const [key, l] of Object.entries(r.lists)) {
    if (!mine(key)) continue;
    const field = key.slice(prefix.length + 1);
    const list = page[field] as unknown[] | undefined;
    if (!list) continue;
    if (l.split !== undefined) (layout.splits ??= {})[key] = l.split;
    if (list.length > l.kept) {
      const gone = list.splice(l.kept);
      a.itemsDropped += gone.length;
      a.actions.push({ module: key, action: "drop-item", detail: `${gone.length} item(s)` });
    }
  }
  return a;
}

async function fitPage<T extends Container>(engine: LayoutEngine, source: T, prefix: string, render: (page: T, layout: InsideLayout) => Promise<string>, initial: InsideLayout = {}): Promise<PageFitOutcome<T>> {
  const page = structuredClone(source);
  const layout: InsideLayout = { ...initial };
  const total: Applied = { actions: [], wordsRemoved: 0, itemsDropped: 0 };
  // One pass normally settles a page; a second runs only if the re-rendered page still overflows.
  let final: ModuleFit[] = [];
  for (let pass = 0; pass < 2; pass++) {
    const r = await engine.trim(await render(page, layout));
    const a = applyTrim(page, prefix, r, layout);
    total.actions.push(...a.actions);
    total.wordsRemoved += a.wordsRemoved;
    total.itemsDropped += a.itemsDropped;
    final = await engine.measure(await render(page, layout));
    if (!final.some(isOverflowing)) break;
  }
  return { page, layout, ...total, unresolved: final.filter(isOverflowing), final };
}

// A card that didn't fit — a second row in the main column, or a rail card —
// while the foot of the main column is empty (R002, 2026-10-25: 55 mm on
// page 2, 43 mm on page 3). With at least this much room, the page is fitted
// again with the best-ranked dropped story as one flat card under the first
// row (a one-card row lays its picture beside the text), and kept if it fits.
const FLAT_CARD_MIN_MM = 30;

async function withFlatCard(
  engine: LayoutEngine,
  o: PageFitOutcome<Container>,
  source: Container & { stories?: StoryBlock[]; rail?: StoryBlock[] },
  prefix: string,
  render: (page: Container, layout: InsideLayout) => Promise<string>,
  initial: InsideLayout = {}
): Promise<PageFitOutcome<Container>> {
  const stories = source.stories ?? [];
  const rail = source.rail ?? [];
  const spare = o.final.find((m) => m.module === "main")?.spareMm ?? 0;
  const gone = (x: PageFitOutcome<Container>, field: string) => new Set(x.actions.filter((a) => a.action === "drop-item" && a.module === `${prefix}.${field}`).map((a) => a.detail));
  const railGone = gone(o, "rail");
  const rowGone = gone(o, "stories");
  // Rail cards rank above the second row (lib/arrange.ts railSplit).
  const pick = rail.find((s) => railGone.has(s.headline)) ?? stories.slice(3).find((s) => rowGone.has(s.headline));
  if (!pick || spare < FLAT_CARD_MIN_MM) return o;
  const variant = { ...source, stories: [...stories.slice(0, 3), pick], ...(source.rail ? { rail: rail.filter((s) => s !== pick) } : {}) };
  const flat = await fitPage(engine, variant, prefix, render, initial);
  if (gone(flat, "stories").has(pick.headline) || flat.unresolved.length) return o;
  // The second row's stories aren't in the variant: recorded as dropped, as they were.
  for (const s of stories.slice(3).filter((s) => s !== pick)) {
    flat.actions.push({ module: `${prefix}.stories`, action: "drop-item", detail: s.headline });
    flat.itemsDropped++;
    flat.wordsRemoved += words([s.headline, ...s.paragraphs].join(" "));
  }
  return flat;
}

export async function fitFrontPage(engine: LayoutEngine, source: FrontPage): Promise<{ chosen: FitOutcome; considered: FitOutcome[] }> {
  // Not printed in the card layout: cleared so nothing unprinted is counted as printed.
  const page: FrontPage = { ...source, stats: [], shortVersion: undefined, adSlot: undefined, anchor: undefined };
  const render = (p: Container, l: InsideLayout) => frontPageHtml(p as unknown as FrontPage, l);
  const initial = { railList: source.wire.length ? ("wire" as const) : ("inBrief" as const) };
  const first = await fitPage(engine, page as unknown as Container, "front", render, initial);
  const o = await withFlatCard(engine, first, page as unknown as Container, "front", render, initial);
  const chosen: FitOutcome = { ...o, page: o.page as unknown as FrontPage, variant: source.variant };
  return { chosen, considered: [chosen] };
}

export async function fitSectionPage(engine: LayoutEngine, front: FrontPage, source: SectionPage, pageNo: number): Promise<PageFitOutcome<SectionPage>> {
  const render = (p: Container, l: InsideLayout) => sectionPageHtml(front, p as unknown as SectionPage, pageNo, l);
  const first = await fitPage(engine, source as unknown as Container, `page${pageNo}`, render);
  const o = await withFlatCard(engine, first, source as unknown as Container, `page${pageNo}`, render);
  return o as unknown as PageFitOutcome<SectionPage>;
}

export async function fitBackPage(engine: LayoutEngine, front: FrontPage, source: BackPage): Promise<PageFitOutcome<BackPage>> {
  const o = await fitPage(engine, { ...source, worthWatching: [] } as unknown as Container, "page4", (p, l) => backPageHtml(front, p as unknown as BackPage, l));
  return o as unknown as PageFitOutcome<BackPage>;
}

export interface FittedPaper {
  front: FitOutcome;
  page2: PageFitOutcome<SectionPage>;
  page3: PageFitOutcome<SectionPage>;
  page4: PageFitOutcome<BackPage>;
  html: string; // all four pages, ready for the PDF
}

// Fits every page (pages are independent) and returns the print-ready HTML.
// `countSources`, if given, recomputes the masthead's "Curated from N sources"
// from what survived the fit — it must describe what's actually printed.
export async function fitPaper(engine: LayoutEngine, paper: Paper, countSources?: (fitted: Paper) => number): Promise<FittedPaper> {
  const front = (await fitFrontPage(engine, paper.front)).chosen;
  const page2 = await fitSectionPage(engine, front.page, paper.page2, 2);
  const page3 = await fitSectionPage(engine, front.page, paper.page3, 3);
  const page4 = await fitBackPage(engine, front.page, paper.page4);
  // Links-page numbers again, over what survived the fit: no gaps, and numbers only shrink.
  if (isNumbered(paper)) numberPaper({ front: front.page, page2: page2.page, page3: page3.page, page4: page4.page });
  if (countSources) front.page.masthead.sourceCount = countSources({ front: front.page, page2: page2.page, page3: page3.page, page4: page4.page });
  const html = [
    await frontPageHtml(front.page, front.layout),
    await sectionPageHtml(front.page, page2.page, 2, page2.layout),
    await sectionPageHtml(front.page, page3.page, 3, page3.layout),
    await backPageHtml(front.page, page4.page, page4.layout),
  ].join("\n");
  return { front, page2, page3, page4, html };
}
