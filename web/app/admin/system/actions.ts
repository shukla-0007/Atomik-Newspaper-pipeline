"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/session";
import { dateIn, parseTopUp } from "@/lib/opsMath";
import { addTopUpRow, deleteTopUpRow } from "@/lib/operations";

// The top-up log (user decision, 2026-10-24): credit the operator added to
// Claude or X, so the page can estimate what's left. Admins only, like every
// action under /admin (server actions can be called directly).

export async function addTopUp(form: FormData): Promise<void> {
  const admin = await requireAdmin();
  const parsed = parseTopUp(
    { service: form.get("service"), amount: form.get("amount"), paidOn: form.get("paidOn"), note: form.get("note") },
    dateIn("Asia/Kolkata", new Date())
  );
  if (!parsed.ok) redirect(`/admin/system?topup=${parsed.error}#credit`);
  await addTopUpRow(parsed.value, admin.email);
  revalidatePath("/admin/system");
  redirect("/admin/system?topup=saved#credit");
}

export async function deleteTopUp(form: FormData): Promise<void> {
  await requireAdmin();
  const id = String(form.get("id") ?? "");
  if (!/^\d{1,18}$/.test(id)) return;
  await deleteTopUpRow(id);
  revalidatePath("/admin/system");
}
