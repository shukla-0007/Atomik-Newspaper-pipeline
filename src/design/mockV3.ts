import { mkdir, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium } from "playwright";
import type { SourceItem } from "../types/index.js";
import type { Paper, StoryBlock, WireItem, BriefItem } from "../render/v2/types.js";
import { LayoutEngine } from "../render/v2/render.js";
import { resolveImages, type PrintImage } from "../lib/images.js";
import { qrSvg } from "../render/v2/front.js";
import { escapeHtml, prose } from "../render/v2/text.js";

// A MOCK, not the production renderer (user request, 2026-10-01: "show me a
// mock first"). Page 1 of a saved edition, set in the style of the Figma
// board's "Atomik News — Sept 26 issue (Inter, 4-col + chimneys)" frame:
// Inter throughout, heavy tight headlines, grey "chimney" side columns, a
// stats row and a picture on most stories — at the frame's Berliner
// proportions (315 x 470 mm). Content comes from the saved paper; stories for
// the picture-led bottom row are taken from pages 2-3 when they have a
// print-quality picture. Free: no API calls (pictures are downloaded).
//
//   npx tsx src/design/mockV3.ts data/output/2026-10-01-R000-paper.json data/raw/2026-09-30-R000.json

const [paperFile, rawFile] = process.argv.slice(2);
if (!paperFile || !rawFile) {
  console.error("usage: npx tsx src/design/mockV3.ts <paper.json> <raw items.json>");
  process.exit(1);
}
const paper = JSON.parse(await readFile(paperFile, "utf-8")) as Paper;
const raw = JSON.parse(await readFile(rawFile, "utf-8"));
const items: SourceItem[] = Array.isArray(raw) ? raw : raw.items;

const require = createRequire(import.meta.url);
function interCss(): string {
  const dir = path.dirname(require.resolve("@fontsource/inter/package.json"));
  const out: string[] = [];
  for (const w of [400, 500, 600, 700, 800, 900]) {
    const css = readFileSync(path.join(dir, `${w}.css`), "utf-8");
    for (const block of css.match(/@font-face\s*{[^}]*}/g) ?? []) {
      const file = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(block)?.[1];
      if (!file || !/-latin(-ext)?-\d+-/.test(file)) continue;
      const data = readFileSync(path.join(dir, "files", file)).toString("base64");
      out.push(block.replace(/src:[^;]+;/, `src: url(data:font/woff2;base64,${data}) format("woff2");`).replace(/font-display:[^;]+;/, "font-display: block;"));
    }
  }
  return out.join("\n");
}

const engine = await LayoutEngine.open();
const { images } = await resolveImages(items, engine);
await engine.close();
console.log(`pictures available: ${images.size}`);

const used = new Set<string>();
const pictureFor = (s: { sourceIds?: string[] } | undefined): PrintImage | undefined => {
  for (const id of s?.sourceIds ?? []) {
    const img = images.get(id);
    if (img && !used.has(img.sourceUrl)) return img;
  }
  return undefined;
};
const take = (s: { sourceIds?: string[] } | undefined) => {
  const img = pictureFor(s);
  if (img) used.add(img.sourceUrl);
  return img;
};
const pic = (img: PrintImage | undefined, cls: string, alt: string) =>
  img ? `<figure class="pic ${cls}"><div class="frame"><img src="${img.src}" alt="${escapeHtml(alt)}"></div><figcaption>Image: ${escapeHtml(img.credit)}</figcaption></figure>` : "";
const paras = (ps: string[]) => ps.map((p) => `<p>${prose(p)}</p>`).join("");
const src = (s: StoryBlock) => (s.source?.label ? `<div class="src">${escapeHtml(s.source.label)}</div>` : "");
const kicker = (k?: string) => (k ? `<div class="kicker">${escapeHtml(k)}</div>` : "");

const f = paper.front;
// The lead and the anchor keep their places; the second centre story and the
// picture row are the best-pictured stories from inside.
const lead = f.lead;
const leadImg = take(lead);
const inside = [...paper.page2.stories, paper.page3.lead, ...paper.page3.stories, paper.page2.lead];
const withPicture = inside.filter((s) => pictureFor(s));
const second = withPicture.find((s) => /meta/i.test(s.headline)) ?? withPicture[0];
const secondImg = take(second);
const anchor = f.anchor;
const anchorImg = take(anchor);
// Only as many pictures are taken as are printed (each is used once).
const row: { s: StoryBlock; img: PrintImage }[] = [];
for (const s of withPicture) {
  if (row.length === 4) break;
  if (s === second) continue;
  const img = take(s);
  if (img) row.push({ s, img });
}

