import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import type { CheckResult, Edition, Reader, SourceItem } from "../types/index.js";
import { SHARED_FEEDS } from "../ingest/config.js";
import { ingestAll } from "../ingest/index.js";
import { fetchAllFeeds } from "../ingest/rss.js";
import { buildEdition, buildFallbackEdition } from "../editorial/index.js";
import { renderEditionToPdf } from "../render/index.js";
import { runChecks } from "../checks/index.js";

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
}

function isCriticallyBroken(edition: Edition, pageCount: number): string | null {
  if (pageCount !== 4) return `PDF has ${pageCount} page(s), expected exactly 4`;
  if (edition.page1.lead.sourceIds.length === 0) return "lead story is a placeholder (no eligible item)";
  if (edition.page4.deepDive.sourceIds.length === 0) return "deep-dive story is a placeholder (no eligible item)";
  return null;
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

  let edition: Edition;
  try {
    if (options.simulateFailure === "editorial") {
      throw new Error("simulated editorial-stage failure (test-only)");
    }
    edition = usedFallback
      ? await buildFallbackEdition(reader, items, options.date)
      : await buildEdition(reader, items, options.date);
  } catch (err) {
    console.warn(`pipeline(${reader.readerCode}): editorial stage failed (${String(err)}) — falling back`);
    usedFallback = true;
    fallbackReason = fallbackReason ?? `editorial stage failed: ${String(err)}`;
    edition = await buildFallbackEdition(reader, items, options.date);
  }

  const pdfPath = path.join(outDir, `${edition.date}-${reader.readerCode}.pdf`);
  let pageCount = await renderAndCount(edition, reader, items, pdfPath);

  const brokenReason = isCriticallyBroken(edition, pageCount);
  if (brokenReason && !usedFallback) {
    console.warn(`pipeline(${reader.readerCode}): primary edition critically broken (${brokenReason}) — rebuilding as fallback`);
    usedFallback = true;
    fallbackReason = brokenReason;
    edition = await buildFallbackEdition(reader, items, options.date);
    pageCount = await renderAndCount(edition, reader, items, pdfPath);
  }

  const itemsById = new Map(items.map((i) => [i.id, i]));
  const checks = runChecks(edition, pageCount, itemsById);

  const editionPath = path.join(outDir, `${edition.date}-${reader.readerCode}-edition.json`);
  await writeFile(editionPath, JSON.stringify(edition, null, 2), "utf-8");
  const checksPath = path.join(outDir, `${edition.date}-${reader.readerCode}-checks.json`);
  await writeFile(checksPath, JSON.stringify(checks, null, 2), "utf-8");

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
  };
}
