import type { BackPage, BriefItem, FrontPage, PullQuote, SectionPage, StoryBlock } from "./types.js";
import { briefItem, figure, pageFooter, paragraphs, qrSvg, sourceRow } from "./front.js";
import { escapeHtml, prose } from "./text.js";
import { refTag } from "./links.js";

// Pages 2-4 of the Atomik News layout, derived from the front page's design
// system (same grid, rules, type and labels):
//   page 2 — "From your X feed" and page 3 — "Around the web" share one layout:
//     running head | section lead (3 cols) with stories under it | full-height rail (pull quote + quick hits)
//   page 4 — back page, same grid:
//     running head | deep dive with stories under it (fill when the deep dive is short) |
//     full-height rail (fun fact, worth watching, more this week) | feedback box + closing line
// Every module carries data-module so the fit step can measure it.

export interface InsideLayout {
  leadImageMm?: number; // section-lead / deep-dive image height
}

function knob(l: InsideLayout): string {
  return l.leadImageMm !== undefined ? ` style="--inside-img:${l.leadImageMm}mm"` : "";
}

function runningHead(front: FrontPage, section: string, pageNo: number): string {
  return `<header class="running-head">
    <span class="rh-title">${escapeHtml(front.masthead.title)}</span>
    <span class="rh-section">${escapeHtml(section)}</span>
    <span class="rh-meta">${escapeHtml(front.masthead.dateLabel)} · Page ${pageNo}</span>
  </header>`;
}

function footer(front: FrontPage, pageNo: number): Promise<string> {
  return pageFooter(front.footer.left, pageNo, front.masthead.linksUrl);
}

function storyItem(s: StoryBlock, i: number): string {
  return `<article class="col-story" data-item="${i}">
    ${s.kicker ? `<div class="kicker">${escapeHtml(s.kicker)}</div>` : ""}
    <h3 class="headline">${escapeHtml(s.headline)}</h3>
    ${figure(s.image)}
    <div class="body">${paragraphs(s.paragraphs)}</div>
    ${s.source ? `<div class="source">${escapeHtml(s.source.label)}${refTag(s.ref)}</div>` : ""}
  </article>`;
}

function pullQuote(q: PullQuote | undefined): string {
  if (!q) return "";
  return `<figure class="pull-quote-box">
    <div class="quote-mark">“</div>
    <blockquote class="pull-quote">${prose(q.quote)}</blockquote>
    <figcaption class="source">— ${escapeHtml(q.attribution)}</figcaption>
  </figure>`;
}

function briefList(label: string, items: BriefItem[]): string {
  if (!items.length) return "";
  return `<div class="label">${escapeHtml(label)}</div><div class="brief-list">${items.map(briefItem).join("")}</div>`;
}

// A short page lead with a picture (user decision, 2026-10-01): the picture
// spans two columns and the text takes the third — in three columns, a
// 45-word lead left two of them empty beside its picture (nineteenth run).
export const SHORT_LEAD_WORDS = 90;
function shortLead(s: StoryBlock): boolean {
  return Boolean(s.image) && s.paragraphs.join(" ").split(/\s+/).filter(Boolean).length <= SHORT_LEAD_WORDS;
}

