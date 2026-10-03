import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// The pipeline's storage bucket (src/lib/storage.ts in the pipeline): papers
// and links pages. Read with the server-only secret key; readers get a PDF
// through a short-lived signed link, never the bucket itself.

let _client: SupabaseClient | undefined;
function client(): SupabaseClient {
  _client ??= createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _client;
}

const bucket = () => process.env.STORAGE_BUCKET?.trim() || "editions";

/** A links page's HTML, or undefined if there's no such page. */
export async function linksPage(slug: string): Promise<string | undefined> {
  const { data, error } = await client().storage.from(bucket()).download(`links/${slug}.html`);
  if (error || !data) return undefined;
  return data.text();
}

/** A link to a stored PDF that works for five minutes. */
export async function signedPdfUrl(objectKey: string, downloadName: string): Promise<string | undefined> {
  const { data, error } = await client().storage.from(bucket()).createSignedUrl(objectKey, 300, { download: downloadName });
  return error ? undefined : data.signedUrl;
}
