// Manual run entry point (Stage 1 / Step 9 will flesh this out into the real CLI).
// Currently exercises whatever stages are implemented so far and reports status
// for the rest.
//
// SIMULATE_FAILURE=ingest|editorial env var forces that stage to throw, to
// prove the Step 8 fallback path actually triggers rather than just trusting
// it would. Never set this outside manual testing.

import { loadReader } from "./lib/readers.js";
import { runPipelineForReader } from "./lib/pipeline.js";
import path from "node:path";

const TEST_READER_CODE = "R000";

const steps = [
  { n: 1, name: "Project scaffold", done: true },
  { n: 2, name: "RSS ingestion module", done: true },
  { n: 3, name: "Local email intake stub", done: true },
  { n: 4, name: "Local reader record", done: true },
  { n: 5, name: "Mock editorial stage", done: true },
  { n: 6, name: "Rendering pipeline (Playwright PDF)", done: true },
  { n: 7, name: "Automated checks", done: true },
  { n: 8, name: "Fallback-edition logic", done: true },
  { n: 9, name: "Manual run entry point (full CLI)", done: false },
];

console.log("Newspaper MVP — Stage 1 scaffold status\n");
for (const s of steps) {
  console.log(`  [${s.done ? "x" : " "}] Step ${s.n}: ${s.name}`);
}

console.log(`\nLoading reader record: ${TEST_READER_CODE}`);
const reader = await loadReader(TEST_READER_CODE);
console.log(`  ${reader.name} (${reader.readerCode}) — status: ${reader.status}`);

const simulateFailure = process.env.SIMULATE_FAILURE as "ingest" | "editorial" | undefined;
if (simulateFailure) {
  console.log(`\n[TEST MODE] Simulating a ${simulateFailure} failure to verify fallback logic...`);
}

const result = await runPipelineForReader(reader, { simulateFailure });

console.log(`\nEdition for ${result.edition.readerCode} (${result.edition.date}) — ${result.usedFallback ? "FALLBACK" : "primary"}:`);
if (result.usedFallback) {
  console.log(`  Fallback reason: ${result.fallbackReason}`);
}
console.log(`  page1.lead: "${result.edition.page1.lead.headline}"`);
console.log(`  page1.briefs: ${result.edition.page1.briefs.map((s) => `"${s.headline}"`).join(", ")}`);
console.log(`  page2.inbox: ${result.edition.page2.inbox.length} stor${result.edition.page2.inbox.length === 1 ? "y" : "ies"}`);
console.log(`  page3.feeds: ${result.edition.page3.feeds.length} stor${result.edition.page3.feeds.length === 1 ? "y" : "ies"}`);
console.log(`  page4.deepDive: "${result.edition.page4.deepDive.headline}"`);
console.log(`  page4.worthWatching: ${result.edition.page4.worthWatching.length} item(s)`);

console.log(`\nPDF: ${path.relative(process.cwd(), result.pdfPath)} — ${result.pageCount} page(s)`);
console.log(`Edition JSON: ${path.relative(process.cwd(), result.editionPath)}`);

const failed = result.checks.filter((c) => !c.passed && !c.skipped);
const skipped = result.checks.filter((c) => c.skipped);
const passed = result.checks.filter((c) => c.passed && !c.skipped);
console.log(`\nChecks: ${passed.length} passed, ${failed.length} failed, ${skipped.length} skipped (of ${result.checks.length} total)`);
if (failed.length > 0) {
  console.log("  Failures:");
  for (const c of failed) console.log(`    - ${c.name}: ${c.detail}`);
}
console.log(`Checks JSON: ${path.relative(process.cwd(), result.checksPath)}`);

console.log(
  result.usedFallback
    ? "\nFallback path exercised successfully — reader was NOT skipped despite the simulated failure."
    : "\nNext: Step 9 (manual run entry point — full CLI)."
);
