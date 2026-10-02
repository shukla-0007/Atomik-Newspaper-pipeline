import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Reader, SourceItem } from "../types/index.js";
import { lookbackHours, sharedFeeds, youtubeFeedsForReader } from "./config.js";
import { loadCollected } from "./collected.js";
import { timed } from "../lib/runContext.js";
import { ingestEmails } from "./email.js";
import { fetchAllFeeds } from "./rss.js";
import { fetchXForReader } from "./x.js";
import { sampleXForReader } from "./sampleX.js";

const RAW_DIR = path.resolve("data/raw");

// Stage 1 / Step 2: RSS ingestion (implemented).
// Stage 1 / Step 3: local email intake stub (implemented — reads .eml fixtures).
// Stage 1 / Step 4: per-reader YouTube channels now come from the reader
// record, instead of the shared static list.
// X ingestion (built ahead of X_API_BEARER_TOKEN being attached — see
// ./x.ts): fetchXForReader already degrades to [] whenever the reader has no
// X handle, X_INGEST_ENABLED isn't "true", or the token is missing, so this
// call is always safe to make and never spends anything by default. All X
// settings come from .env (see .env.example).
export interface IngestOptions {
  sampleX?: boolean; // TEST RUNS ONLY: fictional sample posts instead of live X (see ./sampleX.ts)
}

// The week's collected feed items (src/ingest/collected.ts), read once per run
// and shared by every reader. A collection that can't be read leaves just
// tonight's fetch — the paper still builds.
let collectedOnce: Promise<SourceItem[]> | undefined;
function collectedWeek(): Promise<SourceItem[]> {
  collectedOnce ??= loadCollected(new Date(Date.now() - lookbackHours("rss") * 3_600_000)).catch((err) => {
    console.warn(`ingest: the week's collected items couldn't be read (${String(err)}) — using tonight's feeds only`);
    return [];
  });
  return collectedOnce;
}

/** Shared web items for a reader: the week's collection plus a fresh fetch (newer copies win). */
export async function sharedItems(reader: Reader, extraFeeds = youtubeFeedsForReader(reader.youtubeChannelIds)): Promise<{ items: SourceItem[]; errors: { feed: string; error: string }[] }> {
  const [collected, fresh] = await Promise.all([collectedWeek(), fetchAllFeeds([...sharedFeeds(), ...extraFeeds], reader.readerCode)]);
  const byId = new Map(collected.map((i) => [i.id, { ...i, readerId: reader.readerCode }]));
  const before = byId.size;
  for (const i of fresh.items) byId.set(i.id, i);
  if (collected.length) console.log(`ingest(rss): ${byId.size} web item(s) this week — ${before} collected, ${byId.size - before} more from tonight's fetch`);
  return { items: [...byId.values()], errors: fresh.errors };
}

export async function ingestAll(reader: Reader, opts: IngestOptions = {}): Promise<SourceItem[]> {
  const { items: feedItems, errors } = await timed("ingest: web", () => sharedItems(reader));
  // Email intake is a later stage (pilot inputs: X + RSS, decided 2026-09-26).
  // Until then only the local .eml test fixtures exist, and they must not end
  // up in pilot papers — so email is off unless EMAIL_INGEST_ENABLED=true.
  const emailItems = process.env.EMAIL_INGEST_ENABLED?.trim() === "true" ? await ingestEmails(reader.readerCode) : [];
  const xItems = await timed("ingest: X", () => (opts.sampleX ? sampleXForReader(reader) : fetchXForReader(reader)));

  if (errors.length > 0) {
    console.warn(`ingest: ${errors.length} feed(s) failed:`);
    for (const e of errors) console.warn(`  - ${e.feed}: ${e.error}`);
  }

  const items = [...feedItems, ...emailItems, ...xItems];
  await persistRaw(reader.readerCode, items);
  return items;
}

async function persistRaw(readerCode: string, items: SourceItem[]): Promise<void> {
  await mkdir(RAW_DIR, { recursive: true });
  const date = new Date().toISOString().slice(0, 10);
  const outPath = path.join(RAW_DIR, `${date}-${readerCode}.json`);
  await writeFile(outPath, JSON.stringify(items, null, 2), "utf-8");
}
