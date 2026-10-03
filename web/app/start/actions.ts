"use server";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { createSubscriber, ensureAccount } from "@/lib/subscribers";
import { readProfileForm, type FormState } from "@/lib/profileForm";

// Set up a paper and ask to subscribe. The reader waits as "pending" until an
// admin activates the subscription (no payment gateway yet): nothing is built
// or spent before then.
export async function startSubscription(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser("/start");
  const account = await ensureAccount(user.id, user.email);
  if (account.readerCode) redirect("/account");
  const parsed = await readProfileForm(form, user.id, { requireTerms: true });
  if (!parsed.ok) return parsed.state;
  await createSubscriber(account, parsed.value);
  redirect("/account?welcome=1");
}
