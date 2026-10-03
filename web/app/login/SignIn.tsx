"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

// Two steps: send a code to the email, then check it. Supabase Auth creates
// the account on first sign-in; the session lands in cookies the server reads.
const RESEND_AFTER_S = 60; // Supabase's default: one code a minute per address

export function SignIn({ next }: { next: string }) {
  const router = useRouter();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  useEffect(() => {
    if (step === "code") codeRef.current?.focus();
  }, [step]);

  async function sendCode(e?: React.FormEvent) {
    e?.preventDefault();
    setError(undefined);
    setBusy(true);
    const { error } = await createClient().auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: true } });
    setBusy(false);
    if (error) {
      setError(error.status === 429 ? "Too many codes asked for — please wait a minute and try again." : `We couldn't send a code: ${error.message}`);
      return;
    }
    setStep("code");
    setCode("");
    setWait(RESEND_AFTER_S);
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    setBusy(true);
    const { error } = await createClient().auth.verifyOtp({ email: email.trim(), token: code.trim(), type: "email" });
    if (error) {
      setBusy(false);
      setError("That code didn't work — check it, or ask for a new one.");
      return;
    }
    router.replace(next);
    router.refresh();
  }

  if (step === "email") {
    return (
      <form className="panel stack" onSubmit={sendCode}>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" type="email" required autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "Sending…" : "Email me a code"}
        </button>
      </form>
    );
  }

  return (
    <form className="panel stack" onSubmit={verify}>
      <p className="sans small">
        We sent a six-digit code to <strong>{email}</strong>. It works for an hour.
      </p>
      <div className="field">
        <label htmlFor="code">Code</label>
        <input
          ref={codeRef}
          id="code"
          type="text"
          required
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          style={{ letterSpacing: "0.4em", fontSize: "1.3rem" }}
        />
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button className="btn" type="submit" disabled={busy || code.length !== 6}>
        {busy ? "Checking…" : "Sign in"}
      </button>
      <p className="hint">
        {wait > 0 ? (
          `No code? You can ask for another in ${wait}s.`
        ) : (
          <>
            No code?{" "}
            <button type="button" className="linkish" onClick={() => sendCode()}>
              Send another
            </button>
          </>
        )}{" "}
        ·{" "}
        <button type="button" className="linkish" onClick={() => setStep("email")}>
          Use a different email
        </button>
      </p>
    </form>
  );
}
