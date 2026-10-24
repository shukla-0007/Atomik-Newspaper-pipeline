import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import type { Reader, SourceItem } from "../types/index.js";
import { LayoutEngine } from "../render/v2/render.js";
import { resolveImages, samePicture, type PrintImage } from "../lib/images.js";
import { stylesheet } from "../render/v2/styles.js";
import { mastheadHtml, pageFooter } from "../render/v2/front.js";
import type { FrontPage } from "../render/v2/types.js";
import { escapeHtml, prose } from "../render/v2/text.js";
import { BRAND, masthead, sourceLineFor } from "../render/v2/brand.js";
import { clampHeadline, headlineFor, printableText } from "../editorial/paperMock.js";
import { keywordsFrom, matchesAny } from "../lib/text.js";

// A MOCK, not the production renderer (user request, 2026-10-01: "at least
// 5-8 pictures on each page … the stories we do take should strictly have
// pictures"; user chose "free mock first"). All four pages as fixed picture
// cards: every story is a block that never splits across columns (picture at
// 3:2, kicker, headline, text trimmed at sentence ends to fill its card);
// stories without a picture are one-line headlines in the side column. Text is
// each source's own words (no AI). Free: no API calls (pictures are downloaded).
//
//   npx tsx src/design/mockCards.ts data/raw/2026-09-30-R000.json data/readers/R000.json

const [rawFile, readerFile, skipArg] = process.argv.slice(2);
if (!rawFile || !readerFile) {
  console.error("usage: npx tsx src/design/mockCards.ts <raw items.json> <reader.json> [skip ids,comma,separated]");
  process.exit(1);
}
const items: SourceItem[] = JSON.parse(await readFile(rawFile, "utf-8"));
const reader: Reader = JSON.parse(await readFile(readerFile, "utf-8"));
const skip = new Set((skipArg ?? "").split(",").filter(Boolean)); // pictures judged unfit by eye
const OUT = path.resolve("data/design-preview/cards");
await mkdir(OUT, { recursive: true });

const engine = await LayoutEngine.open();
const { images } = await resolveImages(items, engine);
await engine.close();

