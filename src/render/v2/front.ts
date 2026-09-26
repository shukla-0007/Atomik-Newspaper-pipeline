import QRCode from "qrcode";
import type { AdSlot, BriefItem, FrontPage, ImageRef, NumberedList, SourceLine, Stat, StoryBlock, WireItem } from "./types.js";
import { escapeHtml, prose } from "./text.js";

// Front page of the Atomik News layout, two variants from the Figma board:
//   classic — stat strip, then feed rail | lead | VC wire, then anchor | short version | in brief
//   banner  — full-width banner headline, then wire | lead body | feed + in brief, then anchor | ad slot
// Every module carries data-module so the fit step (2b) can measure it.

export async function qrSvg(url: string): Promise<string> {
  // Vector, so it prints sharp at any size.
  return QRCode.toString(url, { type: "svg", margin: 0, errorCorrectionLevel: "M" });
}

export function figure(img: ImageRef | undefined): string {
  if (!img) return "";
  const inner = img.src
    ? `<img src="${escapeHtml(img.src)}" alt="${escapeHtml(img.alt)}" />`
    : `<span class="ph">${escapeHtml(img.placeholderLabel ?? "Image")}</span>`;
  return `<figure class="figure"><div class="img">${inner}</div>${img.caption ? `<figcaption>${prose(img.caption)}</figcaption>` : ""}</figure>`;
}

export function paragraphs(ps: string[]): string {
  return ps.map((p) => `<p>${prose(p)}</p>`).join("");
}

export async function sourceRow(src: SourceLine | undefined): Promise<string> {
  if (!src) return "";
  const qr = src.url ? `<div class="qr">${await qrSvg(src.url)}</div>` : "";
  return `<div class="source-row"><div class="source">${escapeHtml(src.label)}</div>${qr}</div>`;
}

function stat(s: Stat): string {
  return `<div class="stat"><div class="stat-label">${escapeHtml(s.label)}</div><div class="stat-value">${escapeHtml(s.value)}</div><div class="stat-note">${escapeHtml(s.note)}</div></div>`;
}

function railItem(s: StoryBlock, i: number): string {
  return `<div class="item" data-item="${i}">
    ${figure(s.image)}
    <h3 class="headline">${escapeHtml(s.headline)}</h3>
    <div class="body">${paragraphs(s.paragraphs)}</div>
    ${s.source ? `<div class="source">${escapeHtml(s.source.label)}</div>` : ""}
  </div>`;
}

function wireItem(w: WireItem, i: number): string {
  return `<div class="wire-item" data-item="${i}">
    <div class="wire-name">${escapeHtml(w.company)}${w.amount ? ` — ${escapeHtml(w.amount)}` : ""}</div>
    <div class="wire-meta">${escapeHtml(w.meta)}</div>
    <div class="wire-note">${prose(w.note)}</div>
  </div>`;
}

export function briefItem(b: BriefItem, i: number): string {
  const lead = b.lead ? `<b>${escapeHtml(b.lead)}</b> ` : "";
  const src = b.source ? ` <span class="brief-src">— ${escapeHtml(b.source)}</span>` : "";
  return `<p class="brief-item" data-item="${i}">${lead}${prose(b.text)}${src}</p>`;
}

// Empty sections render as blank space, never as a lone heading.
function feedModule(p: FrontPage, withInBrief: boolean): string {
  return `<aside class="rail feed" data-module="feed">
    ${p.feed.length ? `<div class="label">Today in your feed</div>` : ""}
    ${p.feed.map(railItem).join("")}
    ${withInBrief && p.inBrief.length ? `<div class="label" style="margin-top:1mm;color:var(--accent)">In brief</div>${p.inBrief.map(briefItem).join("")}` : ""}
  </aside>`;
}

function wireModule(p: FrontPage): string {
  return `<aside class="rail wire" data-module="wire">
    ${p.wire.length ? `<div class="label strong">The VC Wire</div>` : ""}
    ${p.wire.map(wireItem).join("")}
  </aside>`;
}

async function leadModule(p: FrontPage, opts: { withHeadline: boolean }): Promise<string> {
  const s = p.lead;
  return `<article class="lead" data-module="lead">
    ${opts.withHeadline ? `${s.kicker ? `<div class="kicker">${escapeHtml(s.kicker)}</div>` : ""}<h2 class="headline">${escapeHtml(s.headline)}</h2>${s.dek ? `<p class="dek">${escapeHtml(s.dek)}</p>` : ""}` : ""}
    ${figure(s.image)}
    <div class="body" data-flow="lead-body">${paragraphs(s.paragraphs)}</div>
    ${await sourceRow(s.source)}
  </article>`;
}

async function anchorModule(a: StoryBlock): Promise<string> {
  return `<section class="anchor" data-module="anchor">
    ${a.kicker ? `<div class="kicker">${escapeHtml(a.kicker)}</div>` : ""}
    <h3 class="headline">${escapeHtml(a.headline)}</h3>
    <div class="split">
      <div>${figure(a.image)}</div>
      <div class="anchor-text">
        <div class="body" data-flow="anchor-body">${paragraphs(a.paragraphs)}</div>
        ${await sourceRow(a.source)}
      </div>
    </div>
  </section>`;
}

