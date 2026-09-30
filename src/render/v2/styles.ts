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

/* ---------- stat strip ---------- */
.stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  padding: 2mm 0 1.8mm;
  border-bottom: 0.4pt solid var(--rule);
}
.stat { padding: 0 var(--gutter); }
.stat:first-child { padding-left: 0; }
.stat + .stat { border-left: 0.4pt solid var(--rule); }
.stat-value { font-family: var(--display); font-weight: 800; font-size: 14pt; line-height: 1.05; margin: 0.4mm 0 0.2mm; }
.stat-note { font-family: var(--sans); font-size: 5pt; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }

/* ---------- banner (variant) ---------- */
.banner { padding: 2.4mm 0 2.2mm; border-bottom: 1.2pt solid var(--ink); }
.banner h2 {
  font-family: var(--display); font-weight: 800; font-size: 31pt; line-height: 1.0;
  letter-spacing: -0.012em; margin: 1mm 0 1.4mm; text-wrap: balance;
}
.banner .dek { font-size: 9.6pt; }

/* ---------- main grid ---------- */
.main {
  display: grid;
  grid-template-columns: 1fr 2fr 1fr;
  min-height: 0;
  padding-top: 2.2mm;
  padding-bottom: 2.2mm;
}
.main > * { min-height: 0; overflow: hidden; padding: 0 var(--gutter); }
.main > *:first-child { padding-left: 0; }
.main > *:last-child { padding-right: 0; }
.main > * + * { border-left: 0.4pt solid var(--rule); }
/* No VC wire (no sourced funding items tonight): the lead takes the wire's column
   rather than leaving it blank. */
.main.no-wire { grid-template-columns: 1fr 3fr; }
.main.no-wire.lead-first { grid-template-columns: 3fr 1fr; }
.main.no-wire .lead .body { column-count: 3; }

/* ---------- stories ---------- */
.headline { font-family: var(--display); font-weight: 700; line-height: 1.08; margin: 0.6mm 0 1mm; text-wrap: balance; letter-spacing: -0.003em; }
.dek { font-style: italic; color: var(--ink-2); line-height: 1.3; margin: 0 0 1.6mm; text-wrap: pretty; }
.body p { margin: 0 0 1.3mm; text-align: var(--body-align); text-wrap: pretty; }
.body p:last-child { margin-bottom: 0; }

.lead { display: flex; flex-direction: column; }
.lead .headline { font-weight: 800; font-size: 24.5pt; line-height: 1.0; letter-spacing: -0.012em; margin: 0.8mm 0 1.6mm; }
.lead .dek { font-size: 9.6pt; padding-bottom: 1.8mm; border-bottom: 0.4pt solid var(--rule); margin-bottom: 2mm; }
.lead .body {
  flex: 1 1 auto; min-height: 0;
  column-count: 2; column-gap: calc(var(--gutter) * 2); column-rule: 0.4pt solid var(--rule);
  column-fill: auto; overflow: hidden;
}
.lead .source-row, .anchor .source-row { display: flex; align-items: center; justify-content: space-between; gap: 2mm; margin-top: 1.6mm; }

.figure { margin: 0 0 1.8mm; break-inside: avoid; } /* a picture never splits from its credit across columns */
.figure .img { width: 100%; background: var(--placeholder); display: flex; align-items: center; justify-content: center; }
/* Colour photos (user decision, 2026-09-30), cropped to the slot; the crop sits
   a little above centre, where faces and subjects usually are. */
.figure .img { overflow: hidden; }
.figure .img img { width: 100%; height: 100%; object-fit: cover; object-position: 50% 35%; display: block; }
.figure .img .ph { font-family: var(--sans); font-size: 5pt; letter-spacing: 0.12em; color: var(--placeholder-text); text-transform: uppercase; }
.figure figcaption { font-style: italic; font-size: 6.3pt; line-height: 1.3; color: var(--muted); margin-top: 0.8mm; }
.figure .credit { display: block; font-family: var(--sans); font-style: normal; font-size: 4.8pt; letter-spacing: 0.06em; text-transform: uppercase; text-align: right; color: var(--muted); margin-top: 0.3mm; }
/* Image heights are fit-step knobs (set inline on .page by the fit step). */
.lead .figure .img { height: var(--lead-img, 44mm); }

