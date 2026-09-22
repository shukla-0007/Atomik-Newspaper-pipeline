import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SourceItem } from "../types/index.js";
import { FEEDS } from "./config.js";
import { ingestEmails } from "./email.js";
import { fetchAllFeeds } from "./rss.js";

const RAW_DIR = path.resolve("data/raw");

// Stage 1 / Step 2: RSS ingestion (implemented).
// Stage 1 / Step 3: local email intake stub (implemented — reads .eml fixtures).
export async function ingestAll(readerId: string): Promise<SourceItem[]> {
  const { items: rssItems, errors } = await fetchAllFeeds(FEEDS, readerId);
  const emailItems = await ingestEmails(readerId);

  if (errors.length > 0) {
    console.warn(`ingest: ${errors.length} feed(s) failed:`);
    for (const e of errors) console.warn(`  - ${e.feed}: ${e.error}`);
  }

  const items = [...rssItems, ...emailItems];
  await persistRaw(readerId, items);
  return items;
}

async function persistRaw(readerId: string, items: SourceItem[]): Promise<void> {
  await mkdir(RAW_DIR, { recursive: true });
  const date = new Date().toISOString().slice(0, 10);
  const outPath = path.join(RAW_DIR, `${date}-${readerId}.json`);
  await writeFile(outPath, JSON.stringify(items, null, 2), "utf-8");
}
