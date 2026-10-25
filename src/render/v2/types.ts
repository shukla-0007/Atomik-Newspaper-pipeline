// Content contract for the Atomik News layout (design: the "4-column NYT /
// Hindu style" front page on the Figma board). The renderer only lays out
// what it's given; step 2d makes the editorial stage produce this shape.
//
// Lists (feed, wire, inBrief, stats) are ranked, most important first, and
// may hold more items than fit. The fit step (2b) keeps as many as fit, in
// order, so the layout never runs short and never invents filler.
//
// Every printable item carries `sourceIds`: the ingested items it was built
// from. The renderer ignores them; checks, fact-check and the store use them
// to trace everything printed back to a real source ("nothing invented").

export interface SourceLine {
  label: string; // e.g. "TechStartups · Sept 16"
  url?: string; // becomes a QR code where the module has room for one
}

export interface ImageRef {
  src?: string; // data: URL or https URL; absent = placeholder box (design review only)
  alt: string;
  placeholderLabel?: string; // label shown in the placeholder box, e.g. "HERO — LAUNCH VIDEO STILL"
  caption?: string;
  credit?: string; // e.g. "Wired" — printed under the picture as "Photo: Wired"
  sourceUrl?: string; // where the picture came from; what's saved instead of a data: URL
}

export interface StoryBlock {
  kicker?: string; // small red label above the headline, e.g. "LAUNCH VIRALITY · THE LEAD"
  headline: string;
  dek?: string; // italic standfirst under the headline
  paragraphs: string[];
  image?: ImageRef;
  source?: SourceLine;
  sourceIds?: string[];
  ref?: number; // its number on the edition's links page (render/v2/links.ts); set only when that page is published
}

export interface Stat {
  label: string; // "AI SHARE OF VC"
  value: string; // "~80%"
  note: string; // "OF Q2 DOLLARS, ALL STAGES"
  sourceIds?: string[];
  ref?: number;
}

export interface WireItem {
  company: string;
  amount?: string; // "$308M"
  meta: string; // "SERIES D · $5.4BN VALUATION"
  note: string;
  source?: string; // the outlet, shown muted after the note, e.g. "— TechCrunch"
  sourceIds?: string[];
  ref?: number;
}

export interface BriefItem {
  lead: string; // bold run-in, e.g. "Evvy"; may be "" for plain one-liners
  text: string;
  source?: string; // shown muted after the text, e.g. "— X thread"
  sourceIds?: string[];
  ref?: number;
}

export interface NumberedList {
  title: string; // "THE SHORT VERSION"
  items: string[];
  sourceIds?: string[];
}

// The reserved ad slot (Figma: solus ad). Until real ads exist it carries a
// verbatim pull quote from a source.
export type AdSlot =
  | { kind: "ad"; label: string; headline: string; text: string; cta?: string; url?: string }
  | { kind: "quote"; quote: string; attribution: string; url?: string; sourceIds?: string[] };

export interface Masthead {
  title: string; // "ATOMIK NEWS"
  tagline: string; // boxed ear, left
  editionLabel: string; // right ear, first line
  readerName: string;
  sourceCount: number;
  volume: string; // "VOL. I"
  issueNumber?: number;
  dateLabel: string; // "FRIDAY, SEPTEMBER 19, 2026"
  slogan: string; // folio right, "ONE COPY, YOURS ONLY"
  linksUrl?: string; // the edition's links page; each page footer carries a QR to its section
}

export interface Footer {
  left: string; // "atomikgrowth.com · Tech Media & Distribution"
}

export interface FrontPage {
  variant: "classic" | "banner"; // classic = stat strip + centre lead; banner = full-width banner headline
  masthead: Masthead;
  stats: Stat[];
  lead: StoryBlock;
  feed: StoryBlock[]; // "Today in your feed" rail
  wire: WireItem[]; // "The VC Wire"
  anchor?: StoryBlock; // bottom-of-page feature; arrangeForPrint makes it the first picture card
  // Picture cards under the lead (user decision, 2026-10-01: a picture with
  // every story). Filled by arrangeForPrint (lib/arrange.ts) — the anchor and
  // page 3's top pictured stories — never by the writer directly.
  stories?: StoryBlock[];
  shortVersion?: NumberedList;
  inBrief: BriefItem[];
  adSlot?: AdSlot;
  footer: Footer;
}

// ---------- inside pages (2-3) and back page (4) ----------
// Derived from the same design system; the board's "Layout 1" sketches
// supplied the module ideas (pull quote, quick hits, more from this week,
// manage-this-edition box, closing line).

export interface PullQuote {
  quote: string; // verbatim from the source post — never rewritten
  attribution: string; // "@buildlog, on their most-shared post this month"
  url?: string;
  sourceIds?: string[];
}

// Page 2 (the reader's X feed) and page 3 (web news) share one layout.
export interface SectionPage {
  label: string; // running-head section name, e.g. "From your X feed"
  intro?: string; // one line under the running head, e.g. "Posts from the accounts you follow · last 24 hours"
  lead: StoryBlock;
  stories: StoryBlock[]; // ranked pool: the main column's card rows
  // Picture cards at the top of the rail, like page 1's "This week in your
  // feed" (user, 2026-10-25: these rails were only one-line headlines and
  // half X posts). Filled by arrangeForPrint (lib/arrange.ts), never by the writer.
  rail?: StoryBlock[];
  quote?: PullQuote;
  quickHits: BriefItem[]; // ranked pool
}

export interface FunFact {
  text: string;
  source?: SourceLine; // "nothing invented": a fun fact needs a source like any story
  sourceIds?: string[];
  ref?: number;
}

export interface BackPage {
  deepDive: StoryBlock;
  deepDiveSources?: SourceLine[]; // the deep dive may cite several sources
  worthWatching: StoryBlock[]; // ranked pool; empty in the pilot (no YouTube)
  stories?: StoryBlock[]; // ranked pool under the deep dive; fills the page when the deep dive is short
  funFact?: FunFact;
  moreThisWeek: BriefItem[]; // ranked pool
  feedback: { headline: string; text: string; url?: string };
  colophon: string; // closing line, e.g. "Compiled from what you follow, not what everyone else is reading."
}

export interface Paper {
  front: FrontPage;
  page2: SectionPage;
  page3: SectionPage;
  page4: BackPage;
}
