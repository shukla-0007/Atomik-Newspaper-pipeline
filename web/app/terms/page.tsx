import type { Metadata } from "next";

export const metadata: Metadata = { title: "Terms" };

// PLACEHOLDER: the real terms must be written (and reviewed) before launch.
export default function Terms() {
  return (
    <main>
      <div className="wrap" style={{ maxWidth: "44rem" }}>
        <div className="page-title">
          <span className="kicker">Terms</span>
          <h1>Terms of subscription</h1>
        </div>
        <div className="notice warn">
          <strong>Draft — not yet in force.</strong>
          <span>The full terms are being written. Until they&rsquo;re published here, write to us with any question before subscribing.</span>
        </div>
      </div>
    </main>
  );
}
