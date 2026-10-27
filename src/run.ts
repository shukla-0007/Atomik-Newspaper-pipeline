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
//
// Readers are built in parallel (user decision, 2026-10-02: 100 readers a
// night inside the brief's 90-minute window). A reader's time is almost all
// waiting on X, the feeds, Claude and picture downloads (run 24: 6 min 25 s
// wall-clock, ~41 s of CPU), so RUN_CONCURRENCY readers (default 16) run at
// once, each with its own browser tab. The account is on Anthropic's Scale
// tier (10K requests, 10M input / 2M output tokens a minute per model, checked
// 2026-10-02); a paper's heaviest model is Haiku at ~490k input tokens (picture
// search), so even 16 readers searching at once stay near half the limit. Their log lines carry "[R007]", and
// every stage is timed (lib/runContext.ts).
//
// Hosted (user decision, 2026-10-03: Google Cloud Run Jobs, docs/HOSTING.md):
//   --resume (or RUN_RESUME=true) skips readers whose paper for this edition is
//   already done, so a retried run picks up where a crashed one stopped and
//   nothing is paid for twice; --shard i/n (or Cloud Run's CLOUD_RUN_TASK_INDEX
//   and CLOUD_RUN_TASK_COUNT) builds one share of the readers, so a run can be
//   split across machines that each retry on their own. HEALTHCHECK_URL, when
//   set, is pinged at the start and end (a missed or failed ping raises an alert).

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
import { objectKeys, putObject, storageSettings } from "./lib/storage.js";
import { parseShard, shardOf } from "./lib/shard.js";
import { capturedLog, formatMs, prefixConsoleWithReader, timingsLine, withReader, type StageTime } from "./lib/runContext.js";
import { writeFile } from "node:fs/promises";
import { startJob, unrecordedJob } from "./lib/jobRuns.js";
import { runAlertChecks } from "./lib/notify.js";
import { xSpendFor } from "./ingest/x.js";

if (existsSync(".env")) process.loadEnvFile();
// From the first line: reader lines get their "[R007]" prefix, and the whole log is kept for the run log file.
prefixConsoleWithReader();

const HELP = `Usage: npm run run -- [--readers R000,R007] [--date YYYY-MM-DD] [--ai] [--sample-x] [--concurrency N] [--resume] [--shard i/n]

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
  --concurrency  Readers built at once (default RUN_CONCURRENCY, else 16).
  --resume    Skip readers whose paper for this edition is already done (built
              or fallback, and stored when storage is set up). Also RUN_RESUME=true.
  --shard i/n Build only share i of n (0-based), split by reader code. Cloud
              Run's CLOUD_RUN_TASK_INDEX / CLOUD_RUN_TASK_COUNT set it too.
  --help      Show this message.
`;

