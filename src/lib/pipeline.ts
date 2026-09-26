import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import type { CheckResult, Edition, FactCheckStats, Reader, SourceItem } from "../types/index.js";
import { SHARED_FEEDS } from "../ingest/config.js";
import { ingestAll } from "../ingest/index.js";
import { fetchAllFeeds } from "../ingest/rss.js";
import { buildEdition, buildFallbackEdition } from "../editorial/index.js";
import { buildAIEdition, EditorialStageError, type FactCheckRevision } from "../editorial/ai.js";
import { renderEditionToPdf } from "../render/index.js";
import { runChecks } from "../checks/index.js";
import { summarizeUsage, type ApiCallUsage, type UsageSummary } from "./usage.js";
import { FileStore } from "../store/file.js";
import type { Store } from "../store/index.js";

// Stage 1 / Step 8: orchestrates one reader end to end, with fallback logic
// so "no reader is ever skipped" (the brief's guarantee) actually holds —
// not just in the mock editorial stage, but if ingestion itself fails too.
// Step 9 (full CLI) will call this per reader instead of duplicating it.

export interface PipelineResult {
  reader: Reader;
  edition: Edition;
  items: SourceItem[];
  checks: CheckResult[];
  pageCount: number;
  pdfPath: string;
  editionPath: string;
  checksPath: string;
  usedFallback: boolean;
  fallbackReason?: string;
  factCheckRevisions?: FactCheckRevision[];
  factCheckAuditPath?: string;
  usage?: UsageSummary;
  usagePath?: string;
  // Set when the paper was built but recording it in the store failed —
  // the PDF still exists, so the reader isn't skipped, but the run should
  // surface it.
  persistError?: string;
}

export interface PipelineOptions {
  outDir?: string;
  // Test-only hooks to prove the fallback path actually triggers, rather
  // than just trusting it would. Never set outside test-fixtures/.
  simulateFailure?: "ingest" | "editorial";
  // Labels the edition/output filenames with this date instead of today.
  // Honest limitation: Stage 1 has no persisted per-night source archive,
  // so this only relabels a fresh live fetch — it does NOT actually
  // regenerate a genuinely past night's paper from that night's data. Real
  // regeneration-from-history is a Stage 2 item once nightly runs persist.
  date?: string;
  // "mock" (default): Stage 1's deterministic, zero-cost editorial stage —
  // never makes an API call. "ai": Stage 1.5's real Claude pipeline (select
  // -> write -> fact-check), which DOES cost real money per run. Defaults
  // to "mock" so a plain runPipelineForReader() call can never accidentally
  // spend anything — the caller must explicitly opt in.
  editorialMode?: "mock" | "ai";
  // Where readers' issue history is read from and each night's issue is
  // recorded (src/store/). Defaults to the local-files store.
  store?: Store;
}

function isCriticallyBroken(edition: Edition, pageCount: number): string | null {
  if (pageCount !== 4) return `PDF has ${pageCount} page(s), expected exactly 4`;
  if (edition.page1.lead.sourceIds.length === 0) return "lead story is a placeholder (no eligible item)";
  if (edition.page4.deepDive.sourceIds.length === 0) return "deep-dive story is a placeholder (no eligible item)";
  return null;
}

// Brief's masthead spec: "reader name, reader code, issue number and date."
// A store failure here must not cost the reader their paper — the masthead
// simply omits the number.
async function issueNumberOrUndefined(store: Store, readerCode: string, date: string): Promise<number | undefined> {
  try {
    return await store.nextIssueNumber(readerCode, date);
  } catch (err) {
    console.warn(`pipeline(${readerCode}): couldn't compute issue number (${String(err)}) — masthead will omit it`);
    return undefined;
  }
}

async function ingestSharedOnly(reader: Reader): Promise<SourceItem[]> {
  // Last-resort path when ingestAll() itself threw: bypass every per-reader
  // and personal source entirely, go straight to the shared RSS pool.
  const { items } = await fetchAllFeeds(SHARED_FEEDS, reader.readerCode);
  return items;
}

async function renderAndCount(
  edition: Edition,
  reader: Reader,
  items: SourceItem[],
  pdfPath: string
): Promise<number> {
  await renderEditionToPdf(edition, reader, items, pdfPath);
  const pdfBytes = await readFile(pdfPath);
  const pdfDoc = await PDFDocument.load(pdfBytes);
  return pdfDoc.getPageCount();
}