.rail .item { padding-bottom: 2mm; margin-bottom: 2.2mm; border-bottom: 0.4pt solid var(--rule); }
.rail .item:last-child { border-bottom: 0; }
.rail .headline { font-size: 10pt; text-wrap: pretty; }
.rail .body p { font-size: var(--small-size); line-height: 1.33; }
.rail .figure .img { height: 21mm; }
.rail .source { margin-top: 1mm; }

.wire-item { padding: 0 0 1.6mm; margin-bottom: 1.8mm; border-bottom: 0.4pt solid var(--rule); }
.wire-item:last-child { border-bottom: 0; }
.wire-name { font-family: var(--sans); font-weight: 700; font-size: 7.4pt; line-height: 1.2; }
.wire-meta { font-family: var(--sans); font-size: 5.2pt; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); margin: 0.2mm 0 0.5mm; }
.wire-note { font-size: var(--small-size); line-height: 1.32; }

.brief-item { font-size: var(--small-size); line-height: 1.34; margin-bottom: 1.6mm; text-wrap: pretty; }
.brief-item b { font-weight: 700; }

/* ---------- bottom band ---------- */
.band { display: grid; border-top: 1.6pt solid var(--ink); padding: 2.4mm 0 2mm; min-height: 0; }
/* Fixed heights, from the measured design (band = ~27% of the page in the
   classic variant, ~17% in the banner variant), so a busy bottom band can
   never squeeze the main area — overflow stays inside its own module. */
.band-classic { grid-template-columns: 2fr 1fr 1fr; height: 76mm; }
.band-banner { grid-template-columns: 3fr 1fr; height: 50mm; }
.band > * { min-height: 0; overflow: hidden; padding: 0 var(--gutter); }
.band > *:first-child { padding-left: 0; }
.band > *:last-child { padding-right: 0; }
.band > .anchor + * { border-left: 0.4pt solid var(--rule); }
.band > .boxed + * { border-left: 0.4pt solid var(--rule); }

.anchor .headline { text-wrap: pretty; font-weight: 800; font-size: 17pt; line-height: 1.04; margin: 0.8mm 0 2mm; letter-spacing: -0.008em; }
.anchor .split { display: grid; grid-template-columns: 40% 1fr; gap: calc(var(--gutter) * 1.6); }
.band-banner .anchor .split { grid-template-columns: 30% 1fr; }
.band-banner .anchor .headline { font-size: 15pt; margin-bottom: 1.4mm; }
.band-banner .anchor .body { column-count: 2; column-gap: calc(var(--gutter) * 2); }
.anchor .figure .img { height: var(--anchor-img, 32mm); }
.anchor .anchor-text { min-width: 0; }
.anchor.no-image .split { grid-template-columns: 1fr; }
.anchor.no-image .body { column-count: 2; column-gap: calc(var(--gutter) * 2); }
.band-banner .anchor.no-image .body { column-count: 3; }
.anchor .body p { font-size: var(--small-size); line-height: 1.34; }

.boxed-inner { border: 0.8pt solid var(--ink); padding: 2mm 2.4mm; }
.shortlist-title { color: var(--accent); }
.shortlist { list-style: none; counter-reset: n; margin: 1.6mm 0 0; padding: 0; }
.shortlist li { counter-increment: n; font-size: 7.6pt; line-height: 1.3; margin-bottom: 0.9mm; display: grid; grid-template-columns: 4mm 1fr; }
.shortlist li::before { content: counter(n) "."; font-weight: 700; }

