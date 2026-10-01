import type { BackPage, FrontPage, Paper, SectionPage, StoryBlock } from "./types.js";
import { backPageHtml, sectionPageHtml, type InsideLayout } from "./inside.js";
import { frontPageHtml, type LayoutOptions } from "./front.js";
import { isOverflowing, type LayoutEngine, type ModuleFit } from "./render.js";
import { isNumbered, numberPaper } from "./links.js";

// The fit step: makes a paper's content fit the fixed page grid without an
// LLM and without inventing anything. It only ever REMOVES content, in
// ranked order, at clean boundaries:
//
//   feed rail (stories)  -> trim the lowest-ranked story's trailing sentences, then drop
//                           its image, then drop the story
//   wire, in brief, short version -> drop the lowest-ranked item
//   lead, anchor -> shrink the image a little (to a floor), then trim trailing
//                   sentences; the anchor may drop its image, then itself
//   headlines, deks, pull quotes, ads -> never touched; if they don't fit, it's reported
//
// Prose is only cut at sentence boundaries (Intl.Segmenter), from the end —
// what's left is a subset of the fact-checked text, never a rewrite. If the
// lead then ends short, the hero image grows back to fill the gap.
//
// Type size is deliberately NOT a knob: body text already sits at the brief's
// 9.5pt minimum, and one size across the paper keeps it consistent.
//
// Both variants are fitted; the one that loses least wins (classic preferred
// on near-ties, since it's the house front page).

export interface FitAction {
  module: string;
  action: "drop-item" | "trim-sentence" | "shrink-image" | "grow-image";
  detail: string;
}

export interface FitOutcome {
  variant: FrontPage["variant"];
  page: FrontPage; // the fitted content — what actually gets printed
  layout: LayoutOptions;
  actions: FitAction[];
  wordsRemoved: number;
  itemsDropped: number;
  unresolved: ModuleFit[]; // still overflowing after every allowed action
  final: ModuleFit[];
}

// max: a short lead's photo grows to fill the space (step 2e: 56 -> 80mm, a
// front-page photo rather than white space under two short columns).
const LEAD_IMAGE = { default: 44, min: 36, max: 80, step: 2 };
// With no VC wire the lead spans three columns (about 180mm wide): its photo
// may grow to about 3:2 at that width, or a short lead leaves most of the
// space empty (fallback edition, 2026-10-01).
const LEAD_IMAGE_MAX_NO_WIRE = 120;
const ANCHOR_IMAGE = { classic: 32, banner: 26, min: 22, step: 2 };
const MIN_ITEMS: Record<string, number> = { feed: 1, wire: 1, "in-brief": 1, "short-version": 3 };
const MIN_LEAD_SENTENCES = 3;
const LEAD_UNDERFILL_MM = 12; // grow the hero image back when the lead ends this short
const PREFER_CLASSIC_WITHIN_WORDS = 40;
const MAX_ITERATIONS = 500;

const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });

