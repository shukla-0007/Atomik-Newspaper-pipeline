import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Reader, SourceItem } from "../types/index.js";
import { SHARED_FEEDS, youtubeFeedsForReader } from "./config.js";
import { ingestEmails } from "./email.js";
import { fetchAllFeeds } from "./rss.js";

const RAW_DIR = path.resolve("data/raw");

// Stage 1 / Step 2: RSS ingestion (implemented).
// Stage 1 / Step 3: local email intake stub (implemented — reads .eml fixtures).
// Stage 1 / Step 4: per-reader YouTube channels now come from the reader
// record, instead of the shared static list.
export async function ingestAll(reader: Reader): Promise<SourceItem[]> {
  const feeds = [...SHARED_FEEDS, ...youtubeFeedsForReader(reader.youtubeChannelIds)];
  const { items: feedItems, errors } = await fetchAllFeeds(feeds, reader.readerCode);
  const emailItems = await ingestEmails(reader.readerCode);

  if (errors.length > 0) {
    console.warn(`ingest: ${errors.length} feed(s) failed:`);
    for (const e of errors) console.warn(`  - ${e.feed}: ${e.error}`);
  }

  const items = [...feedItems, ...emailItems];
  await persistRaw(reader.readerCode, items);
  return items;
}

async function persistRaw(readerCode: string, items: SourceItem[]): Promise<void> {
  await mkdir(RAW_DIR, { recursive: true });
  const date = new Date().toISOString().slice(0, 10);
  const outPath = path.join(RAW_DIR, `${date}-${readerCode}.json`);
  await writeFile(outPath, JSON.stringify(items, null, 2), "utf-8");
}
