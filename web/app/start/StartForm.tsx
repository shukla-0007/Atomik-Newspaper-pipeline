"use client";
import { useActionState } from "react";
import Link from "next/link";
import { ProfileFields } from "@/app/components/ProfileFields";
import { SubmitButton } from "@/app/components/SubmitButton";
import { formatInr, PLAN } from "@/lib/plan";
import type { FormState } from "@/lib/profileForm";
import { startSubscription } from "./actions";

export function StartForm({ timeZones, email }: { timeZones: string[]; email: string }) {
  const [state, action] = useActionState<FormState, FormData>(startSubscription, {});
  const termsError = state.errors?.terms;
  return (
    <form action={action} noValidate>
      {state.message && (
        <div className="notice" role="alert" style={{ marginBottom: "1.5rem" }}>
          {state.message}
        </div>
      )}
      <ProfileFields
        state={state}
        timeZones={timeZones}
        initial={{ name: "", xHandle: "", interests: "", topicsToSkip: "", tone: "", timeZone: "Asia/Kolkata", xConsent: false }}
      />
      <section className="form-section">
        <div className="form-section-head">
          <span className="num">06</span>
          <h2>Subscribe</h2>
        </div>
        <div className="form-section-body">
          <div className="panel stack" style={{ maxWidth: "34rem" }}>
            <div>
              <span className="label">Monthly</span>
              <p style={{ fontFamily: "var(--font-display), Georgia, serif", fontSize: "2rem", lineHeight: 1.1 }}>
                {formatInr(PLAN.priceInr)} <span className="muted sans small">/ {PLAN.period}</span>
              </p>
            </div>
            <p className="sans small">
              A printed paper every week for <strong>{email}</strong>. We don&rsquo;t take payment online yet: we&rsquo;ll confirm your subscription with you, and your first paper is made the Sunday after.
            </p>
            <label className="check">
              <input type="checkbox" name="terms" aria-invalid={termsError ? true : undefined} />
              <span>
                I accept the <Link href="/terms">terms</Link> and the <Link href="/privacy">privacy policy</Link>.
              </span>
            </label>
            {termsError && <p className="error">{termsError}</p>}
            <SubmitButton pendingText="Checking your details…">Request my subscription</SubmitButton>
          </div>
        </div>
      </section>
    </form>
  );
}