function sentences(text: string): string[] {
  return [...segmenter.segment(text)].map((s) => s.segment);
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function sentenceCount(paragraphs: string[]): number {
  return paragraphs.reduce((n, p) => n + sentences(p).length, 0);
}

// Removes the last sentence of the last paragraph. Returns the removed
// sentence, or null if that would go below minSentences.
function trimLastSentence(story: StoryBlock, minSentences: number): string | null {
  if (sentenceCount(story.paragraphs) <= minSentences) return null;
  const last = story.paragraphs.length - 1;
  const parts = sentences(story.paragraphs[last]);
  const removed = parts.pop()!;
  const rest = parts.join("").trimEnd();
  if (rest) story.paragraphs[last] = rest;
  else story.paragraphs.pop();
  return removed.trim();
}

interface State {
  page: FrontPage;
  layout: LayoutOptions;
  actions: FitAction[];
  wordsRemoved: number;
  itemsDropped: number;
}

// Applies the next allowed action for one overflowing module. Returns false
// when nothing more may be removed from it.
function shrinkModule(module: string, s: State): boolean {
  const p = s.page;
  const act = (action: FitAction["action"], detail: string, words = 0, items = 0) => {
    s.actions.push({ module, action, detail });
    s.wordsRemoved += words;
    s.itemsDropped += items;
    return true;
  };
  const dropLast = <T>(list: T[], min: number, describe: (x: T) => string, words: (x: T) => number) => {
    if (list.length <= min) return false;
    const x = list.pop()!;
    return act("drop-item", describe(x), words(x), 1);
  };
  const storyWords = (st: StoryBlock) => wordCount([st.headline, ...st.paragraphs].join(" "));

  switch (module) {
    case "feed": {
      // Banner variant stacks "in brief" under the feed (when an ad holds the
      // corner): those go first.
      if (p.variant === "banner" && p.adSlot && p.inBrief.length > 0) {
        return dropLast(p.inBrief, 0, (b) => `in brief: ${b.lead}`, (b) => wordCount(`${b.lead} ${b.text}`));
      }
      // Lowest-ranked story first: trim its prose, then drop the story; a
      // picture goes only when the floor is reached (user decision,
      // 2026-10-01: at least 15 of 20 printed stories carry a picture).
      const last = p.feed[p.feed.length - 1];
      if (!last) return false;
      const cut = trimLastSentence(last, 1);
      if (cut !== null) return act("trim-sentence", `${last.headline}: ${cut}`, wordCount(cut));
      if (p.feed.length > MIN_ITEMS.feed) return dropLast(p.feed, MIN_ITEMS.feed, (st) => st.headline, storyWords);
      if (last.image) {
        delete last.image;
        return act("drop-item", `${last.headline}: image`);
      }
      return false;
    }
    case "wire":
      return dropLast(p.wire, MIN_ITEMS.wire, (w) => w.company, (w) => wordCount(`${w.company} ${w.note}`));
    case "in-brief":
      return dropLast(p.inBrief, MIN_ITEMS["in-brief"], (b) => b.lead, (b) => wordCount(`${b.lead} ${b.text}`));
    case "short-version":
      return p.shortVersion ? dropLast(p.shortVersion.items, MIN_ITEMS["short-version"], (x) => x, wordCount) : false;
    case "lead": {
      const img = s.layout.leadImageMm ?? LEAD_IMAGE.default;
      if (p.lead.image && img > LEAD_IMAGE.min) {
        s.layout.leadImageMm = img - LEAD_IMAGE.step;
        return act("shrink-image", `lead image ${img}mm -> ${img - LEAD_IMAGE.step}mm`);
      }
      const cut = trimLastSentence(p.lead, MIN_LEAD_SENTENCES);
      return cut !== null && act("trim-sentence", cut, wordCount(cut));
    }
    case "anchor": {
      if (!p.anchor) return false;
      const aimg = s.layout.anchorImageMm ?? ANCHOR_IMAGE[p.variant];
      if (p.anchor.image && aimg > ANCHOR_IMAGE.min) {
        s.layout.anchorImageMm = aimg - ANCHOR_IMAGE.step;
        return act("shrink-image", `anchor image ${aimg}mm -> ${aimg - ANCHOR_IMAGE.step}mm`);
      }
      const cut = trimLastSentence(p.anchor, 1);
      if (cut !== null) return act("trim-sentence", cut, wordCount(cut));
      if (p.anchor.image) {
        delete p.anchor.image; // images are optional, the story isn't
        return act("drop-item", "anchor image");
      }
      // Last resort: a one-sentence anchor that still doesn't fit (a 55-word
      // aggregator sentence under a long headline, fallback edition,
      // 2026-09-27) is dropped whole — an empty cell beats text past the page.
      const gone = p.anchor;
      delete p.anchor;
      return act("drop-item", `anchor: ${gone.headline}`, wordCount([gone.headline, ...gone.paragraphs].join(" ")), 1);
    }
    default:
      return false; // stats, banner, ad-slot: never altered
  }
}

// The shared fit loop: measure, apply one allowed removal to every
// overflowing module (modules sit in fixed grid cells, so they're
// independent), re-measure, until everything fits or nothing more may go.
async function runFitLoop(measure: () => Promise<ModuleFit[]>, shrink: (module: string) => boolean | Promise<boolean>): Promise<ModuleFit[]> {
  const stuck = new Set<string>();
  let fits = await measure();
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const over = fits.filter((f) => isOverflowing(f) && !stuck.has(f.module));
    if (over.length === 0) break;
    for (const f of over) if (!(await shrink(f.module))) stuck.add(f.module);
    fits = await measure();
  }
  return fits;
}