export async function runPipelineForReader(
  reader: Reader,
  options: PipelineOptions = {}
): Promise<PipelineResult> {
  const outDir = path.resolve(options.outDir ?? "data/output");
  await mkdir(outDir, { recursive: true });
  const store = options.store ?? new FileStore(outDir);

  let items: SourceItem[];
  let usedFallback = false;
  let fallbackReason: string | undefined;

  try {
    if (options.simulateFailure === "ingest") {
      throw new Error("simulated ingestion failure (test-only)");
    }
    items = await ingestAll(reader);
  } catch (err) {
    console.warn(`pipeline(${reader.readerCode}): ingestion failed (${String(err)}) — falling back to shared-only sources`);
    usedFallback = true;
    fallbackReason = `ingestion failed: ${String(err)}`;
    items = await ingestSharedOnly(reader);
  }

  const mode = options.editorialMode ?? "mock";
  let edition: Edition;
  let factCheckStats: FactCheckStats | undefined;
  let factCheckRevisions: FactCheckRevision[] | undefined;
  let apiUsage: ApiCallUsage[] | undefined;
  try {
    if (options.simulateFailure === "editorial") {
      throw new Error("simulated editorial-stage failure (test-only)");
    }
    if (usedFallback) {
      // Fallback always stays on the deterministic mock path, even in "ai"
      // mode — if the AI path is what's failing (rate limit, bad key), the
      // fallback must not depend on it too. See buildFallbackEdition's docs.
      edition = await buildFallbackEdition(reader, items, options.date);
    } else if (mode === "ai") {
      const result = await buildAIEdition(reader, items, options.date);
      edition = result.edition;
      factCheckStats = result.factCheckStats;
      factCheckRevisions = result.factCheckRevisions;
      apiUsage = result.usage;
    } else {
      edition = await buildEdition(reader, items, options.date);
    }
  } catch (err) {
    console.warn(`pipeline(${reader.readerCode}): editorial stage failed (${String(err)}) — falling back`);
    usedFallback = true;
    fallbackReason = fallbackReason ?? `editorial stage failed: ${String(err)}`;
    // A real run confirmed this matters: the editorial stage can throw
    // AFTER already making billed API calls (e.g. select succeeds, write
    // fails validation) — EditorialStageError carries that already-spent
    // usage so it's still reported, instead of silently reading as $0.
    if (err instanceof EditorialStageError) apiUsage = err.partialUsage;
    edition = await buildFallbackEdition(reader, items, options.date);
  }

  edition.issueNumber = await issueNumberOrUndefined(store, reader.readerCode, edition.date);

  const pdfPath = path.join(outDir, `${edition.date}-${reader.readerCode}.pdf`);
  let pageCount = await renderAndCount(edition, reader, items, pdfPath);

  const brokenReason = isCriticallyBroken(edition, pageCount);
  if (brokenReason && !usedFallback) {
    console.warn(`pipeline(${reader.readerCode}): primary edition critically broken (${brokenReason}) — rebuilding as fallback`);
    usedFallback = true;
    fallbackReason = brokenReason;
    edition = await buildFallbackEdition(reader, items, options.date);
    edition.issueNumber = await issueNumberOrUndefined(store, reader.readerCode, edition.date);
    pageCount = await renderAndCount(edition, reader, items, pdfPath);
    factCheckStats = undefined; // fallback never fact-checked
    factCheckRevisions = undefined;
  }

  const itemsById = new Map(items.map((i) => [i.id, i]));
  const checks = runChecks(edition, pageCount, itemsById, factCheckStats);

  const editionPath = path.join(outDir, `${edition.date}-${reader.readerCode}-edition.json`);
  await writeFile(editionPath, JSON.stringify(edition, null, 2), "utf-8");
  const checksPath = path.join(outDir, `${edition.date}-${reader.readerCode}-checks.json`);
  await writeFile(checksPath, JSON.stringify(checks, null, 2), "utf-8");

  let factCheckAuditPath: string | undefined;
  if (factCheckRevisions) {
    // Audit trail (fix requested after the first successful AI run only
    // reported a revision COUNT): what fact-check actually changed, per
    // story, so a high removal rate can be inspected, not just trusted.
    factCheckAuditPath = path.join(outDir, `${edition.date}-${reader.readerCode}-factcheck-audit.json`);
    await writeFile(factCheckAuditPath, JSON.stringify(factCheckRevisions, null, 2), "utf-8");
  }

  let usage: UsageSummary | undefined;
  let usagePath: string | undefined;
  if (apiUsage) {
    // Real measured cost (fix requested after every prior run just said
    // "check your Anthropic console"): summed from response.usage on every
    // actual API call this run made, priced with verified current rates
    // (src/lib/usage.ts) — not estimated.
    usage = summarizeUsage(apiUsage);
    usagePath = path.join(outDir, `${edition.date}-${reader.readerCode}-usage.json`);
    await writeFile(usagePath, JSON.stringify(usage, null, 2), "utf-8");
  }

  let persistError: string | undefined;
  try {
    await store.saveIssue({
      readerCode: reader.readerCode,
      date: edition.date,
      issueNumber: edition.issueNumber,
      status: usedFallback ? "fallback" : "built",
      fallbackReason,
      pageCount,
      pdfPath,
      checks,
      factCheck: factCheckStats,
      usage,
      edition,
      items,
    });
  } catch (err) {
    persistError = String(err);
    console.warn(`pipeline(${reader.readerCode}): paper built but not recorded in the ${store.kind} store (${persistError})`);
  }

  return {
    reader,
    edition,
    items,
    checks,
    pageCount,
    pdfPath,
    editionPath,
    checksPath,
    usedFallback,
    fallbackReason,
    factCheckRevisions,
    factCheckAuditPath,
    usage,
    usagePath,
    persistError,
  };
}