const feed = f.feed;
const feedImgs = feed.map((s) => take(s));

const wireItem = (w: WireItem) =>
  `<div class="c-item"><h4>${escapeHtml(w.company)}${w.amount ? ` raises ${escapeHtml(w.amount)}` : ""}</h4><p>${prose(w.note)}</p><div class="src">${escapeHtml([w.source, w.meta].filter(Boolean).join(" · "))}</div></div>`;
const briefItem = (b: BriefItem) => `<div class="c-item brief"><p><b>${escapeHtml(b.lead)}</b> ${prose(b.text)}</p>${b.source ? `<div class="src">${escapeHtml(b.source)}</div>` : ""}</div>`;
const feedItem = (s: StoryBlock, img?: PrintImage) => `<div class="c-item"><h4>${escapeHtml(s.headline)}</h4>${pic(img, "small", s.headline)}${paras(s.paragraphs)}${src(s)}</div>`;

const stories = 2 + row.length + (anchor ? 1 : 0) + feed.length ;
const topics = [lead.kicker, second?.kicker, anchor?.kicker].filter(Boolean).map((k) => k!.toUpperCase()).filter((k, i, a) => a.indexOf(k) === i).slice(0, 3).join(" · ");
const qr = f.masthead.linksUrl ? await qrSvg(f.masthead.linksUrl) : "";
const houseQr = await qrSvg("https://atomikgrowth.com");