function shortVersionModule(l: NumberedList): string {
  return `<section class="boxed" data-module="short-version"><div class="boxed-inner">
    <div class="kicker shortlist-title">${escapeHtml(l.title)}</div>
    <ol class="shortlist">${l.items.map((it, i) => `<li data-item="${i}"><span>${escapeHtml(it)}</span></li>`).join("")}</ol>
  </div></section>`;
}

function inBriefModule(items: BriefItem[]): string {
  return `<section class="in-brief" data-module="in-brief">
    ${items.length ? `<div class="label">In brief</div>` : ""}
    ${items.map(briefItem).join("")}
  </section>`;
}

async function adSlotModule(a: AdSlot): Promise<string> {
  if (a.kind === "quote") {
    return `<section class="ad-slot" data-module="ad-slot"><div class="boxed-inner">
      <p class="pull-quote">“${prose(a.quote)}”</p>
      <div class="source">— ${escapeHtml(a.attribution)}</div>
    </div></section>`;
  }
  const qr = a.url ? `<div class="qr">${await qrSvg(a.url)}</div>` : "";
  return `<section class="ad-slot" data-module="ad-slot"><div class="boxed-inner">
    <div class="ad-label">${escapeHtml(a.label)}</div>
    <div class="ad-headline">${escapeHtml(a.headline)}</div>
    <p class="ad-text">${prose(a.text)}</p>
    ${a.cta || qr ? `<div class="cta">${qr}<span>${escapeHtml(a.cta ?? "")}</span></div>` : ""}
  </div></section>`;
}

export function mastheadHtml(p: FrontPage): string {
  const m = p.masthead;
  return `<header class="masthead">
      <div class="ear-left"><div class="tagline">“${escapeHtml(m.tagline)}”</div></div>
      <h1>${escapeHtml(m.title)}</h1>
      <div class="ear-right"><strong>${escapeHtml(m.editionLabel)}</strong><br/>Printed for ${escapeHtml(m.readerName)}<br/>Curated from ${m.sourceCount} sources</div>
    </header>
    <div class="folio">
      <span>${escapeHtml(m.volume)}${m.issueNumber ? ` · No. ${m.issueNumber}` : ""}</span>
      <span class="date">${escapeHtml(m.dateLabel)}</span>
      <span class="slogan">${escapeHtml(m.slogan)}</span>
    </div>`;
}

// Layout knobs the fit step adjusts. Absent = the design defaults in styles.ts.
export interface LayoutOptions {
  leadImageMm?: number;
  anchorImageMm?: number;
}

function knobStyle(l: LayoutOptions): string {
  const vars = [
    l.leadImageMm !== undefined ? `--lead-img:${l.leadImageMm}mm` : "",
    l.anchorImageMm !== undefined ? `--anchor-img:${l.anchorImageMm}mm` : "",
  ].filter(Boolean);
  return vars.length ? ` style="${vars.join(";")}"` : "";
}

export async function frontPageHtml(p: FrontPage, layout: LayoutOptions = {}): Promise<string> {
  const footer = `<footer class="page-footer"><span>${escapeHtml(p.footer.left)}</span><span>Page 1</span></footer>`;

  if (p.variant === "banner") {
    const s = p.lead;
    return `<section class="page front variant-banner" data-page="1"${knobStyle(layout)}>
      ${mastheadHtml(p)}
      <div class="banner" data-module="banner">
        ${s.kicker ? `<div class="kicker">${escapeHtml(s.kicker)}</div>` : ""}
        <h2>${escapeHtml(s.headline)}</h2>
        ${s.dek ? `<p class="dek">${escapeHtml(s.dek)}</p>` : ""}
      </div>
      <main class="main${p.wire.length ? "" : " no-wire lead-first"}">
        ${p.wire.length ? wireModule(p) : ""}
        ${await leadModule(p, { withHeadline: false })}
        ${feedModule(p, true)}
      </main>
      <div class="band band-banner">
        ${p.anchor ? await anchorModule(p.anchor) : "<div></div>"}
        ${p.adSlot ? await adSlotModule(p.adSlot) : "<div></div>"}
      </div>
      ${footer}
    </section>`;
  }

  return `<section class="page front variant-classic" data-page="1"${knobStyle(layout)}>
    ${mastheadHtml(p)}
    ${p.stats.length ? `<div class="stats" data-module="stats" style="grid-template-columns:repeat(${p.stats.length},1fr)">${p.stats.map(stat).join("")}</div>` : "<div></div>"}
    <main class="main${p.wire.length ? "" : " no-wire"}">
      ${feedModule(p, false)}
      ${await leadModule(p, { withHeadline: true })}
      ${p.wire.length ? wireModule(p) : ""}
    </main>
    <div class="band band-classic">
      ${p.anchor ? await anchorModule(p.anchor) : "<div></div>"}
      ${p.shortVersion ? shortVersionModule(p.shortVersion) : "<div></div>"}
      ${inBriefModule(p.inBrief)}
    </div>
    ${footer}
  </section>`;
}
