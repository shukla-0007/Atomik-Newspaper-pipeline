"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { LINKS_SLUG, parseFeedback } from "@/lib/feedbackForm";
import { paperBySlug, saveFeedback } from "@/lib/feedback";

// Feedback sent from the paper itself: its links page's unguessable name is
// the key, as for the links page (no sign-in on a phone just to rate a paper).
export async function sendPaperFeedback(form: FormData): Promise<void> {
  const slug = String(form.get("slug") ?? "");
  if (!LINKS_SLUG.test(slug)) return;
  const paper = await paperBySlug(slug);
  if (!paper) return;
  const parsed = parseFeedback({ rating: form.get("rating"), comment: form.get("comment") });
  if (!parsed.ok) redirect(`/feedback/${slug}?error=rating`);
  await saveFeedback(paper.readerCode, paper.editionDate, parsed.value, "paper");
  revalidatePath("/admin");
  redirect(`/feedback/${slug}?sent=1`);
}