.ad-slot .boxed-inner { border-width: 1.2pt; padding: 2mm 2.4mm; }
.ad-slot .qr { width: 9mm; height: 9mm; }
.ad-slot .ad-label { font-family: var(--sans); font-size: 4.8pt; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); }
.ad-slot .ad-headline { font-family: var(--display); font-weight: 800; font-size: 12pt; line-height: 1.02; margin: 1mm 0 1.2mm; }
.ad-slot .ad-text { font-size: 7.4pt; line-height: 1.28; margin: 0; }
.ad-slot .cta { display: flex; gap: 2mm; align-items: center; margin-top: 1.4mm; font-family: var(--sans); font-weight: 700; font-size: 6.6pt; }
.pull-quote { font-family: var(--display); font-style: italic; font-weight: 700; font-size: 12pt; line-height: 1.2; }

.qr { flex: none; width: 11mm; height: 11mm; }
.qr svg { width: 100%; height: 100%; display: block; }

/* ---------- footer ---------- */
.page-footer {
  display: flex; justify-content: space-between; align-items: center;
  border-top: 0.8pt solid var(--ink);
  padding-top: 1mm;
  font-size: 6pt; color: var(--ink-2);
}
/* The edition's links page: one QR per page, to that page's section. */
.page-footer .links { display: flex; align-items: center; gap: 2mm; font-family: var(--sans); font-size: 5.6pt; letter-spacing: 0.03em; color: var(--muted); }
.page-footer .qr-links { width: 11mm; height: 11mm; }
/* An item's number on the links page, e.g. [7]. */
.ref { font-family: var(--sans); font-size: 5.6pt; letter-spacing: 0.02em; color: var(--accent); white-space: nowrap; }

/* ---------- inside pages (2-3) + back page (4) ---------- */
.page.section-page { grid-template-rows: auto auto minmax(0, 1fr) auto; }
.page.back-page { grid-template-rows: auto auto minmax(0, 1fr) auto auto; }

.running-head {
  display: grid; grid-template-columns: 1fr auto 1fr; align-items: baseline;
  padding-bottom: 1.4mm; border-bottom: 1.6pt solid var(--ink);
}
.rh-title { font-family: var(--display); font-weight: 900; font-size: 15pt; line-height: 1; }
.rh-section { font-family: var(--sans); font-weight: 700; font-size: 6.4pt; letter-spacing: 0.16em; text-transform: uppercase; color: var(--accent); }
.rh-meta { justify-self: end; font-size: 5.8pt; letter-spacing: 0.08em; text-transform: uppercase; }
.section-intro { font-style: italic; font-size: 7.6pt; color: var(--ink-2); padding: 1.2mm 0; border-bottom: 0.4pt solid var(--rule); }

.inside-grid { display: grid; grid-template-columns: 3fr 1fr; min-height: 0; padding: 2.4mm 0 2.2mm; }
.inside-grid > * { min-height: 0; overflow: hidden; padding: 0 var(--gutter); }
.inside-grid > *:first-child { padding-left: 0; }
.inside-grid > *:last-child { padding-right: 0; border-left: 0.4pt solid var(--rule); }

/* Pages 2-4 share one grid: the lead (or deep dive) sized to its content up to
   a cap, stories in 3 columns underneath it, and a full-height rail on the
   right. The rail is size-contained so its own length can't stretch the rows —
   it overflows (and gets fitted) instead; full height means a short lead can't
   squeeze it out. */
