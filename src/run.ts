// Stage 1 / Step 9: the manual run entry point, per the brief's
// `run --date --readers R007,R012` pattern for regenerating specific papers.
// Loops over every active reader by default (or just the ones named via
// --readers), runs the full pipeline for each with fallback protection
// (Step 8), and prints a brief/fallback/failed summary — the Stage 1
// equivalent of the brief's operator alert.
//
// Stage 1.5 / Step 10: --ai opts into the real Claude editorial pipeline
// (src/editorial/ai.ts) instead of the free deterministic mock stage. This
// is the ONLY thing in this whole codebase that spends real money — it is
// OFF by default and must be explicitly passed every time. Requires
// ANTHROPIC_API_KEY in .env (loaded below, never committed — see .gitignore).
//
// SIMULATE_FAILURE=ingest|editorial env var forces that stage to throw for
// the FIRST reader in the run, to verify the fallback path still triggers.
// Documented test-only hook — never set outside manual testing.

import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import path from "node:path";
import { runPipelineForReader } from "./lib/pipeline.js";
import { openStore } from "./store/index.js";
import type { Reader } from "./types/index.js";

if (existsSync(".env")) process.loadEnvFile();

const HELP = `Usage: npm run run -- [--readers R000,R007] [--date YYYY-MM-DD] [--ai]

  --readers   Comma-separated reader codes to regenerate. Defaults to every
              active reader (data/readers/*.json with status: "active").
  --date      Label the output with this date instead of today. Note: Stage 1
              always fetches LIVE current sources — this relabels a fresh
              fetch, it does not replay a genuinely past night's data (that
              needs persisted nightly archives, a Stage 2 item).
  --ai        Use the real Claude editorial pipeline (Stage 1.5) instead of
              the free mock stage. COSTS REAL MONEY (a few cents per run).
              Requires ANTHROPIC_API_KEY in .env. Off by default.
  --help      Show this message.
`;