// ---------- choosing stories: pictured only ----------
const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
const interests = keywordsFrom(reader.interests);
const score = (i: SourceItem) => (matchesAny(`${i.title ?? ""} ${i.text}`, interests) ? 1 : 0);
const ranked = [...items].sort((a, b) => score(b) - score(a) || Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
const usedItems = new Set<string>();
const usedPics: PrintImage[] = [];
const picOf = (i: SourceItem) => {
  const img = images.get(i.id);
  return img && !skip.has(i.id) && !usedPics.some((u) => samePicture(u.fingerprint, img.fingerprint)) ? img : undefined;
};
function pick(pool: SourceItem[], n: number, minWords: number, prefer?: (i: SourceItem) => number): SourceItem[] {
  const out: SourceItem[] = [];
  const order = prefer ? [...pool].sort((a, b) => prefer(b) - prefer(a)) : pool;
  for (const i of order) {
    if (out.length >= n) break;
    if (usedItems.has(i.id) || words(printableText(i.text)) < minWords) continue;
    const img = picOf(i);
    if (!img) continue;
    usedItems.add(i.id);
    usedPics.push(img);
    out.push(i);
  }
  return out;
}
const textOnly = (pool: SourceItem[], n: number) => {
  const out = pool.filter((i) => !usedItems.has(i.id) && words(printableText(i.text)) >= 4).slice(0, n);
  out.forEach((i) => usedItems.add(i.id));
  return out;
};
// Deals and promo pieces are never stories (the writer's rule too).
const web = ranked.filter((i) => (i.source === "rss" || i.source === "youtube") && !/promo code|coupon|% off|deals? (of|on|for)\b/i.test(i.title ?? ""));
const x = ranked.filter((i) => i.source === "x");

const deep = pick(web, 1, 150, (i) => words(i.text))[0];
const frontLead = pick(web, 1, 60)[0];
const frontRail = pick(x, 3, 15);
const frontRow = pick(web, 3, 20);
const frontRow2 = pick(web, 3, 20);
const inBrief = textOnly(web, 12);
const frontRailHits = textOnly(x, 6);
const p2Lead = pick(x, 1, 40, (i) => Math.min(words(i.text), 120))[0];
// Page 2: X posts with a usable picture first; tonight there are only a few,
// so the rest of the cards are pictured web stories (see the note to the user).
const p2X = pick(x, 6, 12);
const p2Cards = [...p2X, ...pick(web, 6 - p2X.length, 12)];
const p2Hits = textOnly(x, 16);
const p2Briefs = textOnly(x, 10);
const p3Lead = pick(web, 1, 60)[0];
const p3Cards = pick(web, 6, 20);
const p3Hits = textOnly(web, 16);
const p3Briefs = textOnly(web, 10);
const p4Cards = pick(web, 3, 20);
const p4Rail = pick(web, 2, 20);
const more = textOnly(web, 20);

// ---------- markup ----------
// Sentences as spans, so the page script can trim from the end.
const body = (i: SourceItem) => {
  const seg = new Intl.Segmenter("en", { granularity: "sentence" });
  const ss = [...seg.segment(printableText(i.text))].map((s) => s.segment.trim()).filter(Boolean);
  return `<p>${ss.map((s) => `<span class="s">${prose(s)} </span>`).join("")}</p>`;
};
const kicker = (i: SourceItem) => (i.source === "x" ? `X · ${i.author}` : i.publication ?? "Web");
const head = (i: SourceItem, max = 80) => {
  const h = headlineFor(i);
  const c = h.length > max ? clampHeadline(h) : h;
  return c.length > max ? `${c.slice(0, c.lastIndexOf(" ", max - 1)).replace(/[,;:—–-]+$/, "")}…` : c;
};
const picture = (i: SourceItem, cls = "") => {
  const img = images.get(i.id)!;
  return `<figure class="m-pic ${cls}"><div class="frame"><img src="${img.src}" alt=""></div><figcaption>Image: ${escapeHtml(img.credit)}</figcaption></figure>`;
};
const src = (i: SourceItem) => `<div class="source">${escapeHtml(sourceLineFor(i).label)}</div>`;
const card = (i: SourceItem) => `<article class="m-card">
  ${picture(i)}
  <div class="kicker">${escapeHtml(kicker(i))}</div>
  <h3 class="headline">${escapeHtml(head(i, 72))}</h3>
  <div class="m-body" data-trim>${body(i)}</div>
  ${src(i)}
</article>`;
const lead = (i: SourceItem, size: "front" | "section") => `<article class="m-lead m-lead-${size}">
  <div class="kicker">${escapeHtml(kicker(i))}</div>
  <h2 class="headline">${escapeHtml(head(i, 90))}</h2>
  <div class="m-lead-row">
    ${picture(i)}
    <div class="m-lead-text"><div class="m-lead-inner"><div class="m-body" data-trim>${body(i)}</div>${src(i)}</div></div>
  </div>
</article>`;
const row = (cards: SourceItem[], optional = false) =>
  cards.length ? `<div class="m-row"${optional ? " data-optional" : ""} style="grid-template-columns:repeat(${cards.length},minmax(0,1fr))">${cards.map(card).join("")}</div>` : "";
const hits = (list: SourceItem[]) =>
  `<div class="m-hits" data-trim-list>${list.map((i) => `<div class="brief-item">${escapeHtml(head(i, 90))} <span class="m-by">— ${escapeHtml(i.source === "x" ? i.author : i.publication ?? i.author)}</span></div>`).join("")}</div>`;

const date = "2026-10-01";
const front = { masthead: masthead({ readerName: "Subah Wadhwani", date, sourceCount: usedItems.size }) } as FrontPage;
const runningHead = (section: string, n: number) => `<header class="running-head">
  <span class="rh-title">${escapeHtml(front.masthead.title)}</span>
  <span class="rh-section">${escapeHtml(section)}</span>
  <span class="rh-meta">${escapeHtml(front.masthead.dateLabel)} · Page ${n}</span>
</header>`;
const footer = (n: number) => pageFooter(BRAND.footer, n);

const page1 = `<section class="page m-page">
  ${mastheadHtml(front)}
  <main class="m-main m-front">
    <div class="m-left">
      ${frontLead ? lead(frontLead, "front") : ""}
      ${row(frontRow)}
      ${row(frontRow2, true)}
      <div class="m-fill"><div class="label">In brief</div>${hits(inBrief)}</div>
    </div>
    <aside class="m-rail"><div class="label">Today in your feed</div>${frontRail.map(card).join("")}<div class="m-fill"><div class="label">Also in your feed</div>${hits(frontRailHits)}</div></aside>
  </main>
  ${await footer(1)}
</section>`;

const sectionPage = async (n: number, label: string, intro: string, l: SourceItem | undefined, cards: SourceItem[], hitList: SourceItem[], briefs: SourceItem[]) => `<section class="page m-page">
  ${runningHead(label, n)}
  <div class="section-intro">${escapeHtml(intro)}</div>
  <main class="m-main">
    <div class="m-left">
      ${l ? lead(l, "section") : ""}
      ${row(cards.slice(0, 3))}
      ${row(cards.slice(3, 6), true)}
      <div class="m-fill"><div class="label">In brief</div>${hits(briefs)}</div>
    </div>
    <aside class="m-rail"><div class="label">Quick hits</div>${hits(hitList)}</aside>
  </main>
  ${await footer(n)}
</section>`;

const page4 = `<section class="page m-page">
  ${runningHead("Deep dive", 4)}
  <main class="m-main">
    <div class="m-left">
      ${deep ? `<article class="m-deep">
        <div class="kicker">Deep dive · ${escapeHtml(kicker(deep))}</div>
        <h2 class="headline">${escapeHtml(head(deep, 100))}</h2>
        ${picture(deep, "m-deep-pic")}
        <div class="m-deep-body" data-trim>${body(deep)}</div>
        ${src(deep)}
      </article>` : ""}
      ${row(p4Cards)}
    </div>
    <aside class="m-rail">
      <div class="label">Worth a look</div>${p4Rail.map(card).join("")}
      <div class="label m-more-label">More from this week</div>${hits(more)}
    </aside>
  </main>
  <div class="m-back-band">
    <div class="feedback-box"><div><div class="feedback-headline">Tell us what you think</div><p>Your feedback shapes next week's edition.</p></div></div>
    <div class="colophon"><p class="colophon-line">${escapeHtml(BRAND.colophon)}</p></div>
  </div>
  ${await footer(4)}
</section>`;

const css = `
.m-page { display: flex; flex-direction: column; }
.m-main { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: 3fr 1fr; column-gap: calc(var(--gutter) * 2); margin-top: 2.4mm; }
.m-left { display: flex; flex-direction: column; min-height: 0; gap: 2.6mm; padding-right: calc(var(--gutter) * 2); border-right: 0.4pt solid var(--rule); margin-right: calc(var(--gutter) * -2); }
.m-rail { display: flex; flex-direction: column; min-height: 0; overflow: hidden; padding-left: calc(var(--gutter) * 2); }
.m-rail .label { margin-bottom: 1.6mm; }
.m-row { flex: 0 0 auto; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); column-gap: calc(var(--gutter) * 2); border-top: 0.8pt solid var(--ink); padding-top: 2mm; }
.m-row > * + * { border-left: 0.4pt solid var(--rule); padding-left: calc(var(--gutter) * 2); margin-left: calc(var(--gutter) * -2); }
.m-card { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
.m-card .m-body { flex: none; max-height: 22mm; }
.m-card .source { margin-top: auto; padding-top: 1mm; }
.m-rail > .m-card { padding-bottom: 2mm; margin-bottom: 2.2mm; border-bottom: 0.4pt solid var(--rule); }
.m-rail > .m-card .m-body { max-height: 26mm; }
.m-fill { flex: 1 1 auto; min-height: 0; overflow: hidden; display: flex; flex-direction: column; border-top: 0.8pt solid var(--ink); padding-top: 1.6mm; }
.m-rail .m-fill { border-top: 0; padding-top: 0; }
.m-left .m-fill .m-hits { display: grid; grid-template-columns: repeat(3, 1fr); column-gap: 5mm; align-content: start; }
.m-card .headline { font-size: 10.5pt; line-height: 1.1; margin: 0.6mm 0 1mm; }
.m-card .m-body { font-size: var(--small-size); line-height: 1.34; }
.m-body, .m-deep-body { flex: 1 1 auto; min-height: 0; overflow: hidden; }
.m-body p, .m-deep-body p { margin: 0; text-wrap: pretty; hyphens: auto; }
.m-lead .source { margin-top: 1mm; }
.m-pic { margin: 0 0 1.4mm; }
.m-pic .frame { aspect-ratio: 3 / 2; overflow: hidden; background: var(--placeholder); }
.m-pic img { width: 100%; height: 100%; object-fit: cover; object-position: 50% 35%; display: block; }
.m-pic figcaption { font-family: var(--sans); font-size: 4.8pt; letter-spacing: 0.06em; text-transform: uppercase; text-align: right; color: var(--muted); margin-top: 0.4mm; }
.m-lead .headline { font-weight: 800; letter-spacing: -0.01em; margin: 0.6mm 0 2mm; }
.m-lead-front .headline { font-size: 25pt; line-height: 1.0; }
.m-lead-section .headline { font-size: 20pt; line-height: 1.02; }
.m-lead-row { display: grid; grid-template-columns: 2fr 1fr; column-gap: calc(var(--gutter) * 2); }
.m-lead-row .m-pic { margin: 0; }
.m-lead-text { min-height: 0; border-left: 0.4pt solid var(--rule); padding-left: calc(var(--gutter) * 2); margin-left: calc(var(--gutter) * -2); }
.m-lead-text .m-body { font-size: var(--body-size); line-height: var(--body-leading); }
.m-lead-text { position: relative; }
.m-lead-inner { position: absolute; inset: 0 0 0 calc(var(--gutter) * 2); display: flex; flex-direction: column; } /* the picture sets the row's height */
.m-hits { flex: 1 1 auto; min-height: 0; overflow: hidden; }
.m-by { font-family: var(--sans); font-size: 6pt; color: var(--muted); }
.m-deep { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: 2fr 1fr; grid-template-areas: "k k" "h h" "p t" "b b" "s s"; column-gap: calc(var(--gutter) * 2); grid-template-rows: auto auto auto minmax(0, 1fr) auto; }
.m-deep .kicker { grid-area: k; } .m-deep .headline { grid-area: h; font-size: 22pt; font-weight: 800; line-height: 1.02; margin: 0.6mm 0 2mm; }
.m-deep .m-deep-pic { grid-area: p; }
.m-deep-body { grid-area: t / t / b / b; column-count: 3; column-gap: calc(var(--gutter) * 2); column-rule: 0.4pt solid var(--rule); column-fill: balance; }
.m-deep > .source { grid-area: s; margin-top: 1mm; }

.m-more-label { margin-top: 3mm; border-top: 0.8pt solid var(--ink); padding-top: 1.6mm; }
.m-rail > .m-card { flex: 0 0 auto; max-height: 92mm; }
.m-back-band { display: grid; grid-template-columns: 3fr 2fr; gap: 5mm; align-items: center; border-top: 1.2pt solid var(--ink); padding: 2.4mm 0; margin-top: 2.4mm; }
`;

// The deep dive's text sits beside the picture (column 3) and then runs in
// three columns beneath it: a float would stay inside one column, so the
// picture is a grid cell and the text flows around it as a 3-column block
// whose first column starts below the picture. Simplest honest version for a
// mock: picture + headline row, then the 3-column body beneath.
const html = `<!doctype html><html class="tint"><head><meta charset="utf-8"><style>${stylesheet()}${css}
.m-deep { grid-template-areas: "k k" "h h" "p p" "b b" "s s"; grid-template-columns: 1fr; }
.m-deep .m-deep-pic .frame { aspect-ratio: 5 / 2; }
.m-deep-body { grid-area: b; }
</style></head><body>
${page1}
${await sectionPage(2, "From your X feed", "Posts from the accounts you follow · last 24 hours", p2Lead, p2Cards, p2Hits, p2Briefs)}
${await sectionPage(3, "Around the web", "From the sites you read · last 24 hours", p3Lead, p3Cards, p3Hits, p3Briefs)}
${page4}
</body></html>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 1400 }, deviceScaleFactor: 2 });
  page.on("console", (m) => process.env.MOCK_DEBUG && console.log("page:", m.text()));
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  // Trim: whole sentences from the end of each text block until it fits; a
  // block never below one sentence (then cut at a word, "…"). Lists lose items
  // from the bottom.
  // Passed as text: the TypeScript runner's helpers don't exist in the page.
  const report = (await page.evaluate(`(() => {
    const over = (el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    let cut = 0;
    for (const el of Array.from(document.querySelectorAll("[data-trim]"))) {
      let spans = el.querySelectorAll(".s");
      let removed = null;
      while (over(el) && spans.length > 1) {
        removed = spans[spans.length - 1];
        removed.remove();
        cut++;
        spans = el.querySelectorAll(".s");
      }
      // Mock only: the space a long last sentence leaves is filled with its
      // opening words and "…" (the writer sizes real text to the space).
      if (removed) {
        el.querySelector("p").appendChild(removed);
        const w = removed.textContent.trim().split(" ");
        while (over(el) && w.length > 5) { w.pop(); removed.textContent = w.join(" ").replace(/[,;:—–-]+$/, "") + "\u2026 "; }
        if (over(el)) removed.remove();
      }
      // A single sentence too long for its block: cut at a word, "…".
      const only = el.querySelectorAll(".s");
      if (over(el) && only.length === 1) {
        const w = only[0].textContent.trim().split(" ");
        while (over(el) && w.length > 5) { w.pop(); only[0].textContent = w.join(" ").replace(/[,;:—–-]+$/, "") + "\u2026 "; }
      }
    }
    console.log(JSON.stringify(Array.from(document.querySelectorAll(".m-left")).map((c) => [c.clientHeight, c.scrollHeight, Array.from(c.children).map((k) => k.className + ":" + Math.round(k.getBoundingClientRect().height))])));
    for (const col of document.querySelectorAll(".m-left")) {
      let opt = col.querySelectorAll("[data-optional]");
      while (col.scrollHeight > col.clientHeight + 1 && opt.length) { opt[opt.length - 1].remove(); opt = col.querySelectorAll("[data-optional]"); }
    }
    for (const el of Array.from(document.querySelectorAll("[data-trim-list]"))) while (over(el) && el.lastElementChild) el.lastElementChild.remove();
    for (const f of Array.from(document.querySelectorAll(".m-fill"))) if (!f.querySelector(".brief-item")) f.remove();
    const spare = Array.from(document.querySelectorAll(".m-card .m-body")).map((b) => {
      const last = b.querySelector("p")?.getBoundingClientRect();
      const v = last ? Math.round((b.getBoundingClientRect().bottom - last.bottom) / 3.78) : 0;
      if (v < -3) console.log("clipped:", b.closest(".page").querySelector(".rh-section, h1").textContent, "|", b.parentElement.querySelector(".headline").textContent, b.scrollHeight, b.clientHeight, getComputedStyle(b).maxHeight);
      return v;
    });
    return { cut, pictures: document.querySelectorAll(".m-pic").length, perPage: Array.from(document.querySelectorAll(".page")).map((p) => p.querySelectorAll(".m-pic").length), cardSpareMm: spare };
  })()`)) as { cut: number; pictures: number; perPage: number[]; cardSpareMm: number[] };
  console.log(`pictures: ${report.pictures} (per page ${report.perPage.join(" / ")}); sentences trimmed: ${report.cut}`);
  console.log(`card text space left (mm): ${report.cardSpareMm.join(" ")}`);
  const pages = page.locator(".page");
  for (let n = 0; n < 4; n++) await pages.nth(n).screenshot({ path: path.join(OUT, `page-${n + 1}.png`) });
  await page.evaluate(() => document.documentElement.classList.remove("tint"));
  await page.pdf({ path: path.join(OUT, "mock-cards.pdf"), preferCSSPageSize: true, printBackground: true });
  await writeFile(path.join(OUT, "stories.json"), JSON.stringify({ frontLead: frontLead?.id, deep: deep?.id, cards: [...frontRail, ...frontRow, ...p2Cards, ...p3Cards, ...p4Cards, ...p4Rail].map((i) => ({ id: i.id, headline: head(i), credit: images.get(i.id)?.credit })) }, null, 2));
  console.log(`mock: ${path.relative(process.cwd(), OUT)}/mock-cards.pdf and page-1..4.png`);
} finally {
  await browser.close();
}