.section-grid {
  display: grid; grid-template-columns: 3fr 1fr; grid-template-rows: fit-content(62%) minmax(0, 1fr);
  min-height: 0; padding: 2.4mm 0 2.2mm;
}
.back-page .section-grid { grid-template-rows: fit-content(100%) minmax(0, 1fr); }
.section-grid > .section-lead, .section-grid > .deep-dive { grid-column: 1; grid-row: 1; padding-right: var(--gutter); }
.section-grid > .inside-rail { grid-column: 2; grid-row: 1 / -1; contain: size; overflow: hidden; padding: 0 0 0 var(--gutter); border-left: 0.4pt solid var(--rule); }
.section-grid > .story-columns { grid-column: 1; grid-row: 2; padding-right: var(--gutter); }
.section-lead { display: flex; flex-direction: column; min-height: 0; overflow: hidden; padding-bottom: 2.4mm; }
.section-lead .headline { font-weight: 800; font-size: 20pt; line-height: 1.02; letter-spacing: -0.01em; margin: 0.8mm 0 1.4mm; }
.section-lead .dek { font-size: 9.2pt; }
.section-lead .body, .deep-dive .body {
  flex: 1 1 auto; min-height: 0; overflow: hidden;
  column-count: 3; column-gap: calc(var(--gutter) * 2); column-rule: 0.4pt solid var(--rule);
}
.section-lead .body { column-fill: balance; }
.section-lead .figure .img { height: var(--inside-img, 38mm); }
.section-lead .short-split { display: grid; grid-template-columns: 2fr 1fr; gap: calc(var(--gutter) * 2); min-height: 0; }
.section-lead .short-split .figure { margin: 0; }
.section-lead .short-split .figure .img { height: calc(var(--inside-img, 38mm) + 12mm); }
.section-lead .short-split .body { column-count: 1; padding-left: var(--gutter); margin-left: calc(var(--gutter) * -1); border-left: 0.4pt solid var(--rule); } /* the rule sits mid-gap */
.section-lead .figure, .deep-dive .figure { break-inside: avoid; }
.section-lead .source-row, .deep-dive .source-row { display: flex; align-items: center; justify-content: space-between; gap: 2mm; margin-top: 1.4mm; }

.story-columns { min-height: 0; overflow: hidden; border-top: 1.2pt solid var(--ink); padding-top: 2.2mm; }
.story-columns .flow {
  height: 100%; column-count: 3; column-gap: calc(var(--gutter) * 2);
  column-rule: 0.4pt solid var(--rule); column-fill: balance;
}
/* A story may continue into the next column, so columns end level (they used
   to be break-inside: avoid, leaving gaps and dropping stories that would have
   fit). A kicker/headline never ends a column, a source line never starts one,
   and a paragraph keeps 2+ lines on each side of a break. */
.col-story { break-inside: auto; padding-bottom: 2mm; margin-bottom: 2.4mm; border-bottom: 0.4pt solid var(--rule); }
.col-story .kicker, .col-story .headline { break-after: avoid; break-inside: avoid; }
.col-story .source { break-before: avoid; break-inside: avoid; }
.col-story .body p { orphans: 2; widows: 2; }
.col-story .headline { font-size: 11pt; text-wrap: pretty; }
.col-story .body p { font-size: var(--small-size); line-height: 1.33; }
.col-story .figure .img { height: 22mm; }
.col-story .source { margin-top: 0.8mm; }

.pull-quote-box { margin: 0 0 3mm; padding: 1.6mm 0 2.4mm; border-top: 1.2pt solid var(--ink); border-bottom: 0.4pt solid var(--rule); }
.quote-mark { font-family: var(--display); font-weight: 900; font-size: 26pt; line-height: 0.8; color: var(--accent); }
.pull-quote { font-family: var(--display); font-style: italic; font-weight: 700; font-size: 12pt; line-height: 1.22; margin: 0.6mm 0 1.6mm; }
.brief-src { font-family: var(--sans); font-size: 5.6pt; letter-spacing: 0.04em; color: var(--muted); }
.inside-rail .brief-item { margin-bottom: 1.8mm; }

.deep-dive { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
.deep-dive .headline { font-weight: 800; font-size: 26pt; line-height: 1.0; letter-spacing: -0.012em; margin: 0.8mm 0 1.6mm; }
.deep-dive .dek { font-size: 9.6pt; padding-bottom: 1.8mm; border-bottom: 0.4pt solid var(--rule); margin-bottom: 2mm; }
/* Balanced: a slightly short deep dive ends evenly across its columns
   instead of leaving the last column half empty. */
.deep-dive .body { column-fill: balance; flex: 0 1 auto; }
.deep-dive .figure .img { height: var(--inside-img, 44mm); }
.deep-dive > .source { margin-top: 1.4mm; }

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
