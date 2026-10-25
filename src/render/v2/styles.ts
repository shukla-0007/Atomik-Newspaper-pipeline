import { fontFaceCss } from "./fonts.js";

// Design tokens + stylesheet for the Atomik News layout. Proportions come
// from measuring the Figma design (high-res export): side margins ~3.8% of
// page width, a 4-column grid split 1:2:1 in the main area and 2:1:1 in the
// bottom band, heavy rule under the masthead, hairline column rules.
//
// Page size: A4, per the brief (4 A4 pages folding from one A3 sheet). The
// Figma artboards are ~0.686 aspect, slightly narrower than A4's 0.707 —
// proportions scale; the printer's actual size is still an open decision.
//
// Print rules from the brief: body 9.5-10pt, margins >= 5mm, no bleed,
// legible in grayscale. The design's cream paper colour is shown in
// previews only; printed pages leave the page white so the paper stock
// provides the colour and no ink is spent tinting every page.

// One stylesheet for print and preview: previews add class "tint" to <html>
// for the cream paper colour, so the layout geometry is identical in both.
export function stylesheet(): string {
  return `
${fontFaceCss()}

html.tint { --paper: #f7f5ef; }
:root {
  --paper: #ffffff;
  --ink: #12100c;
  --ink-2: #3a372f;       /* deks, secondary text */
  --muted: #6b675e;       /* labels, source lines */
  --accent: #8c2f18;      /* kickers, stat labels */
  --rule: #b9b4a8;        /* hairlines */
  --placeholder: #57544b;
  --placeholder-text: #cfcac0;

  /* "Noto Sans Symbols 2" catches symbols the main faces lack. */
  --display: "Playfair Display", "Noto Sans Symbols 2", "Noto Sans Symbols", serif;
  --serif: "Source Serif 4", "Noto Sans Symbols 2", "Noto Sans Symbols", serif;
  --sans: "Inter", "Noto Sans Symbols 2", "Noto Sans Symbols", sans-serif;

  --page-w: 210mm;
  --page-h: 297mm;
  --margin-x: 8mm;
  --margin-top: 7mm;
  --margin-bottom: 6mm;
  --gutter: 2.6mm;        /* each side of a column rule */

  --body-size: 9.5pt;     /* brief: 9.5-10pt */
  --body-leading: 1.36;
  --small-size: 8.6pt;    /* rails, wire notes, in-brief */
  /* Body alignment. The Figma design is justified, but Chromium breaks lines
     greedily, and in ~45mm columns justified text opens wide gaps between
     words. Ragged right (with hyphenation) reads cleanly; set to justify to
     compare. */
  --body-align: left;
}

@page { size: A4; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--paper); }
body {
  color: var(--ink);
  font-family: var(--serif);
  font-size: var(--body-size);
  line-height: var(--body-leading);
  font-kerning: normal;
  font-variant-ligatures: common-ligatures;
  overflow-wrap: break-word; /* long URLs/handles wrap instead of pushing past a column */
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

.page {
  width: var(--page-w);
  height: var(--page-h);
  padding: var(--margin-top) var(--margin-x) var(--margin-bottom);
  overflow: hidden;
  position: relative;
  display: grid;
  grid-template-rows: auto auto auto minmax(0, 1fr) auto auto;
  break-after: page;
}
.page:last-child { break-after: auto; }

/* ---------- masthead ---------- */
.masthead {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: end;
  padding-bottom: 1.6mm;
  border-bottom: 1.6pt solid var(--ink);
}
.masthead .ear-left { justify-self: start; }
.masthead .tagline {
  border: 0.6pt solid var(--ink);
  padding: 1mm 2.2mm;
  font-size: 6.6pt;
  line-height: 1.25;
  text-align: center;
  max-width: 34mm;
  margin-bottom: 1.2mm;
}
.masthead h1 {
  font-family: var(--display);
  font-weight: 900;
  font-size: 44pt;
  line-height: 0.9;
  letter-spacing: -0.005em;
  margin: 0 4mm;
  white-space: nowrap;
}
.masthead .ear-right {
  justify-self: end;
  text-align: right;
  font-size: 6.4pt;
  line-height: 1.35;
  margin-bottom: 0.6mm;
}
.masthead .ear-right strong { font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }

.folio {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  font-size: 5.8pt;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 0.9mm 0;
  border-bottom: 0.8pt solid var(--ink);
}
.folio .date { text-align: center; }
.folio .slogan { text-align: right; }

/* ---------- labels ---------- */
.kicker, .label, .stat-label {
  font-family: var(--sans);
  font-weight: 700;
  font-size: 5.6pt;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  line-height: 1.3;
}
.kicker, .stat-label { color: var(--accent); }
.label {
  color: var(--ink);
  padding-bottom: 1.1mm;
  margin-bottom: 1.8mm;
  border-bottom: 0.4pt solid var(--rule);
}
.label.strong { border-bottom: 1.2pt solid var(--ink); }
.source {
  font-family: var(--sans);
  font-size: 5.3pt;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--muted);
  line-height: 1.35;
}


/* ---------- stories (shared) ---------- */
.headline { font-family: var(--display); font-weight: 700; line-height: 1.08; margin: 0.6mm 0 1mm; text-wrap: balance; letter-spacing: -0.003em; }
.dek { font-style: italic; color: var(--ink-2); line-height: 1.3; margin: 0 0 1.6mm; text-wrap: pretty; }
.body p, .card-body p, .lead-body p, .lead-cols p, .deep-body p { margin: 0 0 1.3mm; text-align: var(--body-align); text-wrap: pretty; }
.body p:last-child, .card-body p:last-child, .lead-body p:last-child, .lead-cols p:last-child, .deep-body p:last-child { margin-bottom: 0; }

/* Pictures: a fixed 3:2 frame (5:2 for the deep dive), cropped to fit, the crop
   a little above centre where faces and subjects usually are. Colour (user
   decision, 2026-09-30); every picture credited. */
.figure { margin: 0 0 1.4mm; break-inside: avoid; }
.figure .img { width: 100%; aspect-ratio: 3 / 2; overflow: hidden; background: var(--placeholder); display: flex; align-items: center; justify-content: center; }
.figure .img img { width: 100%; height: 100%; object-fit: cover; object-position: 50% 35%; display: block; }
.figure .img .ph { font-family: var(--sans); font-size: 5pt; letter-spacing: 0.12em; color: var(--placeholder-text); text-transform: uppercase; }
.figure figcaption { font-style: italic; font-size: 6.3pt; line-height: 1.3; color: var(--muted); margin-top: 0.4mm; }
.figure .credit { display: block; font-family: var(--sans); font-style: normal; font-size: 4.8pt; letter-spacing: 0.06em; text-transform: uppercase; text-align: right; color: var(--muted); }

.wire-item { padding: 0 0 1.4mm; margin-bottom: 1.6mm; border-bottom: 0.4pt solid var(--rule); }
.wire-item:last-child { border-bottom: 0; }
.wire-name { font-family: var(--sans); font-weight: 700; font-size: 7.4pt; line-height: 1.2; }
.wire-meta { font-family: var(--sans); font-size: 5.2pt; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); margin: 0.2mm 0 0.5mm; }
.wire-note { font-size: var(--small-size); line-height: 1.32; }
.brief-item { font-size: var(--small-size); line-height: 1.34; margin: 0 0 1.6mm; text-wrap: pretty; }
.brief-item b { font-weight: 700; }
.qr { flex: none; width: 11mm; height: 11mm; }
.qr svg { width: 100%; height: 100%; display: block; }

/* ---------- the picture-card layout (all four pages) ---------- */
.page.cards-page { display: flex; flex-direction: column; }
.cards-main { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: 3fr 1fr; margin: 2.4mm 0 2.2mm; }
.col { display: flex; flex-direction: column; min-height: 0; overflow: hidden; gap: 2.4mm; }
.col-main { padding-right: calc(var(--gutter) * 2); }
.col-rail { padding-left: calc(var(--gutter) * 2); border-left: 0.4pt solid var(--rule); gap: 0; }
.col > * { flex: none; }

/* Leads: the picture two columns wide, the text beside it (the picture sets the
   height); without a picture, the text in three balanced columns. */
.lead-block .headline { font-weight: 800; letter-spacing: -0.01em; margin: 0.6mm 0 1.8mm; }
.lead-front .headline { font-size: 25pt; line-height: 1.0; }
.lead-section .headline { font-size: 20pt; line-height: 1.02; }
.lead-block .dek { font-size: 9.4pt; }
.lead-row { display: grid; grid-template-columns: 2fr 1fr; column-gap: calc(var(--gutter) * 2); }
.lead-row .figure { margin: 0; }
.lead-text { position: relative; min-height: 0; border-left: 0.4pt solid var(--rule); margin-left: calc(var(--gutter) * -1); }
.lead-inner { position: absolute; inset: 0 0 0 var(--gutter); display: flex; flex-direction: column; }
.lead-body { flex: 1 1 auto; min-height: 0; overflow: hidden; }
.lead-inner .source { margin-top: 1mm; }
.lead-cols { column-count: 3; column-gap: calc(var(--gutter) * 2); column-rule: 0.4pt solid var(--rule); column-fill: balance; max-height: 78mm; overflow: hidden; }
.lead-block.text-only > .source { margin-top: 1.2mm; }

/* Card rows: as tall as the tallest card; a card's source line sits at its foot. */
.card-row { display: grid; column-gap: calc(var(--gutter) * 2); border-top: 0.8pt solid var(--ink); padding-top: 2mm; }
.card-row > .card + .card { border-left: 0.4pt solid var(--rule); padding-left: calc(var(--gutter) * 2); margin-left: calc(var(--gutter) * -2); }
.card { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
.card .kicker { margin-top: 0.4mm; }
.card .headline { font-size: 10.5pt; line-height: 1.1; margin: 0.4mm 0 1mm; text-wrap: pretty; }
.card-body { flex: none; max-height: 22mm; overflow: hidden; }
.card-body p { font-size: var(--small-size); line-height: 1.34; }
.card > .source { margin-top: auto; padding-top: 1mm; }
/* A row of one: the picture beside the text instead of page-wide. */
.card-row.single .card { display: grid; grid-template-columns: 1fr 2fr; column-gap: calc(var(--gutter) * 2); grid-auto-rows: min-content; }
.card-row.single .card-pic { grid-row: 1 / span 4; margin: 0; }
.card-row.single .card > :not(.card-pic) { grid-column: 2; }
.col-rail > .card { padding-bottom: 2mm; margin-bottom: 2.2mm; border-bottom: 0.4pt solid var(--rule); }
.col-rail > .card .card-body { max-height: 26mm; }
.col-rail > .label { margin-bottom: 1.6mm; }

/* What's left of a column: one-line headlines, trimmed from the bottom. */
.fill { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
/* The rule sits on the label, not the box, so an empty fill can shrink to nothing. */
.col-main > .fill > .label { border-top: 0.8pt solid var(--ink); padding-top: 1.6mm; }
.fill-list { flex: 1 1 auto; min-height: 0; overflow: hidden; }
.col-main .fill-list { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); column-gap: calc(var(--gutter) * 2); align-content: start; }
.col-rail > .fill { margin-top: 0.6mm; }

/* The deep dive: headline, a wide picture, text in three balanced columns that
   take the room the cards beneath leave. */
.deep { display: flex; flex-direction: column; min-height: 0; overflow: hidden; flex: 0 1 auto; }
.deep .headline { font-weight: 800; font-size: 22pt; line-height: 1.02; letter-spacing: -0.012em; margin: 0.6mm 0 1.8mm; }
.deep .dek { font-size: 9.4pt; }
.deep .deep-pic .img { aspect-ratio: 5 / 2; }
.deep-body { flex: 0 1 auto; min-height: 0; overflow: hidden; column-count: 3; column-gap: calc(var(--gutter) * 2); column-rule: 0.4pt solid var(--rule); column-fill: balance; }
.deep > .source { margin-top: 1.2mm; }

/* ---------- footer ---------- */
.page-footer {
  display: flex; justify-content: space-between; align-items: center;
  border-top: 0.8pt solid var(--ink);
  padding-top: 1mm;
  font-size: 6pt; color: var(--ink-2);
}
/* The edition's links page: one QR per page, to that page's section. */
.page-footer .links { display: flex; align-items: center; gap: 2mm; font-family: var(--sans); font-size: 6.4pt; line-height: 1.3; letter-spacing: 0.02em; color: var(--ink-2); }
.page-footer .qr-links { width: 11mm; height: 11mm; }
/* An item's number on the links page, e.g. [7]. */
/* Bolder since 2026-10-25: readers didn't notice the numbers the footer refers to. */
.ref { font-family: var(--sans); font-size: 6.2pt; font-weight: 700; letter-spacing: 0.02em; color: var(--accent); white-space: nowrap; }


/* ---------- running head, quotes, back page ---------- */
.running-head {
  display: grid; grid-template-columns: 1fr auto 1fr; align-items: baseline;
  padding-bottom: 1.4mm; border-bottom: 1.6pt solid var(--ink);
}
.rh-title { font-family: var(--display); font-weight: 900; font-size: 15pt; line-height: 1; }
.rh-section { font-family: var(--sans); font-weight: 700; font-size: 6.4pt; letter-spacing: 0.16em; text-transform: uppercase; color: var(--accent); }
.rh-meta { justify-self: end; font-size: 5.8pt; letter-spacing: 0.08em; text-transform: uppercase; }
.section-intro { font-style: italic; font-size: 7.6pt; color: var(--ink-2); padding: 1.2mm 0; border-bottom: 0.4pt solid var(--rule); }
.pull-quote-box { margin: 0 0 3mm; padding: 1.6mm 0 2.4mm; border-top: 1.2pt solid var(--ink); border-bottom: 0.4pt solid var(--rule); }
.quote-mark { font-family: var(--display); font-weight: 900; font-size: 26pt; line-height: 0.8; color: var(--accent); }
.pull-quote { font-family: var(--display); font-style: italic; font-weight: 700; font-size: 12pt; line-height: 1.22; margin: 0.6mm 0 1.6mm; }
.brief-src { font-family: var(--sans); font-size: 5.6pt; letter-spacing: 0.04em; color: var(--muted); }
.fun-fact-box { border: 0.8pt solid var(--ink); padding: 2mm 2.4mm; margin-bottom: 3mm; }
.fun-fact-box p { font-size: var(--small-size); line-height: 1.34; margin: 1mm 0; }
.back-band { display: grid; grid-template-columns: 2fr 1fr; gap: calc(var(--gutter) * 2); align-items: center; border-top: 1.6pt solid var(--ink); padding: 2.6mm 0 2.4mm; }
.feedback-box { display: flex; gap: 3mm; align-items: center; border: 0.8pt solid var(--ink); padding: 2.4mm 3mm; }
.feedback-headline { font-family: var(--display); font-weight: 800; font-size: 12pt; }
.feedback-box p { font-size: 8pt; line-height: 1.3; margin: 0.8mm 0 0; }
.qr-lg { width: 16mm; height: 16mm; }
.colophon { text-align: center; }
.colophon-line { font-style: italic; font-size: 9pt; margin: 0 0 1mm; }
/* ---------- fit diagnostics (preview only) ---------- */
.overflowing { outline: 1.2pt dashed #d0021b; outline-offset: -1pt; }
`;
}
