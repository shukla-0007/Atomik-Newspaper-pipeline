import { COMMENT_MAX, RATINGS } from "@/lib/feedbackForm";
import { SubmitButton } from "./SubmitButton";

// The feedback form for one paper: from the paper's links page (no sign-in)
// and from the account page. The page passes in the action that saves it.
export function FeedbackForm({
  action,
  existing,
  hidden,
}: {
  action: (form: FormData) => Promise<void>;
  existing?: { rating: number; comment: string | null };
  hidden?: Record<string, string>;
}) {
  return (
    <form action={action} className="panel stack">
      {Object.entries(hidden ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <fieldset className="choices" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="label" style={{ marginBottom: "0.6rem" }}>
          How was this paper?
        </legend>
        {RATINGS.map((r) => (
          <label className="choice" key={r.value}>
            <input type="radio" name="rating" value={r.value} required defaultChecked={existing?.rating === r.value} />
            <strong>{r.label}</strong>
            <span>{r.hint}</span>
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor="comment">
          What worked, what didn&rsquo;t, what you&rsquo;d like more or less of <span className="muted">(optional)</span>
        </label>
        <textarea id="comment" name="comment" maxLength={COMMENT_MAX} defaultValue={existing?.comment ?? ""} placeholder="The deep dive was great; less crypto, more Indian startups…" />
      </div>
      <div>
        <SubmitButton pendingText="Sending…">{existing ? "Update my feedback" : "Send feedback"}</SubmitButton>
      </div>
    </form>
  );
}
