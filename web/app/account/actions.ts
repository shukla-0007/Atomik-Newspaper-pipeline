"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { changeSubscription, ensureAccount, readerProfile, updateProfile } from "@/lib/subscribers";
import { readProfileForm, type FormState } from "@/lib/profileForm";

async function myReaderCode(): Promise<{ readerCode: string; userId: string }> {
  const user = await requireUser("/account");
  const account = await ensureAccount(user.id, user.email);
  if (!account.readerCode) redirect("/start");
  return { readerCode: account.readerCode, userId: user.id };
}

export async function saveProfile(_prev: FormState, form: FormData): Promise<FormState> {
  const { readerCode, userId } = await myReaderCode();
  const current = await readerProfile(readerCode);
  const parsed = await readProfileForm(form, userId, { requireTerms: false, currentHandle: current?.xHandle });
  if (!parsed.ok) return parsed.state;
  await updateProfile(readerCode, parsed.value, userId);
  revalidatePath("/account");
  return { saved: true, message: "Saved. Your next paper uses these settings." };
}

// Pause, resume, cancel, or subscribe again — what the reader can do themselves (lib/lifecycle.ts).
const READER_ACTIONS = ["pause", "resume", "cancel", "resubscribe"] as const;

export async function changeMySubscription(form: FormData): Promise<void> {
  const { readerCode } = await myReaderCode();
  const action = String(form.get("action"));
  if (!READER_ACTIONS.includes(action as (typeof READER_ACTIONS)[number])) return;
  await changeSubscription(readerCode, action as (typeof READER_ACTIONS)[number], "reader");
  revalidatePath("/account");
}
