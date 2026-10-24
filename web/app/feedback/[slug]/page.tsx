import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LINKS_SLUG } from "@/lib/feedbackForm";
import { feedbackOf, paperBySlug } from "@/lib/feedback";
import { FeedbackForm } from "@/app/components/FeedbackForm";
import { sendPaperFeedback } from "./actions";

export const metadata: Metadata = { title: "Tell us what you think", robots: { index: false } };

const edition = (d: string) => new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));

// Opened from the paper (its links page). Like the links page, it shows no
// reader name, and never what was sent before: anyone holding the paper can open it.
export default async function PaperFeedbackPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ sent?: string; error?: string }> }) {
  const [{ slug }, { sent, error }] = await Promise.all([params, searchParams]);
  if (!LINKS_SLUG.test(slug)) notFound();
  const paper = await paperBySlug(slug);
  if (!paper) notFound();
  const already = Boolean(await feedbackOf(paper.readerCode, paper.editionDate));

  return (
    <main>
      <div className="wrap stack-lg" style={{ maxWidth: "42rem" }}>
        <div className="page-title" style={{ marginBottom: 0 }}>
          <span className="kicker">Atomik News</span>
          <h1>Tell us what you think</h1>
          <p className="sans small">About your paper of {edition(paper.editionDate)}. Every answer shapes the next issues.</p>
        </div>
        {sent ? (
          <div className="notice ok" role="status">
            <strong>Thank you.</strong>
            <span>We read every one. You can send it again to change it.</span>
          </div>
        ) : already ? (
          <div className="notice" role="status">
            <span>Feedback for this paper is already in. Sending again replaces it.</span>
          </div>
        ) : null}
        {error && (
          <div className="notice warn" role="alert">
            Choose how the paper was, from &ldquo;Loved it&rdquo; to &ldquo;Not for me&rdquo;.
          </div>
        )}
        <FeedbackForm action={sendPaperFeedback} hidden={{ slug }} />
        <p className="sans small muted">
          <a href={`/l/${slug}`}>Back to every link in this edition</a>
        </p>
      </div>
    </main>
  );
}
