import type { FrontPage, StoryBlock } from "./types.js";
import type { LayoutOptions } from "./front.js";
import { isOverflowing, type LayoutEngine, type ModuleFit } from "./render.js";

// The fit step: makes a paper's content fit the fixed page grid without an
// LLM and without inventing anything. It only ever REMOVES content, in
// ranked order, at clean boundaries:
//
//   feed rail (stories)  -> trim the lowest-ranked story's trailing sentences, then drop
//                           its image, then drop the story
//   wire, in brief, short version -> drop the lowest-ranked item
//   lead, anchor -> shrink the image a little (to a floor), then trim trailing
//                   sentences; the anchor may finally drop its image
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

const LEAD_IMAGE = { default: 44, min: 36, max: 56, step: 2 };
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
      // Banner variant stacks "in brief" under the feed: those go first.
      if (p.variant === "banner" && p.inBrief.length > 0) {
        return dropLast(p.inBrief, 0, (b) => `in brief: ${b.lead}`, (b) => wordCount(`${b.lead} ${b.text}`));
      }
      // Lowest-ranked story first: trim its prose, then its image, then the story itself.
      const last = p.feed[p.feed.length - 1];
      if (!last) return false;
      const cut = trimLastSentence(last, 1);
      if (cut !== null) return act("trim-sentence", `${last.headline}: ${cut}`, wordCount(cut));
      if (last.image) {
        delete last.image;
        return act("drop-item", `${last.headline}: image`);
      }
      return dropLast(p.feed, MIN_ITEMS.feed, (st) => st.headline, storyWords);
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
        delete p.anchor.image; // last resort: images are optional, the story isn't
        return act("drop-item", "anchor image");
      }
      return false;
    }
    default:
      return false; // stats, banner, ad-slot: never altered
  }
}

export async function fitVariant(engine: LayoutEngine, source: FrontPage, variant: FrontPage["variant"]): Promise<FitOutcome> {
  const s: State = {
    page: { ...structuredClone(source), variant },
    layout: { leadImageMm: LEAD_IMAGE.default, anchorImageMm: ANCHOR_IMAGE[variant] },
    actions: [],
    wordsRemoved: 0,
    itemsDropped: 0,
  };

  const stuck = new Set<string>();
  let fits = await engine.measure(s.page, s.layout);
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const over = fits.filter((f) => isOverflowing(f) && !stuck.has(f.module));
    if (over.length === 0) break;
    // Modules sit in fixed grid cells, so each can be shrunk independently in the same pass.
    for (const f of over) if (!shrinkModule(f.module, s)) stuck.add(f.module);
    fits = await engine.measure(s.page, s.layout);
  }

  // Underfill: the lead ended short — grow the hero image back, one step at a time.
  const leadFit = () => fits.find((f) => f.module === "lead");
  while (s.page.lead.image && (s.layout.leadImageMm ?? LEAD_IMAGE.default) < LEAD_IMAGE.max && (leadFit()?.spareMm ?? 0) > LEAD_UNDERFILL_MM) {
    const before = s.layout.leadImageMm ?? LEAD_IMAGE.default;
    s.layout.leadImageMm = before + LEAD_IMAGE.step;
    const next = await engine.measure(s.page, s.layout);
    if (isOverflowing(next.find((f) => f.module === "lead")!)) {
      s.layout.leadImageMm = before; // one step too far — back off
      fits = await engine.measure(s.page, s.layout);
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
