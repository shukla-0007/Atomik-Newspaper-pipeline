import QRCode from "qrcode";
import type { AdSlot, BriefItem, FrontPage, ImageRef, NumberedList, SourceLine, Stat, StoryBlock, WireItem } from "./types.js";
import { escapeHtml, prose } from "./text.js";
import { refTag } from "./links.js";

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
  // Every printed picture is credited (user decision, 2026-09-30).
  const credit = img.credit ? `<span class="credit">Image: ${escapeHtml(img.credit)}</span>` : "";
  return `<figure class="figure"><div class="img">${inner}</div>${img.caption || credit ? `<figcaption>${img.caption ? prose(img.caption) : ""}${credit}</figcaption>` : ""}</figure>`;
}

export function paragraphs(ps: string[]): string {
  return ps.map((p) => `<p>${prose(p)}</p>`).join("");
}

// `withQr` is false when the edition has a links page: then the page footer's
// QR is the only one on the page (user decision, 2026-09-30).
export async function sourceRow(src: SourceLine | undefined, ref?: number, withQr = true): Promise<string> {
  if (!src) return "";
  const qr = withQr && src.url ? `<div class="qr">${await qrSvg(src.url)}</div>` : "";
  return `<div class="source-row"><div class="source">${escapeHtml(src.label)}${refTag(ref)}</div>${qr}</div>`;
}

/** Page footer; with a links page, the page's only QR code — the same on
 *  every page, opening the one page that lists every link in the edition. */
export async function pageFooter(left: string, pageNo: number, linksUrl?: string): Promise<string> {
  const links = linksUrl
    ? `<span class="links"><span class="qr qr-links">${await qrSvg(linksUrl)}</span><span>Every link in this edition — scan, then find the page and the item's [number]</span></span>`
    : "";
  return `<footer class="page-footer"><span>${escapeHtml(left)}</span>${links}<span>Page ${pageNo}</span></footer>`;
}

function stat(s: Stat): string {
  return `<div class="stat"><div class="stat-label">${escapeHtml(s.label)}</div><div class="stat-value">${escapeHtml(s.value)}</div><div class="stat-note">${escapeHtml(s.note)}${refTag(s.ref)}</div></div>`;
}

function railItem(s: StoryBlock, i: number): string {
  return `<div class="item" data-item="${i}">
    ${figure(s.image)}
    <h3 class="headline">${escapeHtml(s.headline)}</h3>
    <div class="body">${paragraphs(s.paragraphs)}</div>
    ${s.source ? `<div class="source">${escapeHtml(s.source.label)}${refTag(s.ref)}</div>` : ""}
  </div>`;
}

function wireItem(w: WireItem, i: number): string {
  return `<div class="wire-item" data-item="${i}">
    <div class="wire-name">${escapeHtml(w.company)}${w.amount ? ` — ${escapeHtml(w.amount)}` : ""}</div>
    <div class="wire-meta">${escapeHtml(w.meta)}</div>
    <div class="wire-note">${prose(w.note)}${w.source ? ` <span class="brief-src">— ${escapeHtml(w.source)}${refTag(w.ref)}</span>` : ""}</div>
  </div>`;
}

export function briefItem(b: BriefItem, i: number): string {
  const lead = b.lead ? `<b>${escapeHtml(b.lead)}</b> ` : "";
  const src = b.source ? ` <span class="brief-src">— ${escapeHtml(b.source)}${refTag(b.ref)}</span>` : "";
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
    ${await sourceRow(s.source, s.ref, !p.masthead.linksUrl)}
  </article>`;
}

async function anchorModule(a: StoryBlock, withQr: boolean): Promise<string> {
  // Without a photo (none yet — images are step 2e) the text takes the photo's
  // column instead of leaving it blank.
  return `<section class="anchor${a.image ? "" : " no-image"}" data-module="anchor">
    ${a.kicker ? `<div class="kicker">${escapeHtml(a.kicker)}</div>` : ""}
    <h3 class="headline">${escapeHtml(a.headline)}</h3>
    <div class="split">
      ${a.image ? `<div>${figure(a.image)}</div>` : ""}
      <div class="anchor-text">
        <div class="body" data-flow="anchor-body">${paragraphs(a.paragraphs)}</div>
        ${await sourceRow(a.source, a.ref, withQr)}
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

async function adSlotModule(a: AdSlot, withQr: boolean): Promise<string> {
  if (a.kind === "quote") {
    return `<section class="ad-slot" data-module="ad-slot"><div class="boxed-inner">
      <p class="pull-quote">“${prose(a.quote)}”</p>
      <div class="source">— ${escapeHtml(a.attribution)}</div>
    </div></section>`;
  }
  const qr = withQr && a.url ? `<div class="qr">${await qrSvg(a.url)}</div>` : "";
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
  const footer = await pageFooter(p.footer.left, 1, p.masthead.linksUrl);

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
        ${feedModule(p, Boolean(p.adSlot))}
      </main>
      <!-- No ad tonight: In brief moves from under the feed into the ad's corner (it printed empty, 2026-10-01); the feed keeps its space for pictures. -->
      <div class="band band-banner">
        ${p.anchor ? await anchorModule(p.anchor, !p.masthead.linksUrl) : "<div></div>"}
        ${p.adSlot ? await adSlotModule(p.adSlot, !p.masthead.linksUrl) : inBriefModule(p.inBrief)}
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
      ${p.anchor ? await anchorModule(p.anchor, !p.masthead.linksUrl) : "<div></div>"}
      ${p.shortVersion ? shortVersionModule(p.shortVersion) : p.adSlot ? await adSlotModule(p.adSlot, !p.masthead.linksUrl) : "<div></div>"}
      ${inBriefModule(p.inBrief)}
    </div>
    ${footer}
  </section>`;
}