export async function fitVariant(engine: LayoutEngine, source: FrontPage, variant: FrontPage["variant"]): Promise<FitOutcome> {
  const s: State = {
    page: { ...structuredClone(source), variant },
    layout: { leadImageMm: LEAD_IMAGE.default, anchorImageMm: ANCHOR_IMAGE[variant] },
    actions: [],
    wordsRemoved: 0,
    itemsDropped: 0,
  };

  const measure = async () => engine.measure(await frontPageHtml(s.page, s.layout));
  let fits = await runFitLoop(measure, (module) => shrinkModule(module, s));

  // Underfill: the lead ended short — grow the hero image back, one step at a time.
  const leadFit = () => fits.find((f) => f.module === "lead");
  const maxImage = s.page.wire.length ? LEAD_IMAGE.max : LEAD_IMAGE_MAX_NO_WIRE;
  while (s.page.lead.image && (s.layout.leadImageMm ?? LEAD_IMAGE.default) < maxImage && (leadFit()?.spareMm ?? 0) > LEAD_UNDERFILL_MM) {
    const before = s.layout.leadImageMm ?? LEAD_IMAGE.default;
    s.layout.leadImageMm = before + LEAD_IMAGE.step;
    const next = await measure();
    if (isOverflowing(next.find((f) => f.module === "lead")!)) {
      s.layout.leadImageMm = before; // one step too far — back off
      fits = await measure();
      break;
    }
    s.actions.push({ module: "lead", action: "grow-image", detail: `lead image ${before}mm -> ${before + LEAD_IMAGE.step}mm (fill gap)` });
    fits = next;
  }

  return {
    variant,
    page: s.page,
    layout: s.layout,
    actions: s.actions,
    wordsRemoved: s.wordsRemoved,
    itemsDropped: s.itemsDropped,
    unresolved: fits.filter(isOverflowing),
    final: fits,
  };
}

export async function fitFrontPage(engine: LayoutEngine, page: FrontPage): Promise<{ chosen: FitOutcome; considered: FitOutcome[] }> {
  // The classic front page is built around its stat strip; with fewer than
  // two sourced stats it would look empty, so only the banner is tried.
  const variants: FrontPage["variant"][] = page.stats.length >= 2 ? ["classic", "banner"] : ["banner"];
  const considered: FitOutcome[] = [];
  for (const v of variants) considered.push(await fitVariant(engine, page, v));

  const chosen = considered.reduce((best, o) => {
    if (o.unresolved.length !== best.unresolved.length) return o.unresolved.length < best.unresolved.length ? o : best;
    const margin = o.variant === "classic" ? PREFER_CLASSIC_WITHIN_WORDS : best.variant === "classic" ? -PREFER_CLASSIC_WITHIN_WORDS : 0;
    return o.wordsRemoved - margin < best.wordsRemoved ? o : best;
  });
  return { chosen, considered };
}

// ---------- pages 2-4 ----------
// Same rules as the front page: remove only, lowest-ranked first, prose cut at
// sentence ends, headlines / quotes / fun facts / feedback never touched.
//   section lead  -> shrink image, then trim sentences (floor 3)
//   story columns -> trim the last story's sentences -> drop its image -> drop it (floor 1)
//   rail          -> drop quick hits from the bottom, then the pull quote (whole, never shortened)
//   deep dive     -> shrink image, then trim sentences (floor 5); grows its image back if short
//   back stories  -> like story columns, but may drop to none (they only fill a short deep dive's space)
//   back rail     -> drop "more this week", then "worth watching", from the bottom

