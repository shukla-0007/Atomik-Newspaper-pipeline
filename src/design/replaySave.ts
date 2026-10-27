// Saves replay bundles (lib/replay.ts) for papers already in the database and
// storage, into data/replay/ (not committed: it holds real people's posts).
// Read-only on the database and storage.
//
//   npm run replay:save -- --date 2026-10-26 [--readers R000,R001]
//
// A paper whose run saved its own bundle (since 2026-10-26) is downloaded as
// is. An older one is rebuilt from what's left: the printed paper (storage),
// its checks (database) and its items (database — kept only 8 days, so save
// a week's papers before then). Such a bundle has no draft and no paper
// before arranging, so the replay test runs the release gate on the printed paper.
import path from "node:path";
import { parseArgs } from "node:util";
import type { Reader, SourceItem } from "../types/index.js";
import type { Paper } from "../render/v2/types.js";
import { pool, closePool } from "../db/client.js";
import { openStore } from "../store/index.js";
import { storageSettings } from "../lib/storage.js";
import { createClient } from "@supabase/supabase-js";
import { decodeReplay, REPLAY_VERSION, replayFileName, writeReplay, type ReplayBundle } from "../lib/replay.js";
import { writeFile, mkdir } from "node:fs/promises";

process.loadEnvFile?.();
const { values } = parseArgs({ options: { date: { type: "string" }, readers: { type: "string" }, out: { type: "string" } } });
if (!values.date || !/^\d{4}-\d{2}-\d{2}$/.test(values.date)) {
  console.error("Usage: npm run replay:save -- --date YYYY-MM-DD [--readers R000,R001] [--out data/replay]");
  process.exit(1);
}
const date = values.date;
const outDir = path.resolve(values.out ?? "data/replay");
const storage = storageSettings();
if (!storage) {
  console.error("Storage isn't set up (SUPABASE_URL / SUPABASE_SECRET_KEY): nothing to read the papers from.");
  process.exit(1);
}
const sb = createClient(storage.url, storage.secretKey, { auth: { persistSession: false } });
const download = async (key: string): Promise<Buffer | undefined> => {
  const { data, error } = await sb.storage.from(storage.bucket).download(key);
  return error || !data ? undefined : Buffer.from(await data.arrayBuffer());
};

const wanted = values.readers ? new Set(values.readers.split(",").map((r) => r.trim())) : undefined;
const store = openStore();
const readers = new Map((await store.listReaders()).map((r) => [r.readerCode, r]));
const { rows: issues } = await pool().query<{ reader_code: string; status: string; pdf_object: string | null; checks: unknown; derived: string[] | null }>(
  `select i.reader_code, i.status, i.pdf_object, i.checks, r.derived_interests as derived
     from issues i join readers r using (reader_code)
    where i.edition_date = $1 order by i.reader_code`,
  [date]
);
await mkdir(outDir, { recursive: true });
let saved = 0;
for (const issue of issues) {
  const code = issue.reader_code;
  if (wanted && !wanted.has(code)) continue;
  const prefix = `papers/${date}/${code}/${date}-${code}`;
  const file = path.join(outDir, replayFileName(date, code));
  // The run's own bundle, when it saved one.
  const own = await download(`${prefix}-replay.json.gz`);
  if (own) {
    decodeReplay(own); // checks it reads
    await writeFile(file, own);
    console.log(`${code}: the run's own bundle, ${Math.round(own.length / 1024)} KB`);
    saved++;
    continue;
  }
  const paperBuf = await download(`${prefix}-paper.json`);
  if (!paperBuf) {
    console.warn(`${code}: no printed paper in storage — skipped`);
    continue;
  }
  const printed = JSON.parse(paperBuf.toString("utf-8")) as Paper;
  // Items: the web items' full records while they're still collected, the rest as stored with the issue.
  const { rows } = await pool().query<{ item_id: string; source: string; url: string | null; author: string | null; title: string | null; body: string; published_at: Date | null; item: SourceItem | null }>(
    `select s.item_id, s.source, s.url, s.author, s.title, s.body, s.published_at, c.item
       from source_items s left join collected_items c on c.item_id = s.item_id
      where s.reader_code = $1 and s.edition_date = $2`,
    [code, date]
  );
  if (!rows.length) {
    console.warn(`${code}: its items are gone (kept 8 days) — skipped`);
    continue;
  }
  const items: SourceItem[] = rows.map((r) =>
    r.item
      ? { ...r.item, id: r.item_id, readerId: code }
      : {
          id: r.item_id,
          source: r.source as SourceItem["source"],
          readerId: code,
          url: r.url ?? undefined,
          author: r.author ?? "",
          publishedAt: (r.published_at ?? new Date(0)).toISOString(),
          title: r.title ?? undefined,
          text: r.body,
          publication: r.source === "x" ? "X" : undefined,
        }
  );
  const base = readers.get(code);
  if (!base) {
    console.warn(`${code}: reader not found — skipped`);
    continue;
  }
  const reader: Reader = { ...base, interests: base.interests.length ? base.interests : issue.derived ?? [], name: printed.front.masthead.readerName || base.name };
  const bundle: ReplayBundle = {
    version: REPLAY_VERSION,
    date,
    readerCode: code,
    reader,
    mode: issue.status === "fallback" ? "fallback" : "ai",
    items,
    pictured: [],
    printed,
    checks: Array.isArray(issue.checks) ? (issue.checks as ReplayBundle["checks"]) : [],
    gate: { notes: [] },
    source: `rebuilt by replay:save on ${new Date().toISOString().slice(0, 10)} from the printed paper and the stored items (no draft)`,
  };
  const bytes = await writeReplay(file, bundle);
  console.log(`${code}: rebuilt from the printed paper and ${items.length} items (${items.filter((i) => i.source === "x").length} X posts), ${Math.round(bytes / 1024)} KB`);
  saved++;
}
await store.close();
await closePool().catch(() => {});
console.log(`${saved} bundle(s) in ${path.relative(process.cwd(), outDir)}`);
