// The run entry point, per the brief's `run --date --readers R007,R012`
// pattern for regenerating specific papers. Builds every active reader's
// Atomik News paper by default (or just the ones named via --readers), with
// fallback protection, and prints a built/fallback/failed summary — the
// stand-in for the brief's operator alert.
//
// Spending: only --ai calls the Claude API (real money, off by default), and
// only live X ingestion (X_INGEST_ENABLED=true in .env) calls the X API.
// Everything else is free.
//
// SIMULATE_FAILURE=ingest|editorial forces that stage to throw for the FIRST
// reader in the run, to prove the fallback path triggers. Test-only.

import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import path from "node:path";
import { runPipelineForReader, type EditorialStage } from "./lib/pipeline.js";
import { openStore, type Store } from "./store/index.js";
import { LayoutEngine } from "./render/v2/render.js";
import { buildAIPaper } from "./editorial/v2/index.js";
import { editionDate, paperTimeZone } from "./lib/editionDate.js";
import { feedsFetched } from "./ingest/rss.js";
import type { Reader } from "./types/index.js";
import { picturesPerPage } from "./lib/images.js";
import { deployLinksSite, linksSettings, pruneLinksSite } from "./lib/linksSite.js";

if (existsSync(".env")) process.loadEnvFile();

const HELP = `Usage: npm run run -- [--readers R000,R007] [--date YYYY-MM-DD] [--ai] [--sample-x]

  --readers   Comma-separated reader codes. Defaults to every active reader.
  --date      Print this edition date instead of the default — the morning
              the paper will be read, in PAPER_TIME_ZONE (IST). It only
              relabels a fresh live fetch; it does not replay a past night.
  --ai        Write the paper with the Claude editorial stage. COSTS REAL
              MONEY. Requires ANTHROPIC_API_KEY in .env. Off by default: without
              it, the paper is built from source text only, at no cost.
  --sample-x  TEST RUNS ONLY: use the fictional sample X posts in
              test-fixtures/x/ instead of live X. Issues from such a run are
              never recorded in the store.
  --help      Show this message.
`;