const css = `${interCss()}
@page { size: 315mm 470mm; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; background: #fafaf8; }
body { font-family: Inter, sans-serif; color: #121212; font-size: 8.2pt; line-height: 1.5; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.page { width: 315mm; height: 470mm; padding: 11mm 12mm 9mm; display: flex; flex-direction: column; overflow: hidden; }
.head { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; }
.meta { font-size: 6.2pt; letter-spacing: .06em; text-transform: uppercase; color: #6b6b6b; line-height: 1.6; }
.meta.r { text-align: right; }
.mast { font-weight: 900; font-size: 56pt; letter-spacing: -.045em; line-height: 1; padding: 0 6mm; }
.dateline { display: grid; grid-template-columns: 1fr auto 1fr; margin-top: 4mm; padding-bottom: 2mm; border-bottom: .5pt solid #cfcdc7; font-size: 6.4pt; font-weight: 700; letter-spacing: .09em; text-transform: uppercase; }
.dateline .topics { color: #b3261e; } .dateline .r { text-align: right; }
.stats { display: grid; grid-template-columns: repeat(4, 1fr); border-bottom: .5pt solid #cfcdc7; }
.stat { padding: 2.2mm 3mm 2.2mm 0; border-right: .5pt solid #cfcdc7; margin-right: 3mm; }
.stat:last-child { border-right: 0; }
.stat .l { font-size: 5.8pt; letter-spacing: .06em; text-transform: uppercase; color: #6b6b6b; }
.stat .v { font-weight: 800; font-size: 17pt; letter-spacing: -.02em; line-height: 1.15; }
.stat .n { font-size: 5.8pt; letter-spacing: .05em; text-transform: uppercase; color: #6b6b6b; }
.band { display: grid; grid-template-columns: 50mm 1fr 50mm; gap: 5mm; border-top: 1.4pt solid #121212; margin-top: 4mm; }
.chim { background: #f1f0ec; padding: 3mm 3.2mm; }
.chim .label, .label { font-size: 6.2pt; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; margin-bottom: 1.6mm; }
.chim .label.sub { color: #6b6b6b; font-weight: 500; margin-top: -1.2mm; }
.c-item { padding-bottom: 2.2mm; margin-bottom: 2.2mm; border-bottom: .5pt solid #d8d6d0; }
.c-item:last-child { border-bottom: 0; }
.c-item h4 { font-weight: 800; font-size: 9.6pt; line-height: 1.18; letter-spacing: -.015em; margin: 0 0 1mm; }
.c-item p { margin: 0 0 1mm; font-size: 7.4pt; line-height: 1.45; }
.c-item.brief p b { font-weight: 800; }
.section-rule { border-top: 1.4pt solid #121212; margin: 3mm 0 2.2mm; }
.src { font-size: 5.6pt; letter-spacing: .07em; text-transform: uppercase; color: #6b6b6b; margin-top: .8mm; }
.kicker { font-size: 6.2pt; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: #b3261e; margin-bottom: 1.2mm; }
.centre { padding-top: 3mm; }
.lead h1 { font-weight: 800; font-size: 31pt; line-height: 1.02; letter-spacing: -.04em; margin: 0 0 2.5mm; }
.lead .dek { font-size: 10.5pt; line-height: 1.4; color: #555; padding-bottom: 2.5mm; border-bottom: .5pt solid #cfcdc7; margin-bottom: 2.5mm; }
.pic { margin: 0 0 2mm; }
.pic .frame { background: #e8e6e1; border: .4pt solid #dcd9d2; overflow: hidden; }
.pic img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: 50% 35%; }
.pic figcaption { font-size: 6pt; color: #6b6b6b; margin-top: .9mm; }
.pic.hero .frame { height: 66mm; } .pic.side .frame { height: 40mm; } .pic.rowpic .frame { height: 30mm; } .pic.small .frame { height: 22mm; } .pic.anchor .frame { height: 38mm; }
.cols2 { column-count: 2; column-gap: 6mm; column-rule: .5pt solid #d8d6d0; text-align: justify; hyphens: auto; }
.cols2 p, .body p { margin: 0 0 1.6mm; }
.second { display: grid; grid-template-columns: 1.3fr 1fr; gap: 5mm; }
.second h2 { font-weight: 800; font-size: 19pt; line-height: 1.05; letter-spacing: -.03em; margin: 0 0 2mm; }
.body { text-align: justify; hyphens: auto; }
.row { display: grid; grid-template-columns: repeat(4, 1fr); border-top: 1.4pt solid #121212; margin-top: 4mm; padding-top: 3mm; }
.row .cell { padding: 0 3.5mm; border-right: .5pt solid #d8d6d0; }
.row .cell:first-child { padding-left: 0; } .row .cell:last-child { border-right: 0; padding-right: 0; }
.row h3 { font-weight: 800; font-size: 12.5pt; line-height: 1.1; letter-spacing: -.025em; margin: 0 0 2mm; }
.anchorband { display: grid; grid-template-columns: 1fr 64mm; gap: 6mm; border-top: 1.4pt solid #121212; margin-top: 3.5mm; padding-top: 3mm; flex: 1; }
.anchorband h2 { font-weight: 800; font-size: 23pt; line-height: 1.04; letter-spacing: -.035em; margin: 0 0 2.5mm; }
.anchorband .split { display: grid; grid-template-columns: 1fr 1.6fr; gap: 5mm; }
.ad { border: 1.4pt solid #121212; padding: 3.5mm; align-self: start; }
.ad .tag { font-size: 5.8pt; letter-spacing: .1em; text-transform: uppercase; color: #6b6b6b; }
.ad h3 { font-weight: 800; font-size: 15pt; line-height: 1.08; letter-spacing: -.03em; margin: 1.5mm 0 2mm; }
.ad p { font-size: 7.4pt; margin: 0 0 2.5mm; }
.ad .qrrow { display: flex; gap: 3mm; align-items: center; font-size: 7pt; font-weight: 700; }
.ad .qrrow svg { width: 13mm; height: 13mm; }
.ad .qrrow small { display: block; font-weight: 400; font-size: 5.6pt; letter-spacing: .06em; text-transform: uppercase; color: #6b6b6b; }
.foot { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; border-top: 1pt solid #121212; margin-top: 3mm; padding-top: 2mm; font-size: 6pt; letter-spacing: .08em; text-transform: uppercase; }
.foot .qr svg { width: 13mm; height: 13mm; display: block; }
.foot .r { text-align: right; }
`;

const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><section class="page">
<header class="head">
  <div class="meta">Personalised edition<br>Printed for ${escapeHtml(f.masthead.readerName)}<br>${stories} stories · ${f.masthead.sourceCount} sources</div>
  <div class="mast">${escapeHtml(f.masthead.title)}</div>
  <div class="meta r">${escapeHtml(f.masthead.volume)}${f.masthead.issueNumber ? ` · No. ${f.masthead.issueNumber}` : ""}<br>${escapeHtml(f.masthead.editionLabel)}<br>atomikgrowth.com</div>
