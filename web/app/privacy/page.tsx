import type { Metadata } from "next";

export const metadata: Metadata = { title: "Privacy" };

// PLACEHOLDER: the real privacy policy must be written (and reviewed) before
// launch. What it has to cover is listed below from what the system actually does.
export default function Privacy() {
  return (
    <main>
      <div className="wrap stack" style={{ maxWidth: "44rem" }}>
        <div className="page-title">
          <span className="kicker">Privacy</span>
          <h1>Your data</h1>
        </div>
        <div className="notice warn">
          <strong>Draft — the full policy is being written.</strong>
          <span>In short, here is what Atomik News keeps and why.</span>
        </div>
        <ul className="stack" style={{ paddingLeft: "1.2rem" }}>
          <li>Your email, to sign you in and to reach you about your subscription.</li>
          <li>Your paper settings: the name printed on your paper, your X handle, your topics, writing style and time zone.</li>
          <li>With your agreement, your public X profile and posts and the public accounts you follow, read each week to choose and write your paper.</li>
          <li>Your papers and the sources they were built from. The source material is deleted after about a week; the papers are kept for your account.</li>
        </ul>
      </div>
    </main>
  );
}
