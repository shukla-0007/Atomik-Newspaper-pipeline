import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Reader, SourceItem } from "../types/index.js";
import { stableHash } from "../lib/text.js";

// TEST RUNS ONLY. Loads fictional sample X posts (test-fixtures/x/) in place
// of live X, so page 2 can be built and tested before a real X token is
// attached (user decision, 2026-09-26). Enabled only by the --sample-x CLI
// flag; a run using them never records issues in the store (see run.ts), so
// sample content can't be mistaken for — or numbered as — a real paper.

interface SamplePost {
  id: string;
  handle: string;
  hoursAgo: number;
  text: string;
  link?: { title: string; description?: string };
}

const FIXTURE = path.resolve("test-fixtures/x/sample-posts.json");

export async function sampleXForReader(reader: Reader, now = new Date()): Promise<SourceItem[]> {
  const { posts } = JSON.parse(await readFile(FIXTURE, "utf-8")) as { posts: SamplePost[] };
  return posts.map((p) => ({
    id: stableHash("x-sample", p.id),
    source: "x" as const,
    readerId: reader.readerCode,
    url: `https://example.com/sample-x/${p.handle}/${p.id}`,
    author: `@${p.handle}`,
    publication: "X",
    publishedAt: new Date(now.getTime() - p.hoursAgo * 3_600_000).toISOString(),
    // Same shape as live X items (see x.ts withLinkContext).
    text: p.link ? `${p.text}\n[Linked page: ${[p.link.title, p.link.description].filter(Boolean).join(" — ")}]` : p.text,
  }));
}
