import type { BriefItem, ImageRef, StoryBlock, WireItem } from "./types.js";
import { escapeHtml, prose } from "./text.js";
import { refTag } from "./links.js";

// The picture-card layout (user decision, 2026-10-01, from the approved mock):
// every story is a card that never splits across columns — picture at 3:2,
// kicker, headline, text, source line pinned to the card's foot — in rows as
// tall as their tallest card. Leads put the picture two columns wide with the
// text beside it (or, without a picture, the text in three balanced columns).
// Each column ends with a list of one-line headlines that takes whatever space
// is left. The fit step trims inside these fixed boxes, so pictures always
// keep their size.
//
// Markers the fit step reads (render.ts TRIM_SCRIPT):
//   data-col       a column; while it overflows, its [data-optional] blocks go, last first
//   data-optional  a block (a card row, a rail card) the fit may drop
//   data-card      the story a card shows, e.g. "page2.stories.3"
//   data-trim      a text block trimmed by whole sentences (spans .s), e.g. "front.lead"
//   data-list      a list trimmed from the bottom, e.g. "page2.quickHits"
//   data-cont      the same list continued in another column, after the items shown in the first

export interface CardLayout {
  /** Where a list continued in a second column splits: items before it print in
   *  the first column, the rest in the second (set by the fit step). */
  splits?: Record<string, number>;
  /** The front rail's list, decided before fitting: the VC Wire, or In brief
   *  continued. (Decided from the wire the paper came with — if the fit empties
   *  the wire, the rail must not switch to a list it never trimmed.) */
  railList?: "wire" | "inBrief";
}

const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
/** A paragraph's sentences, as the fit step counts them. */
export function sentenceSplit(text: string): string[] {
  return [...segmenter.segment(text)].map((s) => s.segment.trim()).filter(Boolean);
}

export function figure(img: ImageRef | undefined, cls = ""): string {
  if (!img) return "";
  const inner = img.src
    ? `<img src="${escapeHtml(img.src)}" alt="${escapeHtml(img.alt)}" />`
    : `<span class="ph">${escapeHtml(img.placeholderLabel ?? "Image")}</span>`;
  // Every printed picture is credited (user decision, 2026-09-30).
  const credit = img.credit ? `<span class="credit">Image: ${escapeHtml(img.credit)}</span>` : "";
  return `<figure class="figure${cls ? ` ${cls}` : ""}"><div class="img">${inner}</div>${img.caption || credit ? `<figcaption>${img.caption ? prose(img.caption) : ""}${credit}</figcaption>` : ""}</figure>`;
}

export function paragraphs(ps: string[]): string {
  return ps.map((p) => `<p>${prose(p)}</p>`).join("");
}

/** Paragraphs with every sentence in its own span, so the fit step can trim from the end. */
export function trimmable(ps: string[]): string {
  return ps.map((p) => `<p>${sentenceSplit(p).map((s) => `<span class="s">${prose(s)} </span>`).join("")}</p>`).join("");
}

export function briefItem(b: BriefItem, i: number): string {
  const lead = b.lead ? `<b>${escapeHtml(b.lead)}</b> ` : "";
  const src = b.source ? ` <span class="brief-src">— ${escapeHtml(b.source)}${refTag(b.ref)}</span>` : "";
  return `<p class="brief-item" data-item="${i}">${lead}${prose(b.text)}${src}</p>`;
}

export function wireItem(w: WireItem, i: number): string {
  return `<div class="wire-item" data-item="${i}">
    <div class="wire-name">${escapeHtml(w.company)}${w.amount ? ` — ${escapeHtml(w.amount)}` : ""}</div>
    <div class="wire-meta">${escapeHtml(w.meta)}</div>
    <div class="wire-note">${prose(w.note)}${w.source ? ` <span class="brief-src">— ${escapeHtml(w.source)}${refTag(w.ref)}</span>` : ""}</div>
  </div>`;
}

const kicker = (s: StoryBlock) => (s.kicker ? `<div class="kicker">${escapeHtml(s.kicker)}</div>` : "");
const sourceLine = (s: StoryBlock) => (s.source ? `<div class="source">${escapeHtml(s.source.label)}${refTag(s.ref)}</div>` : "");

/** One story card: picture, kicker, headline, text, source. */
export function card(s: StoryBlock, key: string, opts: { optional?: boolean } = {}): string {
  return `<article class="card" data-card="${key}"${opts.optional ? " data-optional" : ""}>
    ${figure(s.image, "card-pic")}
    ${kicker(s)}
    <h3 class="headline">${escapeHtml(s.headline)}</h3>
    <div class="card-body" data-trim="${key}">${trimmable(s.paragraphs)}</div>
    ${sourceLine(s)}
  </article>`;
}

/** A row of cards; rows of one card lay the picture beside the text. */
export function cardRow(stories: { story: StoryBlock; key: string }[], opts: { optional?: boolean } = {}): string {
  if (!stories.length) return "";
  const cls = stories.length === 1 ? "card-row single" : "card-row";
  return `<div class="${cls}"${opts.optional ? " data-optional" : ""} style="grid-template-columns:repeat(${stories.length === 1 ? 1 : stories.length},minmax(0,1fr))">${stories.map(({ story, key }) => card(story, key)).join("")}</div>`;
}

/** Cards in rows of three; rows after the first may be dropped by the fit step. */
export function cardRows(list: StoryBlock[], keyBase: string, perRow = 3): string {
  const rows: string[] = [];
  for (let i = 0; i < list.length; i += perRow) {
    rows.push(cardRow(list.slice(i, i + perRow).map((story, j) => ({ story, key: `${keyBase}.${i + j}` })), { optional: i > 0 }));
  }
  return rows.join("");
}

/** A lead: with a picture, the picture two columns wide and the text beside it;
 *  without one, the text in three balanced columns. */
export function leadBlock(s: StoryBlock, key: string, size: "front" | "section"): string {
  const head = `${kicker(s)}<h2 class="headline">${escapeHtml(s.headline)}</h2>${s.dek ? `<p class="dek">${escapeHtml(s.dek)}</p>` : ""}`;
  if (!s.image) {
    return `<article class="lead-block lead-${size} text-only">
      ${head}
      <div class="lead-cols" data-flow="${key}" data-trim="${key}">${trimmable(s.paragraphs)}</div>
      ${sourceLine(s)}
    </article>`;
  }
  return `<article class="lead-block lead-${size}">
    ${head}
    <div class="lead-row">
      ${figure(s.image, "lead-pic")}
      <div class="lead-text"><div class="lead-inner">
        <div class="lead-body" data-trim="${key}">${trimmable(s.paragraphs)}</div>
        ${sourceLine(s)}
      </div></div>
    </div>
  </article>`;
}

/** A labelled list that takes the space left in its column. `cont` makes it
 *  the continuation of a list shown elsewhere (items from `from` on). */
export function fillList(label: string, items: string[], key: string, opts: { cont?: boolean; from?: number; cls?: string } = {}): string {
  const shown = opts.from !== undefined ? items.slice(opts.from) : items;
  if (!shown.length) return "";
  // A continuation already split (a second fitting pass) starts where it says, instead of skipping the first part's items.
  const attr = opts.cont ? `data-cont="${key}"${opts.from !== undefined ? ` data-cont-start="${opts.from}"` : ""}` : `data-list="${key}"`;
  return `<div class="fill${opts.cls ? ` ${opts.cls}` : ""}"><div class="label">${escapeHtml(label)}</div><div class="fill-list" ${attr}>${shown.join("")}</div></div>`;
}