export interface PageFitOutcome<T> {
  page: T;
  layout: InsideLayout;
  actions: FitAction[];
  wordsRemoved: number;
  itemsDropped: number;
  unresolved: ModuleFit[];
  final: ModuleFit[];
}

const INSIDE_IMAGE = { section: 38, deep: 44, min: 28, max: 60, step: 2 };

interface PageState {
  layout: InsideLayout;
  actions: FitAction[];
  wordsRemoved: number;
  itemsDropped: number;
}

function actor(module: string, s: PageState) {
  return (action: FitAction["action"], detail: string, words = 0, items = 0) => {
    s.actions.push({ module, action, detail });
    s.wordsRemoved += words;
    s.itemsDropped += items;
    return true;
  };
}

export async function shrinkStoryList(stories: StoryBlock[], min: number, act: ReturnType<typeof actor>, overflowsWithout: (i: number) => Promise<boolean>): Promise<boolean> {
  const last = stories[stories.length - 1];
  if (!last) return false;
  const cut = trimLastSentence(last, 1);
  if (cut !== null) return act("trim-sentence", `${last.headline}: ${cut}`, wordCount(cut));
  // Stories go before pictures (user decision, 2026-10-01: at least 15 of 20
  // printed stories carry a picture); a picture goes only at the floor.
  if (stories.length <= min) {
    if (!last.image) return false;
    delete last.image;
    return act("drop-item", `${last.headline}: image`);
  }
  // Among the lower-ranked half, a story WITHOUT a picture whose removal lets
  // the rest fit goes first — the paper keeps its pictures, and its top stories.
  for (let i = stories.length - 1; i >= Math.floor(stories.length / 2); i--) {
    if (!stories[i].image && !(await overflowsWithout(i))) {
      const [gone] = stories.splice(i, 1);
      return act("drop-item", gone.headline, wordCount([gone.headline, ...gone.paragraphs].join(" ")), 1);
    }
  }
  // A page over by several stories (user decision, 2026-10-01 — the
  // twenty-second run dropped five pictured page-2 stories and kept
  // unpictured ones): the latest lower-ranked story without a picture goes
  // even if it alone isn't enough; pictured stories go last.
  for (let i = stories.length - 1; i >= Math.floor(stories.length / 2); i--) {
    if (!stories[i].image) {
      const [gone] = stories.splice(i, 1);
      return act("drop-item", gone.headline, wordCount([gone.headline, ...gone.paragraphs].join(" ")), 1);
    }
  }
  // A story never splits across columns, so the last one isn't always the one
  // to drop: a short story can fit a gap that a longer one can't. Drop the
  // latest story whose removal lets the rest fit; failing that, the last.
  // (Twelfth paid run: dropping from the end removed a 19-word story that fit
  // and then a 33-word one, leaving one story where two fit.)
  let at = stories.length - 1;
  for (let i = stories.length - 1; i >= 0; i--) {
    if (!(await overflowsWithout(i))) {
      at = i;
      break;
    }
  }
  const [gone] = stories.splice(at, 1);
  return act("drop-item", gone.headline, wordCount([gone.headline, ...gone.paragraphs].join(" ")), 1);
}

/** Whether the stories module still overflows with story i taken out (restored after). */
function storiesOverflowWithout(stories: () => StoryBlock[], measure: () => Promise<ModuleFit[]>) {
  return async (i: number) => {
    const list = stories();
    const [gone] = list.splice(i, 1);
    try {
      const f = (await measure()).find((m) => m.module === "stories");
      return f ? isOverflowing(f) : false;
    } finally {
      list.splice(i, 0, gone);
    }
  };
}

function shrinkImageOrTrim(story: StoryBlock, s: PageState, act: ReturnType<typeof actor>, defaultMm: number, minSentences: number): boolean {
  const img = s.layout.leadImageMm ?? defaultMm;
  if (story.image && img > INSIDE_IMAGE.min) {
    s.layout.leadImageMm = img - INSIDE_IMAGE.step;
    return act("shrink-image", `image ${img}mm -> ${img - INSIDE_IMAGE.step}mm`);
  }
  const cut = trimLastSentence(story, minSentences);
  return cut !== null && act("trim-sentence", cut, wordCount(cut));
}