const { values } = parseArgs({
  options: {
    readers: { type: "string" },
    date: { type: "string" },
    ai: { type: "boolean" },
    "sample-x": { type: "boolean" },
    concurrency: { type: "string" },
    resume: { type: "boolean" },
    shard: { type: "string" },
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
  ? {
      kind: baseStore.kind,
      listReaders: (o) => baseStore.listReaders(o),
      nextIssueNumber: (c, d) => baseStore.nextIssueNumber(c, d),
      saveIssue: async () => {},
      purgeExpired: async () => "retention: skipped (sample-X test run)",
      doneReaders: async () => new Set<string>(),
      expireSubscriptions: async () => [],
      saveDerivedInterests: async () => {},
      close: () => baseStore.close(),
    }
  : baseStore;
// One edition date for the whole run (and for a resumed retry of it).
const date = values.date ?? editionDate();
const storage = values["sample-x"] ? undefined : storageSettings();
const label = process.env.CLOUD_RUN_EXECUTION ? `${process.env.CLOUD_RUN_EXECUTION}-task${process.env.CLOUD_RUN_TASK_INDEX ?? 0}` : `local-${new Date().toISOString().replace(/[:.]/g, "-")}`;

// HEALTHCHECK_URL (e.g. a healthchecks.io check): "/start" now, the bare URL
// on success, "/fail" on failure. Best effort — never stops a run.
const healthUrl = process.env.HEALTHCHECK_URL?.trim().replace(/\/+$/, "");
const ping = async (suffix: "" | "/start" | "/fail") => {
  if (!healthUrl) return;
  await fetch(`${healthUrl}${suffix}`, { method: "POST", signal: AbortSignal.timeout(10_000) }).catch((err) => console.warn(`health ping ${suffix || "/ok"} failed (${String(err)})`));
};
await ping("/start");
// The admin page's health panel (lib/jobRuns.ts). Sample-X runs are tests: not recorded.
const job = values["sample-x"]
  ? unrecordedJob
  : await startJob("papers", { date, mode: editorial ? "ai" : "free", label, readers: values.readers ?? "active" });

let shard: { index: number; count: number };
try {
  shard = parseShard(values.shard, process.env.CLOUD_RUN_TASK_INDEX, process.env.CLOUD_RUN_TASK_COUNT);
} catch (err) {
  console.error(String(err instanceof Error ? err.message : err));
  await job.finish("failed", { error: String(err instanceof Error ? err.message : err) });
  await ping("/fail");
  process.exit(1);
}
const resume = values.resume === true || process.env.RUN_RESUME?.trim().toLowerCase() === "true";
const storeLabel = store.kind === "postgres" ? "the database" : "data/readers/*.json";

const requestedCodes = values.readers?.split(",").map((s) => s.trim()).filter(Boolean);
let readers: Reader[];
try {
  if (requestedCodes && requestedCodes.length > 0) {
    const all = await store.listReaders();
    const missing = requestedCodes.filter((code) => !all.some((r) => r.readerCode === code));
    if (missing.length > 0) {
      console.error(`No reader record found for: ${missing.join(", ")} (looked in ${storeLabel})`);
      await job.finish("failed", { error: `no reader record for ${missing.join(", ")}` });
      process.exit(1);
    }
    readers = requestedCodes.map((code) => all.find((r) => r.readerCode === code)!);
  } else {
    // A subscription whose paid period has ended gets no more papers until it's renewed.
    const expired = await store.expireSubscriptions();
    if (expired.length) console.log(`Subscriptions ended (paid period over, now awaiting renewal): ${expired.join(", ")}`);
    readers = await store.listReaders({ activeOnly: true });
  }
} catch (err) {
  // Without the reader list there's nothing to build. Fail loudly so the
  // operator alert fires, rather than silently producing zero papers.
  console.error(`Could not load readers from ${storeLabel}: ${String(err)}`);
  await job.finish("failed", { error: `could not load readers: ${String(err)}` });
  await store.close();
  await ping("/fail");
  process.exit(1);
}

if (readers.length === 0) {
  console.error("No readers to run (no active readers, and none named via --readers). Nothing to do.");
  await job.finish("failed", { error: "no active readers" });
  await ping("/fail");
  process.exit(1);
}

if (shard.count > 1) {
  const all = readers.length;
  readers = readers.filter((r) => shardOf(r.readerCode, shard.count) === shard.index);
  console.log(`Shard ${shard.index + 1} of ${shard.count}: ${readers.length} of ${all} reader(s)`);
}
if (resume) {
  const done = await store.doneReaders(date, Boolean(storage));
  const skipped = readers.filter((r) => done.has(r.readerCode));
  readers = readers.filter((r) => !done.has(r.readerCode));
  if (skipped.length) console.log(`Resuming: ${skipped.length} reader(s) already done for ${date}, skipped (${skipped.map((r) => r.readerCode).join(", ")})`);
}
if (readers.length === 0) {
  // A shard with nobody to build, or a retry after everything finished: nothing left to do is a success.
  console.log("Nothing left to build for this edition.");
  await job.finish("ok", { readers: 0, built: 0, fallback: 0, failed: 0, note: "nothing left to build" });
  await store.close();
  await ping("");
  process.exit(0);
}

console.log(`Atomik News — running ${readers.length} reader(s): ${readers.map((r) => r.readerCode).join(", ")}`);
console.log(`Store: ${store.kind === "postgres" ? "Postgres (DATABASE_URL)" : "local files (DATABASE_URL not set)"}`);
console.log(values.date ? `Edition date: ${values.date} (set with --date)` : `Edition date: ${date} (the reading morning, ${paperTimeZone()})`);
if (storage) console.log(`Storage: papers and run files go to the "${storage.bucket}" bucket as each reader finishes`);
console.log(editorial ? "Editorial: AI (real Claude API calls, real cost)" : "Editorial: source text only (free, no API calls)");
if (values["sample-x"]) console.log("X: SAMPLE POSTS (test run — fictional content, nothing recorded in the store)");

type RunStatus = "built" | "fallback" | "failed";
const summary: { readerCode: string; status: RunStatus; detail?: string; held?: string; ms: number; timings: StageTime[] }[] = [];
let totalCostUsd = 0;
let linksPagesWritten = 0;

const concurrencyRaw = values.concurrency ?? process.env.RUN_CONCURRENCY?.trim() ?? "16";
const concurrency = Number(concurrencyRaw);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) {
  console.error(`--concurrency / RUN_CONCURRENCY="${concurrencyRaw}" is invalid — a whole number from 1 to 64`);
  await job.finish("failed", { error: `invalid concurrency "${concurrencyRaw}"` });
  process.exit(1);
}
const workers = Math.min(concurrency, readers.length);
console.log(`Readers built ${workers > 1 ? `${workers} at a time` : "one at a time"}`);

// One reader, start to finish: its log lines are prefixed "[R007]" and its stages timed.
async function buildOne(reader: Reader, index: number, engine: LayoutEngine): Promise<void> {
  const started = performance.now();
  const simulateFailure = index === 0 ? (process.env.SIMULATE_FAILURE as "ingest" | "editorial" | undefined) : undefined;
  const { result: status, timings } = await withReader(reader.readerCode, async () => {
    console.log(`started (${reader.name})`);
    if (simulateFailure) console.log(`[TEST MODE] Simulating a ${simulateFailure} failure for this reader only...`);
    try {
      const result = await runPipelineForReader(reader, { simulateFailure, date, editorial, sampleX: values["sample-x"], store, engine });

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
        console.log(`  Links page: ${result.linksUrl} (${linksSettings()?.host === "website" ? "stored; the website serves it" : "deployed after the last reader"})`);
      }
      if (result.persistError) {
        console.log(`  WARNING: paper built but not recorded in the ${store.kind} store: ${result.persistError}`);
        process.exitCode = 1;
      }
      if (result.uploadError) {
        console.log(`  WARNING: paper built but not stored: ${result.uploadError}`);
        process.exitCode = 1;
      }
      if (result.held) console.log(`  HELD by the release gate (not emailed): ${result.held}`);
      return { status: (result.usedFallback ? "fallback" : "built") as RunStatus, detail: result.fallbackReason, held: result.held };
    } catch (err) {
      // Should be unreachable — the pipeline has its own fallback — but one
      // reader's unexpected crash must not take down the rest of the night.
      console.error(`  UNEXPECTED FAILURE: ${String(err)}`);
      await store
        .saveIssue({ readerCode: reader.readerCode, date, status: "failed", fallbackReason: String(err) })
        .catch((e) => console.error(`  (also couldn't record the failure: ${String(e)})`));
      return { status: "failed" as RunStatus, detail: String(err) };
    }
  });
  const ms = performance.now() - started;
  summary.push({ readerCode: reader.readerCode, ...status, ms, timings });
  console.log(`[${reader.readerCode}] done in ${formatMs(ms)} (${summary.length} of ${readers.length})`);
}

const runStarted = performance.now();
const engine = await LayoutEngine.open();
const engines = [engine, ...(await Promise.all(Array.from({ length: workers - 1 }, () => engine.fork())))];
try {
  let next = 0;
  await Promise.all(
    engines.map(async (e) => {
      while (next < readers.length) {
        const i = next++;
        await buildOne(readers[i], i, e);
      }
    })
  );
} finally {
  for (const e of engines.slice(1)) await e.close().catch(() => {});
  await engine.close();
}
const runMs = performance.now() - runStarted;
summary.sort((a, b) => a.readerCode.localeCompare(b.readerCode));

const built = summary.filter((s) => s.status === "built").length;
const fallback = summary.filter((s) => s.status === "fallback").length;
const failed = summary.filter((s) => s.status === "failed").length;
const held = summary.filter((s) => s.held);
console.log(`\n=== Run summary ===`);
for (const s of summary) console.log(`  ${s.readerCode}: ${s.status}${s.held ? " (HELD by the release gate)" : ""}${s.detail ? ` — ${s.detail}` : ""}`);
console.log(`\nBuilt: ${built}  Fallback: ${fallback}  Failed: ${failed}${held.length ? `  Held: ${held.length}` : ""}  (of ${summary.length} reader(s))`);
console.log(`Feeds fetched: ${feedsFetched()} (each once, shared across readers)`);

// Timings (user decision, 2026-10-02): the run, each reader, and where the time goes.
const perReader = summary.map((s) => s.ms);
const avgMs = perReader.reduce((n, ms) => n + ms, 0) / Math.max(1, perReader.length);
const stageTotals = new Map<string, number>();
for (const s of summary) for (const t of s.timings) stageTotals.set(t.stage, (stageTotals.get(t.stage) ?? 0) + t.ms);
console.log(`\n=== Timing ===`);
console.log(`Run: ${formatMs(runMs)} wall-clock for ${summary.length} reader(s), ${workers} at a time`);
console.log(`Per reader: average ${formatMs(avgMs)}, slowest ${formatMs(Math.max(0, ...perReader))}`);
if (stageTotals.size) console.log(`Average per reader by stage: ${timingsLine([...stageTotals].map(([stage, ms]) => ({ stage, ms: ms / summary.length })))}`);
// What 100 readers would take at this pace: batches of `workers`, each about one average reader long.
const projected100 = Math.ceil(100 / concurrency) * avgMs;
console.log(`At this pace, 100 readers ${concurrency} at a time ≈ ${formatMs(projected100)} (the brief's window is 90m)`);
console.log(editorial ? `Total cost: $${totalCostUsd.toFixed(4)} — measured from actual API usage` : "Cost: $0 (no API calls made)");

// Tonight's links pages go live in one Cloudflare Pages deployment, before the
// papers are printed — every page's QR code points at one.
// (Hosted on the website instead, each page is already in storage.)
const links = linksSettings();
if (links?.cloudflare && linksPagesWritten > 0) {
  const pruned = await pruneLinksSite().catch(() => 0);
  const error = await deployLinksSite(links.cloudflare);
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
if (failed > 0) process.exitCode = 1;
const xCostUsd = summary.reduce((n, s) => n + (xSpendFor(s.readerCode)?.costUsd ?? 0), 0);
await job.finish(process.exitCode ? "failed" : "ok", {
  readers: summary.length,
  built,
  fallback,
  failed,
  // Papers the release gate held (lib/gate.ts): saved, not emailed; the operator is alerted.
  held: held.length,
  heldReaders: held.map((s) => ({ readerCode: s.readerCode, reason: s.held })),
  costUsd: Number(totalCostUsd.toFixed(4)),
  xCostUsd: Number(xCostUsd.toFixed(4)),
  seconds: Math.round(runMs / 1000),
});
// Anything that needs the operator's attention goes out now, not at the next collection (lib/notify.ts).
if (!values["sample-x"]) console.log(await runAlertChecks());
await store.close();

// The run's whole log, next to its papers (npm run report reads it) — and in storage on hosted runs.
const runLog = capturedLog().join("\n") + "\n";
await writeFile(path.resolve("data/output", `${date}-run.log`), runLog, "utf-8").catch(() => {});
if (storage) await putObject(storage, objectKeys.runLog(date, label), runLog, "text/plain; charset=utf-8").catch((err) => console.warn(`run log not stored (${String(err)})`));
await ping(process.exitCode ? "/fail" : "");

// Everything is awaited above; a feed download's leftover open connection
// mustn't keep the run (or its scheduled job) alive.
process.exit(process.exitCode ?? 0);
