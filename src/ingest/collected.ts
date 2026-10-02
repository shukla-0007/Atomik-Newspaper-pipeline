import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SourceItem } from "../types/index.js";
import { databaseConfigured, pool } from "../db/client.js";

// The week's shared feed items (user decision, 2026-10-02). Most feeds hold
// only hours to a couple of days of items (measured that day: The Verge's 10
// items covered 5 hours, Techmeme's 7, TechCrunch's a day), so a weekly paper
// built from one fetch would miss most of the week. `npm run collect` runs
// every 4 hours and keeps what it reads here; the weekly build reads the week
// back. Postgres (table collected_items) when DATABASE_URL is set, else a
// local JSON file. Shared feeds only — nothing personal is collected.

const FILE = path.resolve("data/collected/items.json");
type FileRow = { collectedAt: string; item: SourceItem };

async function readFileRows(): Promise<Record<string, FileRow>> {
  return JSON.parse(await readFile(FILE, "utf-8").catch(() => "{}")) as Record<string, FileRow>;
}

/** Stores items (an item already stored is updated, keeping when it was first collected). */
export async function saveCollected(items: SourceItem[], now = new Date()): Promise<{ added: number; total: number }> {
  const unique = [...new Map(items.map((i) => [i.id, { ...i, readerId: "" }])).values()];
  if (databaseConfigured()) {
    if (!unique.length) return { added: 0, total: 0 };
    const { rows } = await pool().query<{ inserted: boolean }>(
      `insert into collected_items (item_id, source, url, published_at, item)
       select * from unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::jsonb[])
       on conflict (item_id) do update set item = excluded.item, url = excluded.url, published_at = excluded.published_at
       returning (xmax = 0) as inserted`,
      [unique.map((i) => i.id), unique.map((i) => i.source), unique.map((i) => i.url ?? null), unique.map((i) => i.publishedAt), unique.map((i) => JSON.stringify(i))]
    );
    return { added: rows.filter((r) => r.inserted).length, total: rows.length };
  }
  const rows = await readFileRows();
  let added = 0;
  for (const item of unique) {
    if (!rows[item.id]) added++;
    rows[item.id] = { collectedAt: rows[item.id]?.collectedAt ?? now.toISOString(), item };
  }
  await mkdir(path.dirname(FILE), { recursive: true });
  await writeFile(FILE, JSON.stringify(rows), "utf-8");
  return { added, total: unique.length };
}

/** Collected items published since `since`, oldest first. */
export async function loadCollected(since: Date): Promise<SourceItem[]> {
  if (databaseConfigured()) {
    const { rows } = await pool().query<{ item: SourceItem }>("select item from collected_items where published_at >= $1 order by published_at", [since.toISOString()]);
    return rows.map((r) => r.item);
  }
  const rows = await readFileRows();
  return Object.values(rows)
    .map((r) => r.item)
    .filter((i) => Date.parse(i.publishedAt) >= since.getTime())
    .sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
}

/** Deletes items collected more than `hours` ago. Returns how many. */
export async function purgeCollected(hours: number, now = new Date()): Promise<number> {
  if (databaseConfigured()) {
    const r = await pool().query("delete from collected_items where collected_at < now() - make_interval(hours => $1)", [hours]);
    return r.rowCount ?? 0;
  }
  const rows = await readFileRows();
  const cutoff = now.getTime() - hours * 3_600_000;
  const kept = Object.fromEntries(Object.entries(rows).filter(([, r]) => Date.parse(r.collectedAt) >= cutoff));
  const removed = Object.keys(rows).length - Object.keys(kept).length;
  if (removed) await writeFile(FILE, JSON.stringify(kept), "utf-8");
  return removed;
}
