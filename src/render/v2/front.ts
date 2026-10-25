import QRCode from "qrcode";
import type { FrontPage } from "./types.js";
import { escapeHtml } from "./text.js";
import { editionDays } from "./brand.js";
import { briefItem, cardRows, card, fillList, leadBlock, wireItem, type CardLayout } from "./cards.js";

export { briefItem, figure, paragraphs } from "./cards.js";

// Front page of the Atomik News layout, in picture cards (user decision,
// 2026-10-01; see cards.ts): the masthead; the lead (picture two columns wide,
// text beside it) with rows of picture cards under it and In brief taking the
// space left; on the right, "Today in your feed" as picture cards, then the VC
// Wire (or more In brief). Every column carries data-module so the fit step
// can measure it.

export type LayoutOptions = CardLayout;

export async function qrSvg(url: string): Promise<string> {
  // Vector, so it prints sharp at any size.
  return QRCode.toString(url, { type: "svg", margin: 0, errorCorrectionLevel: "M" });
}

/** Page footer; with a links page, a QR code opening that page's section of
 *  it (#p1-#p4), where each item is listed under the number printed after its
 *  source line (user, 2026-10-25: every page's code used to open the top of
 *  the list, and "find the page and the item's [number]" wasn't understood). */
export async function pageFooter(left: string, pageNo: number, linksUrl?: string): Promise<string> {
  const links = linksUrl
    ? `<span class="links"><span class="qr qr-links">${await qrSvg(`${linksUrl}#p${pageNo}`)}</span><span>Read more: scan for the full stories on this page.<br />Each one is listed by its number, like <span class="ref">[3]</span>.</span></span>`
    : "";
  return `<footer class="page-footer"><span>${escapeHtml(left)}</span>${links}<span>Page ${pageNo}</span></footer>`;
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

export async function frontPageHtml(p: FrontPage, layout: LayoutOptions = {}): Promise<string> {
  const split = layout.splits?.["front.inBrief"];
  const briefs = p.inBrief.map(briefItem);
  // With no VC Wire tonight, In brief continues in the rail.
  const railFill = (layout.railList ?? (p.wire.length ? "wire" : "inBrief")) === "wire"
    ? fillList("The VC Wire", p.wire.map(wireItem), "front.wire")
    : fillList("In brief", briefs, "front.inBrief", { cont: true, from: split });
  return `<section class="page front cards-page" data-page="1">
    ${mastheadHtml(p)}
    <main class="cards-main">
      <div class="col col-main" data-col data-module="main">
        ${leadBlock(p.lead, "front.lead", "front")}
        ${cardRows(p.stories ?? [], "front.stories")}
        ${fillList("In brief", split === undefined ? briefs : briefs.slice(0, split), "front.inBrief")}
      </div>
      <aside class="col col-rail" data-col data-module="rail">
        ${p.feed.length ? `<div class="label">${editionDays() >= 7 ? "This week in your feed" : "Today in your feed"}</div>` : ""}
        ${p.feed.map((s, i) => card(s, `front.feed.${i}`, { optional: i > 0 })).join("")}
        ${railFill}
      </aside>
    </main>
    ${await pageFooter(p.footer.left, 1, p.masthead.linksUrl)}
  </section>`;
}
