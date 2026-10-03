import { createBrowserClient } from "@supabase/ssr";

// Supabase Auth in the browser: only the sign-in form uses it (send a code, check it).
export function createClient() {
  return createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!);
}
