// Manual run entry point (Stage 1 / Step 9 will flesh this out into the real CLI).
// Currently exercises whatever stages are implemented so far and reports status
// for the rest.

import { ingestAll } from "./ingest/index.js";
import "./editorial/index.js";
import "./render/index.js";
import "./checks/index.js";

const TEST_READER_ID = "R000"; // local test reader, used until Step 4 lands

const steps = [
  { n: 1, name: "Project scaffold", done: true },
  { n: 2, name: "RSS ingestion module", done: true },
  { n: 3, name: "Local email intake stub", done: true },
  { n: 4, name: "Local reader record", done: false },
  { n: 5, name: "Mock editorial stage", done: false },
  { n: 6, name: "Rendering pipeline (Playwright PDF)", done: false },
  { n: 7, name: "Automated checks", done: false },
  { n: 8, name: "Fallback-edition logic", done: false },
  { n: 9, name: "Manual run entry point (full CLI)", done: false },
];

console.log("Newspaper MVP — Stage 1 scaffold status\n");
for (const s of steps) {
  console.log(`  [${s.done ? "x" : " "}] Step ${s.n}: ${s.name}`);
}

console.log("\nRunning full ingestion (RSS + YouTube + local email) for test reader:", TEST_READER_ID);
const items = await ingestAll(TEST_READER_ID);
const bySource = items.reduce<Record<string, number>>((acc, i) => {
  acc[i.source] = (acc[i.source] ?? 0) + 1;
  return acc;
}, {});
console.log(`Fetched ${items.length} items total:`, bySource, "\n");

console.log("Email items (from .eml fixtures, after filtering):");
for (const item of items.filter((i) => i.source === "email")) {
  console.log(`  [${item.source}] ${item.title ?? "(no title)"} — ${item.author}`);
  console.log(`    ${item.text.slice(0, 120)}...`);
}

console.log("\nRaw dump written to data/raw/. Next: Step 4 (local reader record).");