const { values } = parseArgs({
  options: {
    readers: { type: "string" },
    date: { type: "string" },
    ai: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

if (values.ai && !process.env.ANTHROPIC_API_KEY) {
  console.error("--ai requires ANTHROPIC_API_KEY to be set in .env (see .env.example).");
  process.exit(1);
}

const requestedCodes = values.readers
  ?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// Readers and issue history live in Postgres when DATABASE_URL is set,
// otherwise in the local files (src/store/).
const store = openStore();
const storeLabel = store.kind === "postgres" ? "the database" : "data/readers/*.json";

let readers: Reader[];
try {
  if (requestedCodes && requestedCodes.length > 0) {
    const all = await store.listReaders();
    const missing = requestedCodes.filter((code) => !all.some((r) => r.readerCode === code));
    if (missing.length > 0) {
      console.error(`No reader record found for: ${missing.join(", ")} (looked in ${storeLabel})`);
      process.exit(1);
    }
    readers = requestedCodes.map((code) => all.find((r) => r.readerCode === code)!);
  } else {
    readers = await store.listReaders({ activeOnly: true });
  }
} catch (err) {
  // Without the reader list there's nothing to build. Fail loudly so the
  // operator alert fires, rather than silently producing zero papers.
  console.error(`Could not load readers from ${storeLabel}: ${String(err)}`);
  await store.close();
  process.exit(1);
}

if (readers.length === 0) {
  console.error("No readers to run (no active readers, and none named via --readers). Nothing to do.");
  process.exit(1);
}

console.log(`Newspaper MVP — running ${readers.length} reader(s): ${readers.map((r) => r.readerCode).join(", ")}`);
console.log(`Store: ${store.kind === "postgres" ? "Postgres (DATABASE_URL)" : "local files (DATABASE_URL not set)"}`);
if (values.date) console.log(`Date label: ${values.date}`);
if (values.ai) console.log(`Editorial mode: AI (Stage 1.5 — real Claude API calls, real cost)`);
else console.log(`Editorial mode: mock (Stage 1 — free, no API calls)`);

type RunStatus = "built" | "fallback" | "failed";
const summary: { readerCode: string; status: RunStatus; detail?: string }[] = [];
let totalCostUsd = 0;

for (const [i, reader] of readers.entries()) {
  console.log(`\n--- ${reader.readerCode} (${reader.name}) ---`);

  // Test-only: only the first reader in the run gets the simulated failure,
  // so a multi-reader run also proves OTHER readers are unaffected by one
  // reader's failure (per the brief: "even if some readers fail").
  const simulateFailure =
    i === 0 ? (process.env.SIMULATE_FAILURE as "ingest" | "editorial" | undefined) : undefined;
  if (simulateFailure) {
    console.log(`[TEST MODE] Simulating a ${simulateFailure} failure for this reader only...`);
  }

  try {
    const result = await runPipelineForReader(reader, {
      simulateFailure,
      date: values.date,
      editorialMode: values.ai ? "ai" : "mock",
      store,
    });

    console.log(`  Status: ${result.usedFallback ? "FALLBACK" : "built"}${result.fallbackReason ? ` (${result.fallbackReason})` : ""}`);
    console.log(`  PDF: ${path.relative(process.cwd(), result.pdfPath)} — ${result.pageCount} page(s)`);

    const failedChecks = result.checks.filter((c) => !c.passed && !c.skipped);
    console.log(`  Checks: ${result.checks.length - failedChecks.length}/${result.checks.length} passed`);
    if (failedChecks.length > 0) {
      for (const c of failedChecks) console.log(`    FAIL ${c.name}: ${c.detail}`);
    }

    if (result.factCheckRevisions && result.factCheckRevisions.length > 0) {
      console.log(`  Fact-check revised ${result.factCheckRevisions.length} stor${result.factCheckRevisions.length === 1 ? "y" : "ies"}:`);
      for (const r of result.factCheckRevisions) {
        console.log(`    - "${r.headline}" (${r.path})`);
      }
      console.log(`  Full before/after audit: ${path.relative(process.cwd(), result.factCheckAuditPath!)}`);
    }

    if (result.usage) {
      const u = result.usage;
      totalCostUsd += u.totalCostUsd;
      console.log(`  Usage: ${u.calls.length} API call(s), $${u.totalCostUsd.toFixed(4)} — measured, not estimated`);
      console.log(
        `    tokens: ${u.totalInputTokens} in, ${u.totalOutputTokens} out, ${u.totalCacheCreationTokens} cache-write, ${u.totalCacheReadTokens} cache-read`
      );
      for (const [model, m] of Object.entries(u.byModel)) {
        console.log(`    ${model}: ${m.calls} call(s), $${m.costUsd.toFixed(4)}`);
      }
      console.log(`  Full usage log: ${path.relative(process.cwd(), result.usagePath!)}`);
    }

    if (result.persistError) {
      console.log(`  WARNING: paper built but not recorded in the ${store.kind} store: ${result.persistError}`);
      process.exitCode = 1;
    }

    summary.push({
      readerCode: reader.readerCode,
      status: result.usedFallback ? "fallback" : "built",
      detail: result.fallbackReason,
    });
  } catch (err) {
    // Should be unreachable — runPipelineForReader has its own fallback
    // handling — but a per-reader catch here means one reader's totally
    // unexpected crash still can't take down the rest of the night's run.
    console.error(`  UNEXPECTED FAILURE for ${reader.readerCode}: ${String(err)}`);
    summary.push({ readerCode: reader.readerCode, status: "failed", detail: String(err) });
    await store
      .saveIssue({
        readerCode: reader.readerCode,
        date: values.date ?? new Date().toISOString().slice(0, 10),
        status: "failed",
        fallbackReason: String(err),
      })
      .catch((e) => console.error(`  (also couldn't record the failure: ${String(e)})`));
  }
}

const built = summary.filter((s) => s.status === "built").length;
const fallback = summary.filter((s) => s.status === "fallback").length;
const failed = summary.filter((s) => s.status === "failed").length;

console.log(`\n=== Run summary ===`);
for (const s of summary) {
  console.log(`  ${s.readerCode}: ${s.status}${s.detail ? ` — ${s.detail}` : ""}`);
}
console.log(`\nBuilt: ${built}  Fallback: ${fallback}  Failed: ${failed}  (of ${summary.length} reader(s))`);
console.log(
  values.ai
    ? `Total cost: $${totalCostUsd.toFixed(4)} — measured from actual API usage, not estimated`
    : `Cost: $0 (mock editorial stage — no API calls made)`
);

try {
  console.log(await store.purgeExpired());
} catch (err) {
  console.warn(`retention purge failed (${String(err)}) — will retry on the next run`);
}
await store.close();

if (failed > 0) process.exitCode = 1;
