import pg from "pg";

// Postgres connection for the pilot (Supabase in production, the
// docker-compose Postgres 17 locally). Read lazily: .env loads at CLI
// startup, after module imports are evaluated.
//
// Supabase notes (verified against Supabase's connection docs, 2026-09-26):
//   - GitHub's hosted runners are IPv4-only and Supabase's direct connection
//     is IPv6, so DATABASE_URL must be the "Session pooler" string (port 5432,
//     user postgres.<project-ref>). Transaction mode (6543) doesn't support
//     prepared statements.
//   - Supabase's server certificate is signed by Supabase's own CA, which
//     Node doesn't trust by default. Put that CA certificate's PEM text
//     (Supabase dashboard -> Database settings -> SSL) in DATABASE_CA_CERT so
//     the connection is encrypted AND verified. Without it, the connection
//     string's own settings apply (local dev: no SSL).

// Return DATE columns as "YYYY-MM-DD" strings. pg's default turns them into
// JS Dates at local midnight, which shifts the day in some time zones.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

let _pool: pg.Pool | undefined;

/**
 * A PEM certificate whose line breaks were lost is rebuilt, so Node can read
 * it: written as literal "\n", or folded into spaces — which is what a
 * multi-line double-quoted value in a GitHub workflow file becomes, and what
 * some settings forms do (2026-10-03: the collect job failed with
 * "self-signed certificate in certificate chain" because of exactly that).
 */
export function normalizePem(raw: string): string {
  return raw
    .trim()
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g, (pem, label: string, body: string) => {
      if (body.trim().includes("\n")) return pem; // still has its line breaks: left as it is
      const lines = body.replace(/\s+/g, "").match(/.{1,64}/g) ?? [];
      return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----`;
    });
}

export function databaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function pool(): pg.Pool {
  if (!_pool) {
    const connectionString = process.env.DATABASE_URL?.trim();
    if (!connectionString) throw new Error("DATABASE_URL not set");
    const raw = process.env.DATABASE_CA_CERT?.trim();
    const ca = raw ? normalizePem(raw) : undefined;
    _pool = new pg.Pool({
      connectionString,
      ...(ca ? { ssl: { ca, rejectUnauthorized: true } } : {}),
      max: 10, // readers saved in parallel (run.ts); Supabase free tier's pooler allows far more
    });
  }
  return _pool;
}

export async function closePool(): Promise<void> {
  if (_pool) {
    await _pool.end();
    _pool = undefined;
  }
}

export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool().connect();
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
