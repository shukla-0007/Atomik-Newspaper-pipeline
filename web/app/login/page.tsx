import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/session";
import { safeNext } from "@/lib/validate";
import { SignIn } from "./SignIn";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next);
  if (await currentUser()) redirect(next);
  return (
    <main>
      <div className="wrap" style={{ maxWidth: "30rem" }}>
        <div className="page-title">
          <span className="kicker">Sign in or sign up</span>
          <h1>Your paper starts here</h1>
          <p>Enter your email and we&rsquo;ll send you a six-digit code. New here? The same code creates your account.</p>
        </div>
        <SignIn next={next} />
      </div>
    </main>
  );
}
