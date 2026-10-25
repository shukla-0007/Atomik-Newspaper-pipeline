import type { BackPage, FrontPage, PullQuote, SectionPage } from "./types.js";
import { pageFooter, qrSvg } from "./front.js";
import { escapeHtml, prose } from "./text.js";
import { refTag } from "./links.js";
import { briefItem, card, cardRow, cardRows, figure, fillList, leadBlock, trimmable, type CardLayout } from "./cards.js";

// Pages 2-4 in picture cards (user decision, 2026-10-01; see cards.ts):
//   pages 2 ("From your X feed") and 3 ("Around the web"): running head | the
//     page lead, two rows of picture cards, more quick hits in the space left |
//     a rail with the pull quote and quick hits
//   page 4: running head | the deep dive (wide picture, text in three columns)
//     over a row of picture cards, more from this week in the space left | a
//     rail with two more cards, the fun fact and more from this week |
//     feedback box + closing line
// Every column carries data-module so the fit step can measure it.

export type InsideLayout = CardLayout;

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

function pullQuote(q: PullQuote | undefined): string {
  if (!q) return "";
  return `<figure class="pull-quote-box">
    <div class="quote-mark">“</div>
    <blockquote class="pull-quote">${prose(q.quote)}</blockquote>
    <figcaption class="source">— ${escapeHtml(q.attribution)}</figcaption>
  </figure>`;
}

/** The page's list of one-liners, shown in the rail and continued at the foot of the main column. */
function splitList(label: string, more: string, items: string[], key: string, layout: InsideLayout) {
  const split = layout.splits?.[key];
  return {
    rail: fillList(label, split === undefined ? items : items.slice(0, split), key),
    main: fillList(more, items, key, { cont: true, from: split }),
  };
}

export async function sectionPageHtml(front: FrontPage, sp: SectionPage, pageNo: number, layout: InsideLayout = {}): Promise<string> {
  const key = `page${pageNo}`;
  const hits = splitList("Quick hits", "More quick hits", sp.quickHits.map(briefItem), `${key}.quickHits`, layout);
  // Picture cards at the top of the rail, as on page 1 (user, 2026-10-25); the first stays, the rest go if the rail is full.
  const rail = sp.rail ?? [];
  const railCards = rail.length ? `<div class="label">Also this week</div>${rail.map((s, i) => card(s, `${key}.rail.${i}`, { optional: i > 0 })).join("")}` : "";
  return `<section class="page inside section-page cards-page" data-page="${pageNo}">
    ${runningHead(front, sp.label, pageNo)}
    ${sp.intro ? `<div class="section-intro">${escapeHtml(sp.intro)}</div>` : ""}
    <main class="cards-main">
      <div class="col col-main" data-col data-module="main">
        ${leadBlock(sp.lead, `${key}.lead`, "section")}
        ${cardRows(sp.stories, `${key}.stories`)}
        ${hits.main}
      </div>
      <aside class="col col-rail" data-col data-module="rail">
        ${pullQuote(sp.quote)}
        ${railCards}
        ${hits.rail}
      </aside>
    </main>
    ${await footer(front, pageNo)}
  </section>`;
}

export async function backPageHtml(front: FrontPage, bp: BackPage, layout: InsideLayout = {}): Promise<string> {
  const d = bp.deepDive;
  const stories = bp.stories ?? [];
  const sources = bp.deepDiveSources?.length
    ? `<div class="source">Sources: ${bp.deepDiveSources.map((s) => escapeHtml(s.label)).join(" · ")}${refTag(d.ref)}</div>`
    : d.source
      ? `<div class="source">${escapeHtml(d.source.label)}${refTag(d.ref)}</div>`
      : "";
  // The feedback box carries its own code, straight to this paper's feedback
  // page (user, 2026-10-25: "there is no QR over there, it's just written" —
  // it used to send readers to the footer code, then a link on the links page).
  const feedbackQr = bp.feedback.url ? `<div class="qr qr-lg">${await qrSvg(bp.feedback.url)}</div>` : "";
  const more = splitList("More from this week", "More from this week", bp.moreThisWeek.map(briefItem), "page4.moreThisWeek", layout);
  const m = front.masthead;
  return `<section class="page inside back-page cards-page" data-page="4">
    ${runningHead(front, "Deep dive", 4)}
    <main class="cards-main">
      <div class="col col-main" data-col data-module="main">
        <article class="deep">
          ${d.kicker ? `<div class="kicker">${escapeHtml(d.kicker)}</div>` : ""}
          <h2 class="headline">${escapeHtml(d.headline)}</h2>
          ${d.dek ? `<p class="dek">${escapeHtml(d.dek)}</p>` : ""}
          ${figure(d.image, "deep-pic")}
          <div class="deep-body" data-flow="page4.deepDive" data-trim="page4.deepDive">${trimmable(d.paragraphs)}</div>
          ${sources}
        </article>
        ${cardRow(stories.slice(0, 3).map((story, i) => ({ story, key: `page4.stories.${i}` })))}
        ${more.main}
      </div>
      <aside class="col col-rail" data-col data-module="rail">
        ${stories.length > 3 ? `<div class="label">Worth a look</div>${stories.slice(3).map((s, i) => card(s, `page4.stories.${i + 3}`, { optional: true })).join("")}` : ""}
        ${bp.funFact ? `<div class="fun-fact-box"><div class="kicker">Fun fact</div><p>${prose(bp.funFact.text)}</p>${bp.funFact.source ? `<div class="source">${escapeHtml(bp.funFact.source.label)}${refTag(bp.funFact.ref)}</div>` : ""}</div>` : ""}
        ${more.rail}
      </aside>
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

