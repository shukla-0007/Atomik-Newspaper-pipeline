import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { CheckResult, Reader, SourceItem } from "../types/index.js";
import type { Paper } from "../render/v2/types.js";

// Replay bundles (2026-10-26, Status item 68). Everything a paper was built
// from, saved with it, so any later change to the code can be run on every
// real paper for free (test-fixtures/replay-test.ts, npm run test:replay):
// the reader's items with their story ids, which had a picture, the writer's
// draft and the other editorial stages' records, the paper the editorial stage
// returned (before arranging), the shortened sentences, and the printed paper.
// Before this, a hosted run kept only the printed paper; its items were
// deleted after 8 days (RAW_RETENTION_HOURS) and its draft never left the
// container, so a fix could only be tested on the next paid run.
//
// Gzipped JSON, ~0.3 MB a paper. Never picture data, only picture addresses.

export const REPLAY_VERSION = 1;

export interface ReplayBundle {
  version: number;
  date: string;
  readerCode: string;
  reader: Reader; // as the paper was printed for (interests used, X handle)
  mode: "ai" | "free" | "fallback";
  items: SourceItem[]; // the reader's items, with story ids
  pictured: string[]; // ids of items with a print-quality picture tonight
  editorial?: unknown; // the AI stage's records: draft, guard logs, refill output, story groups
  editorialPaper?: Paper; // what the editorial stage returned, before arranging (picture addresses only)
  shortened?: Record<string, string | null>; // "maxWords|sentence" -> the rewrite (null: refused)
  printed: Paper; // the paper as printed
  checks: CheckResult[];
  gate: { notes: string[]; held?: string };
  source?: string; // where the bundle came from, when it wasn't saved by the run itself (npm run replay:save)
}

export const replayFileName = (date: string, readerCode: string) => `${date}-${readerCode}-replay.json.gz`;

export function encodeReplay(b: ReplayBundle): Buffer {
  return gzipSync(Buffer.from(JSON.stringify(b)), { level: 9 });
}

export function decodeReplay(buf: Buffer): ReplayBundle {
  const b = JSON.parse(gunzipSync(buf).toString("utf-8")) as ReplayBundle;
  if (!b || typeof b !== "object" || !Array.isArray(b.items) || !b.printed) throw new Error("not a replay bundle");
  return b;
}

export async function writeReplay(file: string, b: ReplayBundle): Promise<number> {
  await mkdir(path.dirname(file), { recursive: true });
  const body = encodeReplay(b);
  await writeFile(file, body);
  return body.length;
}

export async function readReplay(file: string): Promise<ReplayBundle> {
  return decodeReplay(await readFile(file));
}
