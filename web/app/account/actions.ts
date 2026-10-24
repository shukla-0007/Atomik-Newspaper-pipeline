"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { changeSubscription, ensureAccount, issueFor, readerProfile, updateProfile } from "@/lib/subscribers";
import { saveFeedback } from "@/lib/feedback";
import { parseFeedback } from "@/lib/feedbackForm";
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

// A reader's feedback on one of their own papers (lib/feedback.ts).
export async function sendMyFeedback(form: FormData): Promise<void> {
  const { readerCode } = await myReaderCode();
  const date = String(form.get("date") ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
  const issue = await issueFor(readerCode, date);
  if (!issue || issue.status === "failed") return;
  const parsed = parseFeedback({ rating: form.get("rating"), comment: form.get("comment") });
  if (!parsed.ok) redirect(`/account/feedback/${date}?error=rating`);
  await saveFeedback(readerCode, date, parsed.value, "account");
  revalidatePath("/account");
  revalidatePath("/admin");
  redirect(`/account/feedback/${date}?sent=1`);
}
