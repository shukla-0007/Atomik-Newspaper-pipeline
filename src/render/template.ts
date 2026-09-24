import QRCode from "qrcode";
import type { Edition, Reader, Story } from "../types/index.js";

// Stage 1 / Step 6: HTML/CSS newspaper template. Classic multi-column serif
// layout per the brief. Print rules: 9.5-10pt body, >=5mm margins, no bleed,
// legible in grayscale. Four fixed-size A4 page containers with
// `overflow: hidden` are the deterministic fitting backstop (master spec's
// "deterministic DOM trim" decision — word budgets already do most of the
// work in the editorial stage; this is the last-resort clip, never an LLM
// re-render loop).

async function qrDataUrl(url: string): Promise<string> {
  return QRCode.toDataURL(url, { margin: 0, width: 80 });
}

async function storyHtml(story: Story, opts: { qr?: string } = {}): Promise<string> {
  const qr = opts.qr ? await qrDataUrl(opts.qr) : null;
  return `
    <article class="story">
      <h3 class="headline">${escapeHtml(story.headline)}</h3>
      ${story.dek ? `<p class="dek">${escapeHtml(story.dek)}</p>` : ""}
      <p class="body">${escapeHtml(story.body)}</p>
      ${qr ? `<img class="qr" src="${qr}" alt="source QR code" />` : ""}
    </article>`;
}

function escapeHtml(s: string | undefined | null): string {
  // Defensive: Stage 1.5's AI-written stories aren't hard-guaranteed to
  // match the Story type at runtime (validated upstream in editorial/ai.ts,
  // but this is cheap insurance against any future source of malformed
  // data reaching the renderer uncaught).
  return (s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function firstUrl(sourceIds: string[], itemsById: Map<string, { url?: string }>): string | undefined {
  for (const id of sourceIds) {
    const url = itemsById.get(id)?.url;
    if (url) return url;
  }
  return undefined;
}

export async function renderEditionHtml(
  edition: Edition,
  reader: Reader,
  itemsById: Map<string, { url?: string }>
): Promise<string> {
  const issueDate = edition.date;
  const feedbackQr = await qrDataUrl(`mailto:${reader.plusAddress}?subject=Feedback%20${edition.readerCode}`);

  const leadHtml = await storyHtml(edition.page1.lead, {
    qr: firstUrl(edition.page1.lead.sourceIds, itemsById),
  });
  const briefsHtml = (
    await Promise.all(
      edition.page1.briefs.map((s) => storyHtml(s, { qr: firstUrl(s.sourceIds, itemsById) }))
    )
  ).join("\n");
  const inboxHtml = (
    await Promise.all(
      edition.page2.inbox.map((s) => storyHtml(s, { qr: firstUrl(s.sourceIds, itemsById) }))
    )
  ).join("\n");
  const feedsHtml = (
    await Promise.all(
      edition.page3.feeds.map((s) => storyHtml(s, { qr: firstUrl(s.sourceIds, itemsById) }))
    )
  ).join("\n");
  const deepDiveHtml = await storyHtml(edition.page4.deepDive, {
    qr: firstUrl(edition.page4.deepDive.sourceIds, itemsById),
  });
  const worthWatchingHtml = (
    await Promise.all(edition.page4.worthWatching.map((s) => storyHtml(s)))
  ).join("\n");

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>${escapeHtml(reader.name)} — ${issueDate}</title>
<style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  body {
    font-family: Georgia, "Times New Roman", serif;
    font-size: 9.5pt;
    line-height: 1.35;
    color: #111;
    margin: 0;
  }
  .page {
    width: 210mm;
    height: 297mm;
    padding: 8mm 8mm;
    overflow: hidden; /* deterministic fitting backstop, never an LLM re-render */
    page-break-after: always;
    position: relative;
  }
  .page:last-child { page-break-after: avoid; }
  .masthead {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    border-bottom: 3px double #111;
    padding-bottom: 3mm;
    margin-bottom: 4mm;
  }
  .masthead h1 { font-size: 20pt; margin: 0; letter-spacing: 0.5px; }
  .masthead .meta { font-size: 8pt; text-align: right; color: #333; }
  .columns { column-count: 2; column-gap: 6mm; }
  .columns.single { column-count: 1; }
  .story { break-inside: avoid; margin-bottom: 4mm; }
  .headline { font-size: 12pt; margin: 0 0 1.5mm 0; line-height: 1.2; }
  .page1 .lead .headline { font-size: 17pt; }
  .dek { font-style: italic; font-size: 9pt; color: #333; margin: 0 0 1.5mm 0; }
  .body { margin: 0; text-align: justify; }
  .qr { width: 12mm; height: 12mm; float: right; margin-left: 3mm; }
  .section-label {
    font-size: 8pt;
    text-transform: uppercase;
    letter-spacing: 1px;
    color: #555;
    border-bottom: 1px solid #999;
    margin-bottom: 2mm;
  }
  .fun-fact { font-size: 8.5pt; font-style: italic; border-top: 1px solid #999; padding-top: 2mm; margin-top: 4mm; }
  .feedback { position: absolute; bottom: 8mm; right: 8mm; text-align: center; font-size: 7pt; }
</style>
</head>
<body>

  <section class="page page1">
    <div class="masthead">
      <h1>The ${escapeHtml(reader.name.split(" ")[0])} Daily</h1>
      <div class="meta">${escapeHtml(reader.readerCode)}${edition.issueNumber ? ` &middot; Issue #${edition.issueNumber}` : ""} &middot; ${issueDate}</div>
    </div>
    <div class="columns single lead">${leadHtml}</div>
    <div class="columns">${briefsHtml}</div>
  </section>

  <section class="page page2">
    <div class="section-label">From your inbox</div>
    <div class="columns">${inboxHtml}</div>
  </section>

  <section class="page page3">
    <div class="section-label">Around the web</div>
    <div class="columns">${feedsHtml}</div>
  </section>

  <section class="page page4">
    <div class="section-label">Deep dive</div>
    <div class="columns single">${deepDiveHtml}</div>
    ${
      edition.page4.worthWatching.length > 0
        ? `<div class="section-label">Worth watching</div>
    <div class="columns">${worthWatchingHtml}</div>`
        : ""
    }
    <p class="fun-fact">${escapeHtml(edition.page4.funFact)}</p>
    <div class="feedback"><img class="qr" src="${feedbackQr}" alt="feedback QR" /><br/>Feedback</div>
  </section>

</body>
</html>`;
}
