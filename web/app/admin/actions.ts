"use server";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { changeSubscription } from "@/lib/subscribers";

// What an admin can do to a subscription (lib/lifecycle.ts). Activating or
// extending stands in for the payment gateway until one is chosen: the admin
// confirms the payment and grants that many months.
const ADMIN_ACTIONS = ["activate", "extend", "pause", "resume", "cancel"] as const;

export async function adminChange(form: FormData): Promise<void> {
  const admin = await requireAdmin();
  const readerCode = String(form.get("readerCode") ?? "");
  const action = String(form.get("action") ?? "");
  const months = Math.min(24, Math.max(1, Number(form.get("months")) || 1));
  if (!/^[A-Za-z0-9_-]+$/.test(readerCode) || !ADMIN_ACTIONS.includes(action as (typeof ADMIN_ACTIONS)[number])) return;
  await changeSubscription(readerCode, action as (typeof ADMIN_ACTIONS)[number], admin.email, months);
  revalidatePath("/admin");
}
