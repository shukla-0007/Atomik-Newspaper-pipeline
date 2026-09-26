// Content contract for the Atomik News layout (design: the "4-column NYT /
// Hindu style" front page on the Figma board). The renderer only lays out
// what it's given; step 2d makes the editorial stage produce this shape.
//
// Lists (feed, wire, inBrief, stats) are ranked, most important first, and
// may hold more items than fit. The fit step (2b) keeps as many as fit, in
// order, so the layout never runs short and never invents filler.

export interface SourceLine {
  label: string; // e.g. "TechStartups · Sept 16"
  url?: string; // becomes a QR code where the module has room for one
}

export interface ImageRef {
  src?: string; // data: URL or https URL; absent = placeholder box (design review only)
  alt: string;
  placeholderLabel?: string; // label shown in the placeholder box, e.g. "HERO — LAUNCH VIDEO STILL"
  caption?: string;
}

export interface StoryBlock {
  kicker?: string; // small red label above the headline, e.g. "LAUNCH VIRALITY · THE LEAD"
  headline: string;
  dek?: string; // italic standfirst under the headline
  paragraphs: string[];
  image?: ImageRef;
  source?: SourceLine;
}

export interface Stat {
  label: string; // "AI SHARE OF VC"
  value: string; // "~80%"
  note: string; // "OF Q2 DOLLARS, ALL STAGES"
}

export interface WireItem {
  company: string;
  amount?: string; // "$308M"
  meta: string; // "SERIES D · $5.4BN VALUATION"
  note: string;
}

export interface BriefItem {
  lead: string; // bold run-in, e.g. "Evvy"
  text: string;
}

export interface NumberedList {
  title: string; // "THE SHORT VERSION"
  items: string[];
}

// The reserved ad slot (Figma: solus ad). Until real ads exist it carries a
// verbatim pull quote from a source.
export type AdSlot =
  | { kind: "ad"; label: string; headline: string; text: string; cta?: string; url?: string }
  | { kind: "quote"; quote: string; attribution: string; url?: string };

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
  anchor?: StoryBlock; // bottom-of-page feature
  shortVersion?: NumberedList;
  inBrief: BriefItem[];
  adSlot?: AdSlot;
  footer: Footer;
}
