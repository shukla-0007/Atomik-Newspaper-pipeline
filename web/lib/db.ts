import "server-only";
import pg from "pg";
import { normalizePem } from "./pem";

// The same Postgres database the pipeline uses (Supabase). Only server code
// touches it: the browser never talks to the database. On Vercel, DATABASE_URL
// is Supabase's transaction pooler string (port 6543) — serverless functions
// open and drop connections constantly, which is what the pooler is for. The
// CA certificate makes the connection verified as well as encrypted (as in
// the pipeline's src/db/client.ts).

pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value); // "YYYY-MM-DD", never shifted by a time zone

let _pool: pg.Pool | undefined;

export function db(): pg.Pool {
  if (!_pool) {
    const connectionString = process.env.DATABASE_URL?.trim();
    if (!connectionString) throw new Error("DATABASE_URL not set");
    const raw = process.env.DATABASE_CA_CERT?.trim();
    const ca = raw ? normalizePem(raw) : undefined;
    _pool = new pg.Pool({ connectionString, ...(ca ? { ssl: { ca, rejectUnauthorized: true } } : {}), max: 3, idleTimeoutMillis: 10_000 });
  }
  return _pool;
}

export async function transaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
