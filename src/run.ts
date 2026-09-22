// Manual run entry point (Stage 1 / Step 9 will flesh this out into the real CLI).
// Currently exercises whatever stages are implemented so far and reports status
// for the rest.

import { loadReader } from "./lib/readers.js";
import { ingestAll } from "./ingest/index.js";
import "./editorial/index.js";
import "./render/index.js";
import "./checks/index.js";

const TEST_READER_CODE = "R000";

const steps = [
  { n: 1, name: "Project scaffold", done: true },
  { n: 2, name: "RSS ingestion module", done: true },
  { n: 3, name: "Local email intake stub", done: true },
  { n: 4, name: "Local reader record", done: true },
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

console.log("\nRaw dump written to data/raw/. Next: Step 5 (mock editorial stage).");
