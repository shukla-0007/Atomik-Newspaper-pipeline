import { existsSync } from "node:fs";
import { loadAllReaders } from "../lib/readers.js";
import { closePool, withTransaction } from "./client.js";

// Copies data/readers/*.json into the readers table. Once readers live in
// the database, the database is the source of truth (edit them in
// Supabase's table editor), so by default this only ADDS readers that don't
// exist yet and never overwrites edits. Pass --overwrite to replace existing
// rows with the JSON versions.
//
//   npm run db:import-readers [-- --overwrite]

async function main(): Promise<void> {
  if (existsSync(".env")) process.loadEnvFile();
  const overwrite = process.argv.includes("--overwrite");
  const readers = await loadAllReaders();

  const results = await withTransaction(async (client) => {
    const out: string[] = [];
    for (const r of readers) {
      const { rowCount } = await client.query(
        `insert into readers (reader_code, name, plus_address, time_zone, interests, topics_to_skip, tone,
                              x_handle, youtube_channel_ids, status, forward_confirmed)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         on conflict (reader_code) do ${
           overwrite
             ? `update set name = excluded.name, plus_address = excluded.plus_address,
                  time_zone = excluded.time_zone, interests = excluded.interests,
                  topics_to_skip = excluded.topics_to_skip, tone = excluded.tone,
                  x_handle = excluded.x_handle, youtube_channel_ids = excluded.youtube_channel_ids,
                  status = excluded.status, forward_confirmed = excluded.forward_confirmed,
                  updated_at = now()`
             : "nothing"
         }`,
        [
          r.readerCode,
          r.name,
          r.plusAddress || null,
          r.timeZone,
          r.interests,
          r.topicsToSkip,
          r.tone,
          r.xHandle?.replace(/^@/, "") || null,
          r.youtubeChannelIds,
          r.status,
          r.forwardConfirmed,
        ]
      );
      out.push(`${r.readerCode}: ${rowCount === 1 ? (overwrite ? "written" : "added") : "already exists, left unchanged"}`);
    }
    return out;
  });
  for (const line of results) console.log(line);
}

main()
  .catch((err) => {
    console.error(`import failed: ${String(err)}`);
    process.exitCode = 1;
  })
  .finally(() => closePool());
