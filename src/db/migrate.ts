import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { closePool, pool, withTransaction } from "./client.js";

// Applies db/migrations/*.sql in filename order, each once, each in its own
// transaction. Applied files are recorded in schema_migrations, so re-running
// is safe. Never edit an applied migration — add a new numbered file instead.
//
//   npm run db:migrate

const MIGRATIONS_DIR = path.resolve("db/migrations");

async function main(): Promise<void> {
  if (existsSync(".env")) process.loadEnvFile();

  await pool().query(`
    create table if not exists schema_migrations (
      filename   text primary key,
      applied_at timestamptz not null default now()
    )`);
  await pool().query("alter table schema_migrations enable row level security");

  const applied = new Set(
    (await pool().query<{ filename: string }>("select filename from schema_migrations")).rows.map((r) => r.filename)
  );
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();

  let count = 0;
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf-8");
    await withTransaction(async (client) => {
      await client.query(sql);
      await client.query("insert into schema_migrations (filename) values ($1)", [file]);
    });
    console.log(`applied ${file}`);
    count++;
  }
  console.log(count === 0 ? "database already up to date" : `${count} migration(s) applied`);
}

main()
  .catch((err) => {
    console.error(`migration failed: ${String(err)}`);
    process.exitCode = 1;
  })
  .finally(() => closePool());
