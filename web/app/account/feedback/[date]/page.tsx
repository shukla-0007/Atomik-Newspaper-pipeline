import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { ensureAccount, issueFor } from "@/lib/subscribers";
import { feedbackOf } from "@/lib/feedback";
import { FeedbackForm } from "@/app/components/FeedbackForm";
import { sendMyFeedback } from "../../actions";

export const metadata: Metadata = { title: "Your feedback", robots: { index: false } };

const edition = (d: string) => new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));

// A signed-in reader's feedback on one of their own papers.
export default async function MyFeedbackPage({ params, searchParams }: { params: Promise<{ date: string }>; searchParams: Promise<{ sent?: string; error?: string }> }) {
  const user = await requireUser("/account");
  const account = await ensureAccount(user.id, user.email);
  if (!account.readerCode) redirect("/start");
  const [{ date }, { sent, error }] = await Promise.all([params, searchParams]);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) notFound();
  const issue = await issueFor(account.readerCode, date);
  if (!issue || issue.status === "failed") notFound();
  const existing = await feedbackOf(account.readerCode, date);

  return (
    <main>
      <div className="wrap stack-lg" style={{ maxWidth: "42rem" }}>
        <div className="page-title" style={{ marginBottom: 0 }}>
          <span className="kicker">
            <a href="/account">Your paper</a> / Feedback
          </span>
          <h1>Your paper of {edition(date)}</h1>
          <p className="sans small">Tell us what worked and what didn&rsquo;t. Every answer shapes the next issues.</p>
        </div>
        {sent && (
          <div className="notice ok" role="status">
            <strong>Thank you.</strong>
            <span>
              Saved. <a href="/account">Back to your papers</a>
            </span>
          </div>
        )}
        {error && (
          <div className="notice warn" role="alert">
            Choose how the paper was, from &ldquo;Loved it&rdquo; to &ldquo;Not for me&rdquo;.
          </div>
        )}
        <FeedbackForm action={sendMyFeedback} existing={existing} hidden={{ date }} />
      </div>
    </main>
  );
}
