import { existsSync } from "node:fs";
import { closePool, pool } from "./client.js";
import { summarizeUsage, type ApiCallUsage } from "../lib/usage.js";

// One-off: papers recorded before 2026-10-24 have their Claude calls but not
// the per-stage split the admin page's spending panel shows (lib/usage.ts
// byStage). This adds it from the calls already saved. Changes nothing else;
// safe to run again (only rows without the split are touched).
//
//   npm run db:backfill-stages

if (existsSync(".env")) process.loadEnvFile();

try {
  const { rows } = await pool().query<{ id: string; calls: ApiCallUsage[] }>(
    "select id, usage->'calls' as calls from issues where usage is not null and usage->'byStage' is null"
  );
  for (const r of rows) {
    const { byStage } = summarizeUsage(r.calls ?? []);
    await pool().query("update issues set usage = usage || jsonb_build_object('byStage', $2::jsonb) where id = $1", [r.id, JSON.stringify(byStage)]);
  }
  console.log(`per-stage costs added to ${rows.length} paper(s)`);
} catch (err) {
  console.error(`backfill failed: ${String(err)}`);
  process.exitCode = 1;
} finally {
  await closePool();
}
