// Manual run entry point (Stage 1 / Step 9 will flesh this out into the real CLI).
// Currently exercises whatever stages are implemented so far and reports status
// for the rest.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { loadReader } from "./lib/readers.js";
import { ingestAll } from "./ingest/index.js";
import { buildEdition } from "./editorial/index.js";
import { renderEditionToPdf } from "./render/index.js";
import { runChecks } from "./checks/index.js";

const TEST_READER_CODE = "R000";

const steps = [
  { n: 1, name: "Project scaffold", done: true },
  { n: 2, name: "RSS ingestion module", done: true },
  { n: 3, name: "Local email intake stub", done: true },
  { n: 4, name: "Local reader record", done: true },
  { n: 5, name: "Mock editorial stage", done: true },
  { n: 6, name: "Rendering pipeline (Playwright PDF)", done: true },
  { n: 7, name: "Automated checks", done: true },
  { n: 8, name: "Fallback-edition logic", done: false },
  { n: 9, name: "Manual run entry point (full CLI)", done: false },
];

console.log("Newspaper MVP — Stage 1 scaffold status\n");
for (const s of steps) {
  console.log(`  [${s.done ? "x" : " "}] Step ${s.n}: ${s.name}`);
}

console.log(`\nLoading reader record: ${TEST_READER_CODE}`);
const reader = await loadReader(TEST_READER_CODE);
console.log(`  ${reader.name} (${reader.readerCode}) — status: ${reader.status}`);
console.log(`  interests: ${reader.interests.join(", ")}`);
console.log(`  topics to skip: ${reader.topicsToSkip.join(", ")}`);
console.log(`  youtube channels: ${reader.youtubeChannelIds.length}`);

console.log(`\nRunning full ingestion (shared RSS + reader's YouTube + local email) for ${reader.readerCode}...`);
const items = await ingestAll(reader);
const bySource = items.reduce<Record<string, number>>((acc, i) => {
  acc[i.source] = (acc[i.source] ?? 0) + 1;
  return acc;
}, {});
console.log(`Fetched ${items.length} items total:`, bySource);

console.log(`\nBuilding mock edition (no LLM — deterministic selection only)...`);
const edition = await buildEdition(reader, items);

console.log(`\nEdition for ${edition.readerCode} (${edition.date}):`);
console.log(`  page1.lead: "${edition.page1.lead.headline}"`);
console.log(`  page1.briefs: ${edition.page1.briefs.map((s) => `"${s.headline}"`).join(", ")}`);
console.log(`  page2.inbox: ${edition.page2.inbox.length} stor${edition.page2.inbox.length === 1 ? "y" : "ies"}`);
console.log(`  page3.feeds: ${edition.page3.feeds.length} stor${edition.page3.feeds.length === 1 ? "y" : "ies"}`);
console.log(`  page4.deepDive: "${edition.page4.deepDive.headline}"`);
console.log(`  page4.worthWatching: ${edition.page4.worthWatching.length} item(s)`);

const outDir = path.resolve("data/output");
await mkdir(outDir, { recursive: true });
const editionPath = path.join(outDir, `${edition.date}-${edition.readerCode}-edition.json`);
await writeFile(editionPath, JSON.stringify(edition, null, 2), "utf-8");
console.log(`\nEdition JSON written to ${path.relative(process.cwd(), editionPath)}.`);

console.log(`\nRendering PDF (Playwright headless Chromium)...`);
const pdfPath = path.join(outDir, `${edition.date}-${edition.readerCode}.pdf`);
await renderEditionToPdf(edition, reader, items, pdfPath);

const pdfBytes = await import("node:fs/promises").then((fs) => fs.readFile(pdfPath));
const pdfDoc = await PDFDocument.load(pdfBytes);
const pageCount = pdfDoc.getPageCount();
console.log(`PDF written to ${path.relative(process.cwd(), pdfPath)} — ${pageCount} page(s).`);
if (pageCount !== 4) {
  console.warn(`  WARNING: expected exactly 4 pages per the brief, got ${pageCount}.`);
}

console.log(`\nRunning automated checks...`);
const itemsById = new Map(items.map((i) => [i.id, i]));
const checks = runChecks(edition, pageCount, itemsById);
const failed = checks.filter((c) => !c.passed && !c.skipped);
const skipped = checks.filter((c) => c.skipped);
const passed = checks.filter((c) => c.passed && !c.skipped);

console.log(`  ${passed.length} passed, ${failed.length} failed, ${skipped.length} skipped (of ${checks.length} total)`);
if (failed.length > 0) {
  console.log("  Failures:");
  for (const c of failed) console.log(`    - ${c.name}: ${c.detail}`);
}
if (skipped.length > 0) {
  console.log("  Skipped (not applicable until a later stage):");
  for (const c of skipped) console.log(`    - ${c.name}: ${c.detail}`);
}

const checksPath = path.join(outDir, `${edition.date}-${edition.readerCode}-checks.json`);
await writeFile(checksPath, JSON.stringify(checks, null, 2), "utf-8");
console.log(`  Full results written to ${path.relative(process.cwd(), checksPath)}.`);

console.log("\nNext: Step 8 (fallback-edition logic).");
