import "server-only";
import { notFound, redirect } from "next/navigation";
import { createClient } from "./supabase/server";

// Who is signed in. Checked by every private page and every server action
// (they can be called directly, not just from the website's own forms).
// getUser() asks Supabase Auth itself, so a forged cookie can't pass.

export interface SessionUser {
  id: string;
  email: string;
}

export async function currentUser(): Promise<SessionUser | undefined> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  const u = data.user;
  return u?.email ? { id: u.id, email: u.email.toLowerCase() } : undefined;
}

export async function requireUser(next = "/account"): Promise<SessionUser> {
  const user = await currentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  return user;
}

// Admins: the comma-separated emails in ADMIN_EMAILS (server-only setting).
export function isAdmin(email: string): boolean {
  const admins = (process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  return admins.includes(email.toLowerCase());
}

/** Signed in AND an admin — anyone else gets a plain 404, as if the page didn't exist. */
export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser("/admin");
  if (!isAdmin(user.email)) notFound();
  return user;
}