</header>
<div class="dateline"><div>${escapeHtml(f.masthead.dateLabel)}</div><div class="topics">${escapeHtml(topics)}</div><div class="r">One copy, yours only</div></div>
<div class="stats">${f.stats.map((s) => `<div class="stat"><div class="l">${escapeHtml(s.label)}</div><div class="v">${escapeHtml(s.value)}</div><div class="n">${escapeHtml(s.note)}</div></div>`).join("")}</div>

<div class="band">
  <aside class="chim">
    <div class="label">The Wire</div>
    ${f.wire.slice(0, 3).map(wireItem).join("")}
    <div class="section-rule"></div>
    <div class="label">Today in your feed</div>
    ${feed.map((s, i) => feedItem(s, feedImgs[i])).join("")}
  </aside>
  <main class="centre">
    <article class="lead">
      ${kicker(lead.kicker ? `${lead.kicker} · The lead` : "The lead")}
      <h1>${escapeHtml(lead.headline)}</h1>
      ${lead.dek ? `<div class="dek">${escapeHtml(lead.dek)}</div>` : ""}
      ${pic(leadImg, "hero", lead.headline)}
      <div class="cols2">${paras(lead.paragraphs)}</div>
      ${src(lead)}
    </article>
    ${
      second
        ? `<div class="section-rule"></div><article class="second"><div>${kicker(second.kicker)}<h2>${escapeHtml(second.headline)}</h2><div class="body">${paras(second.paragraphs)}</div>${src(second)}</div><div>${pic(secondImg, "side", second.headline)}</div></article>`
        : ""
    }
  </main>
  <aside class="chim">
    <div class="label">From Atomik Growth</div><div class="label sub">Advertisement</div>
    <div class="ad" style="background:#fafaf8"><h3>Launch videos that refuse to not go viral</h3><p>1M, 3M or 5M guaranteed views on X and LinkedIn — ideation to distribution, handled end to end.</p><div class="qrrow">${houseQr}<div>atomikgrowth.com<small>Book a call</small></div></div></div>
    <div class="section-rule"></div>
    ${f.shortVersion ? `<div class="label">${escapeHtml(f.shortVersion.title)}</div>${f.shortVersion.items.map((x, i) => `<div class="c-item brief"><p><b>${i + 1}.</b> ${prose(x)}</p></div>`).join("")}<div class="section-rule"></div>` : ""}
    <div class="label">In brief</div>
    ${f.inBrief.map(briefItem).join("")}
  </aside>
</div>

<div class="row">${row
  .map(({ s, img }) => `<article class="cell">${kicker(s.kicker)}<h3>${escapeHtml(s.headline)}</h3>${pic(img, "rowpic", s.headline)}<div class="body">${paras(s.paragraphs)}</div>${src(s)}</article>`)
  .join("")}</div>

<div class="anchorband">
  ${
    anchor
      ? `<article>${kicker(anchor.kicker ? `${anchor.kicker} · The anchor` : "The anchor")}<h2>${escapeHtml(anchor.headline)}</h2><div class="split"><div>${pic(anchorImg, "anchor", anchor.headline)}</div><div><div class="cols2">${paras(anchor.paragraphs)}</div>${src(anchor)}</div></div></article>`
      : "<div></div>"
  }
  <aside class="ad"><div class="tag">Advertisement</div><h3>Your launch deserves more than a post at 9am.</h3><p>Atomik Growth plans, films and distributes the launch — and lines up the demos that follow.</p><div class="qrrow">${houseQr}<div>atomikgrowth.com<small>Launch virality · clipping</small></div></div></aside>
</div>

<footer class="foot"><div>Atomik News · curated from your X feed and the sites you read</div><div class="qr">${qr}</div><div class="r">Page 1</div></footer>
</section></body></html>`;

const out = path.resolve("data/design-preview/mock-v3");
await mkdir(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1190, height: 1776 }, deviceScaleFactor: 2 });
await page.setContent(html, { waitUntil: "load" });
await page.evaluate(() => document.fonts.ready);
// Anything past the page's bottom edge would be cut off in print: report it.
const overflow = await page.evaluate(() => {
  const pg = document.querySelector(".page")!;
  return Math.round(pg.scrollHeight - pg.clientHeight);
});
await page.locator(".page").screenshot({ path: path.join(out, "page-1.png") });
await page.pdf({ path: path.join(out, "page-1.pdf"), preferCSSPageSize: true, printBackground: true });
await browser.close();
console.log(`pictures on the page: ${used.size} · overflow: ${overflow}px`);
console.log(`wrote ${path.relative(process.cwd(), out)}/page-1.png and page-1.pdf`);
