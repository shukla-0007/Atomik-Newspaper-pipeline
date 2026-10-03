import "server-only";
import { Client } from "@xdevplatform/xdk";
import { db } from "./db";
import { normalizeHandle } from "./validate";

// Checks that an X handle is a real, public account before a paper is built
// from it (the pipeline reads who it follows and their public posts). Each
// lookup is billed by X (about $0.01), so a person gets CHECKS_PER_DAY of
// them. Without X_API_BEARER_TOKEN (local development) the handle's format is
// checked but not X itself.

const CHECKS_PER_DAY = 10;

export type HandleCheck = { ok: true; handle: string; name?: string; checked: boolean } | { ok: false; error: string };

export async function checkHandle(userId: string, raw: string): Promise<HandleCheck> {
  const handle = normalizeHandle(raw);
  if (!handle) return { ok: false, error: "That doesn't look like an X handle — it's 1-15 letters, numbers or underscores, like @atomiknews." };
  const token = process.env.X_API_BEARER_TOKEN?.trim();
  if (!token) return { ok: true, handle, checked: false };

  const { rows } = await db().query<{ n: number }>(
    "select count(*)::int as n from x_handle_checks where user_id = $1 and checked_at > now() - interval '1 day'",
    [userId]
  );
  if (rows[0].n >= CHECKS_PER_DAY) return { ok: false, error: "That's a lot of handle checks for one day — please try again tomorrow, or write to us." };

  let found = false;
  try {
    const res = await new Client({ bearerToken: token }).users.getByUsername(handle, { userFields: ["name", "protected"] });
    const user = res.data;
    found = Boolean(user?.id);
    if (!user?.id) return { ok: false, error: `We couldn't find @${handle} on X. Check the spelling?` };
    if (user.protected) return { ok: false, error: `@${handle} is a private account. Your paper is built from public posts, so the account needs to be public.` };
    return { ok: true, handle: user.username ?? handle, name: user.name?.trim() || undefined, checked: true };
  } catch (err) {
    console.error(`X handle check failed for @${handle}: ${String(err)}`);
    return { ok: false, error: "We couldn't reach X to check that handle just now. Please try again in a minute." };
  } finally {
    await db().query("insert into x_handle_checks (user_id, handle, found) values ($1, $2, $3)", [userId, handle, found]).catch(() => {});
  }
}