export async function fitSectionPage(engine: LayoutEngine, front: FrontPage, source: SectionPage, pageNo: number): Promise<PageFitOutcome<SectionPage>> {
  const page = structuredClone(source);
  const s: PageState = { layout: { leadImageMm: INSIDE_IMAGE.section }, actions: [], wordsRemoved: 0, itemsDropped: 0 };
  const measure = async () => engine.measure(await sectionPageHtml(front, page, pageNo, s.layout));
  const final = await runFitLoop(measure, (module) => {
    const act = actor(module, s);
    switch (module) {
      case "section-lead":
        return shrinkImageOrTrim(page.lead, s, act, INSIDE_IMAGE.section, MIN_LEAD_SENTENCES);
      case "stories":
        return shrinkStoryList(page.stories, 1, act, storiesOverflowWithout(() => page.stories, measure));
      case "rail": {
        const x = page.quickHits.pop();
        if (x !== undefined) return act("drop-item", `quick hit: ${x.text}`, wordCount(x.text), 1);
        // Last resort: the pull quote is dropped whole (never shortened — it's verbatim).
        if (page.quote) {
          const q = page.quote;
          delete page.quote;
          return act("drop-item", `pull quote: ${q.quote.slice(0, 50)}`, wordCount(q.quote), 1);
        }
        return false;
      }
      default:
        return false;
    }
  });
  return { page, layout: s.layout, actions: s.actions, wordsRemoved: s.wordsRemoved, itemsDropped: s.itemsDropped, unresolved: final.filter(isOverflowing), final };
}

export async function fitBackPage(engine: LayoutEngine, front: FrontPage, source: BackPage): Promise<PageFitOutcome<BackPage>> {
  const page = structuredClone(source);
  const s: PageState = { layout: { leadImageMm: INSIDE_IMAGE.deep }, actions: [], wordsRemoved: 0, itemsDropped: 0 };
  const measure = async () => engine.measure(await backPageHtml(front, page, s.layout));
  let final = await runFitLoop(measure, (module) => {
    const act = actor(module, s);
    switch (module) {
      case "deep-dive":
        return shrinkImageOrTrim(page.deepDive, s, act, INSIDE_IMAGE.deep, 5);
      case "stories":
        // May drop to zero: stories only fill space the deep dive leaves.
        return shrinkStoryList((page.stories ??= []), 0, act, storiesOverflowWithout(() => page.stories!, measure));
      case "back-rail": {
        const more = page.moreThisWeek.pop();
        if (more) return act("drop-item", `more this week: ${more.text}`, wordCount(more.text), 1);
        const ww = page.worthWatching.pop();
        return ww !== undefined && act("drop-item", `worth watching: ${ww.headline}`, wordCount(ww.headline), 1);
      }
      default:
        return false;
    }
  });

  // Underfill: a short deep dive grows its image back, one step at a time.
  const deep = () => final.find((f) => f.module === "deep-dive");
  while (page.deepDive.image && (s.layout.leadImageMm ?? INSIDE_IMAGE.deep) < INSIDE_IMAGE.max && (deep()?.spareMm ?? 0) > LEAD_UNDERFILL_MM) {
    const before = s.layout.leadImageMm ?? INSIDE_IMAGE.deep;
    s.layout.leadImageMm = before + INSIDE_IMAGE.step;
    const next = await measure();
    if (isOverflowing(next.find((f) => f.module === "deep-dive")!)) {
      s.layout.leadImageMm = before;
      final = await measure();
      break;
    }
    s.actions.push({ module: "deep-dive", action: "grow-image", detail: `image ${before}mm -> ${before + INSIDE_IMAGE.step}mm (fill gap)` });
    final = next;
  }
  return { page, layout: s.layout, actions: s.actions, wordsRemoved: s.wordsRemoved, itemsDropped: s.itemsDropped, unresolved: final.filter(isOverflowing), final };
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
