import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Object storage for hosted runs (user decision, 2026-10-03: the pipeline runs
// on Cloud Run Jobs, whose disk is gone when the run ends). Each reader's PDF,
// run files and links page are uploaded to Supabase Storage as soon as that
// reader is built, so a crashed run can resume and the website can serve them.
// One private bucket (STORAGE_BUCKET, default "editions"):
//   papers/<date>/<reader>/<date>-<reader>.pdf       the paper
//   papers/<date>/<reader>/<file>                    its run files (paper, checks, usage, …)
//   links/<slug>.html                                its links page (the website serves it)
//   runs/<date>/<label>.log                          the run's log
// Off unless SUPABASE_URL and SUPABASE_SECRET_KEY are set: local runs keep
// their files in data/output only. The secret key is the server-only one —
// it bypasses access rules, so it never leaves the pipeline or the website's server.

export interface StorageSettings {
  url: string;
  secretKey: string;
  bucket: string;
}

export function storageSettings(): StorageSettings | undefined {
  const url = process.env.SUPABASE_URL?.trim();
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!url || !secretKey) return undefined;
  return { url: url.replace(/\/+$/, ""), secretKey, bucket: process.env.STORAGE_BUCKET?.trim() || "editions" };
}

export const objectKeys = {
  pdf: (date: string, readerCode: string) => `papers/${date}/${readerCode}/${date}-${readerCode}.pdf`,
  runFile: (date: string, readerCode: string, name: string) => `papers/${date}/${readerCode}/${name}`,
  linksPage: (slug: string) => `links/${slug}.html`,
  runLog: (date: string, label: string) => `runs/${date}/${label}.log`,
};

let _client: SupabaseClient | undefined;
function client(s: StorageSettings): SupabaseClient {
  _client ??= createClient(s.url, s.secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
  return _client;
}

/** Uploads (or replaces) one object; tried twice. Throws with the storage error. */
export async function putObject(s: StorageSettings, key: string, body: Buffer | string, contentType: string): Promise<void> {
  let last: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { error } = await client(s).storage.from(s.bucket).upload(key, body, { contentType, upsert: true });
    if (!error) return;
    last = error;
  }
  throw new Error(`storage upload of ${key} failed: ${(last as Error)?.message ?? String(last)}`);
}

/** A link that downloads one object for `seconds` (the bucket stays private). */
export async function signedUrl(s: StorageSettings, key: string, seconds: number, downloadName?: string): Promise<string> {
  const { data, error } = await client(s).storage.from(s.bucket).createSignedUrl(key, seconds, downloadName ? { download: downloadName } : undefined);
  if (error || !data?.signedUrl) throw new Error(`couldn't sign ${key}: ${error?.message ?? "no link returned"}`);
  return data.signedUrl;
}

/** Creates the bucket if it doesn't exist yet (private). Returns what it did. */
export async function ensureBucket(s: StorageSettings): Promise<"exists" | "created"> {
  const existing = await client(s).storage.getBucket(s.bucket);
  if (existing.data) return "exists";
  const { error } = await client(s).storage.createBucket(s.bucket, { public: false });
  if (error) throw new Error(`couldn't create storage bucket "${s.bucket}": ${error.message}`);
  return "created";
}
