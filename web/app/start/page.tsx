import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { ensureAccount } from "@/lib/subscribers";
import { timeZoneList } from "@/app/components/ProfileFields";
import { StartForm } from "./StartForm";

export const metadata: Metadata = { title: "Set up your paper" };

export default async function StartPage() {
  const user = await requireUser("/start");
  const account = await ensureAccount(user.id, user.email);
  if (account.readerCode) redirect("/account");
  return (
    <main>
      <div className="wrap">
        <div className="page-title">
          <span className="kicker">Set up your paper</span>
          <h1>Tell us what to print</h1>
          <p>Five short questions. You can change all of it later from your account.</p>
        </div>
        <StartForm timeZones={timeZoneList()} email={user.email} />
      </div>
    </main>
  );
}