const { values } = parseArgs({
  options: {
    readers: { type: "string" },
    date: { type: "string" },
    ai: { type: "boolean" },
    "sample-x": { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

let editorial: EditorialStage | undefined;
if (values.ai) {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error("--ai requires ANTHROPIC_API_KEY to be set in .env (see .env.example).");
    process.exit(1);
  }
  editorial = buildAIPaper;
}

const baseStore = openStore();
// Sample-X runs are tests: read readers from the store, but record nothing, so
// fictional content can never be saved — or numbered — as a reader's real issue.
const store: Store = values["sample-x"]
  ? { ...baseStore, kind: baseStore.kind, listReaders: (o) => baseStore.listReaders(o), nextIssueNumber: (c, d) => baseStore.nextIssueNumber(c, d), saveIssue: async () => {}, purgeExpired: async () => "retention: skipped (sample-X test run)", close: () => baseStore.close() }
  : baseStore;
const storeLabel = store.kind === "postgres" ? "the database" : "data/readers/*.json";

const requestedCodes = values.readers?.split(",").map((s) => s.trim()).filter(Boolean);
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

console.log(`Atomik News — running ${readers.length} reader(s): ${readers.map((r) => r.readerCode).join(", ")}`);
console.log(`Store: ${store.kind === "postgres" ? "Postgres (DATABASE_URL)" : "local files (DATABASE_URL not set)"}`);
console.log(values.date ? `Edition date: ${values.date} (set with --date)` : `Edition date: ${editionDate()} (the reading morning, ${paperTimeZone()})`);
console.log(editorial ? "Editorial: AI (real Claude API calls, real cost)" : "Editorial: source text only (free, no API calls)");
if (values["sample-x"]) console.log("X: SAMPLE POSTS (test run — fictional content, nothing recorded in the store)");

type RunStatus = "built" | "fallback" | "failed";
const summary: { readerCode: string; status: RunStatus; detail?: string }[] = [];
let totalCostUsd = 0;
let linksPagesWritten = 0;
const engine = await LayoutEngine.open();

try {
  for (const [i, reader] of readers.entries()) {
    console.log(`\n--- ${reader.readerCode} (${reader.name}) ---`);
    const simulateFailure = i === 0 ? (process.env.SIMULATE_FAILURE as "ingest" | "editorial" | undefined) : undefined;
    if (simulateFailure) console.log(`[TEST MODE] Simulating a ${simulateFailure} failure for this reader only...`);

    try {
      const result = await runPipelineForReader(reader, { simulateFailure, date: values.date, editorial, sampleX: values["sample-x"], store, engine });

      console.log(`  Status: ${result.usedFallback ? "FALLBACK" : "built"}${result.fallbackReason ? ` (${result.fallbackReason})` : ""}`);
      console.log(`  PDF: ${path.relative(process.cwd(), result.pdfPath)} — ${result.pageCount} page(s), pictures per page ${picturesPerPage(result.paper).join(" / ")}, ${result.wordsTrimmed} words trimmed to fit`);
      const failed = result.checks.filter((c) => !c.passed && !c.skipped);
      console.log(`  Checks: ${result.checks.length - failed.length}/${result.checks.length} passed`);
      for (const c of failed) console.log(`    FAIL ${c.name}: ${c.detail}`);

      if (result.usage) {
        totalCostUsd += result.usage.totalCostUsd;
        console.log(`  Usage: ${result.usage.calls.length} API call(s), $${result.usage.totalCostUsd.toFixed(4)} — measured, not estimated`);
        console.log(`  Full usage log: ${path.relative(process.cwd(), result.usagePath!)}`);
      }
      if (result.factCheckAuditPath) console.log(`  Fact-check audit: ${path.relative(process.cwd(), result.factCheckAuditPath)}`);
      if (result.linksUrl) {
        linksPagesWritten++;
        console.log(`  Links page: ${result.linksUrl} (deployed after the last reader)`);
      }
      if (result.persistError) {
        console.log(`  WARNING: paper built but not recorded in the ${store.kind} store: ${result.persistError}`);
        process.exitCode = 1;
      }
      summary.push({ readerCode: reader.readerCode, status: result.usedFallback ? "fallback" : "built", detail: result.fallbackReason });
    } catch (err) {
      // Should be unreachable — the pipeline has its own fallback — but one
      // reader's unexpected crash must not take down the rest of the night.
      console.error(`  UNEXPECTED FAILURE for ${reader.readerCode}: ${String(err)}`);
      summary.push({ readerCode: reader.readerCode, status: "failed", detail: String(err) });
      await store
        .saveIssue({ readerCode: reader.readerCode, date: values.date ?? editionDate(), status: "failed", fallbackReason: String(err) })
        .catch((e) => console.error(`  (also couldn't record the failure: ${String(e)})`));
    }
  }
} finally {
  await engine.close();
}

const built = summary.filter((s) => s.status === "built").length;
const fallback = summary.filter((s) => s.status === "fallback").length;
const failed = summary.filter((s) => s.status === "failed").length;
console.log(`\n=== Run summary ===`);
for (const s of summary) console.log(`  ${s.readerCode}: ${s.status}${s.detail ? ` — ${s.detail}` : ""}`);
console.log(`\nBuilt: ${built}  Fallback: ${fallback}  Failed: ${failed}  (of ${summary.length} reader(s))`);
console.log(`Feeds fetched: ${feedsFetched()} (each once, shared across readers)`);
console.log(editorial ? `Total cost: $${totalCostUsd.toFixed(4)} — measured from actual API usage` : "Cost: $0 (no API calls made)");

// Tonight's links pages go live in one Cloudflare Pages deployment, before the
// papers are printed — every page's QR code points at one.
const links = linksSettings();
if (links && linksPagesWritten > 0) {
  const pruned = await pruneLinksSite().catch(() => 0);
  const error = await deployLinksSite(links);
  if (error) {
    console.error(`LINKS PAGE NOT DEPLOYED — the printed QR codes won't work until it is: ${error}`);
    process.exitCode = 1;
  } else console.log(`Links pages: ${linksPagesWritten} deployed to ${links.baseUrl}${pruned ? ` (${pruned} older page(s) retired)` : ""}`);
}

try {
  console.log(await store.purgeExpired());
} catch (err) {
  console.warn(`retention purge failed (${String(err)}) — will retry on the next run`);
}
await store.close();

if (failed > 0) process.exitCode = 1;