export async function sectionPageHtml(front: FrontPage, sp: SectionPage, pageNo: number, layout: InsideLayout = {}): Promise<string> {
  const lead = sp.lead;
  return `<section class="page inside section-page" data-page="${pageNo}"${knob(layout)}>
    ${runningHead(front, sp.label, pageNo)}
    ${sp.intro ? `<div class="section-intro">${escapeHtml(sp.intro)}</div>` : "<div></div>"}
    <main class="section-grid">
        <article class="section-lead" data-module="section-lead">
          ${lead.kicker ? `<div class="kicker">${escapeHtml(lead.kicker)}</div>` : ""}
          <h2 class="headline">${escapeHtml(lead.headline)}</h2>
          ${lead.dek ? `<p class="dek">${escapeHtml(lead.dek)}</p>` : ""}
          ${
            shortLead(lead)
              ? `<div class="short-split">${figure(lead.image)}<div class="body" data-flow="section-lead-body">${paragraphs(lead.paragraphs)}</div></div>`
              : `<div class="body" data-flow="section-lead-body">${figure(lead.image)}${paragraphs(lead.paragraphs)}</div>`
          }
          ${await sourceRow(lead.source, lead.ref, !front.masthead.linksUrl)}
        </article>
      <aside class="inside-rail" data-module="rail">
        ${pullQuote(sp.quote)}
        ${briefList("Quick hits", sp.quickHits)}
      </aside>
      <section class="story-columns" data-module="stories">
        <div class="flow" data-flow="stories">${sp.stories.map(storyItem).join("")}</div>
      </section>
    </main>
    ${await footer(front, pageNo)}
  </section>`;
}

export async function backPageHtml(front: FrontPage, bp: BackPage, layout: InsideLayout = {}): Promise<string> {
  const d = bp.deepDive;
  const sources = bp.deepDiveSources?.length
    ? `<div class="source">Sources: ${bp.deepDiveSources.map((s) => escapeHtml(s.label)).join(" · ")}${refTag(d.ref)}</div>`
    : "";
  // With a links page the feedback link lives there, keeping one QR per page.
  const feedbackQr = bp.feedback.url && !front.masthead.linksUrl ? `<div class="qr qr-lg">${await qrSvg(bp.feedback.url)}</div>` : "";
  const m = front.masthead;
  return `<section class="page inside back-page" data-page="4"${knob(layout)}>
    ${runningHead(front, "Deep dive", 4)}
    <div></div>
    <main class="section-grid">
      <article class="deep-dive" data-module="deep-dive">
        ${d.kicker ? `<div class="kicker">${escapeHtml(d.kicker)}</div>` : ""}
        <h2 class="headline">${escapeHtml(d.headline)}</h2>
        ${d.dek ? `<p class="dek">${escapeHtml(d.dek)}</p>` : ""}
        <div class="body" data-flow="deep-dive-body">${figure(d.image)}${paragraphs(d.paragraphs)}</div>
        ${sources}
        ${bp.deepDiveSources?.length ? await sourceRow(d.source && { ...d.source, label: "" } /* the Sources line already names it */, undefined, !front.masthead.linksUrl) : await sourceRow(d.source, d.ref, !front.masthead.linksUrl)}
      </article>
      <aside class="inside-rail" data-module="back-rail">
        ${bp.funFact ? `<div class="fun-fact-box"><div class="kicker">Fun fact</div><p>${prose(bp.funFact.text)}</p>${bp.funFact.source ? `<div class="source">${escapeHtml(bp.funFact.source.label)}${refTag(bp.funFact.ref)}</div>` : ""}</div>` : ""}
        ${bp.worthWatching.length ? `<div class="label">Worth watching</div>${bp.worthWatching.map(storyItem).join("")}` : ""}
        ${briefList("More from this week", bp.moreThisWeek)}
      </aside>
      <section class="story-columns" data-module="stories">
        <div class="flow" data-flow="stories">${(bp.stories ?? []).map(storyItem).join("")}</div>
      </section>
    </main>
    <section class="back-band">
      <div class="feedback-box">
        ${feedbackQr}
        <div><div class="feedback-headline">${escapeHtml(bp.feedback.headline)}</div><p>${prose(bp.feedback.text)}</p></div>
      </div>
      <div class="colophon">
        <p class="colophon-line">${escapeHtml(bp.colophon)}</p>
        <div class="source">${m.issueNumber ? `Issue ${m.issueNumber} · ` : ""}Printed for ${escapeHtml(m.readerName)} · ${escapeHtml(m.dateLabel)}</div>
      </div>
    </section>
    ${await footer(front, 4)}
  </section>`;
}
