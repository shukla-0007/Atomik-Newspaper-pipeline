import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { ensureAccount, issuesOf, readerProfile, subscriptionOf, type Subscription } from "@/lib/subscribers";
import { ratedDates } from "@/lib/feedback";
import { stars } from "@/lib/feedbackForm";
import { formatInr, PLAN } from "@/lib/plan";
import { hasLapsed } from "@/lib/lifecycle";
import { SubmitButton } from "@/app/components/SubmitButton";
import { timeZoneList } from "@/app/components/ProfileFields";
import { changeMySubscription } from "./actions";
import { SettingsForm } from "./SettingsForm";

export const metadata: Metadata = { title: "Your paper" };

const day = (iso: string) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" }).format(new Date(iso));
const edition = (date: string) => new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));

function SubscriptionPanel({ sub, email }: { sub: Subscription; email: string }) {
  const lapsed = hasLapsed(sub.status, sub.currentPeriodEnd, new Date());
  const act = (action: string, label: string, pending: string, cls = "btn btn-quiet") => (
    <form action={changeMySubscription}>
      <input type="hidden" name="action" value={action} />
      <SubmitButton className={cls} pendingText={pending}>
        {label}
      </SubmitButton>
    </form>
  );
  const cancel = (
    <details>
      <summary className="linkish sans small" style={{ listStyle: "none", display: "inline" }}>
        {sub.status === "awaiting_payment" ? "Withdraw my request" : "Cancel my subscription"}
      </summary>
      <div className="notice warn" style={{ marginTop: "0.75rem" }}>
        <p>{sub.status === "awaiting_payment" ? "Withdraw your request? You can subscribe again any time." : "Cancel? No more papers after this. You can subscribe again any time."}</p>
        <div>{act("cancel", "Yes, cancel", "Cancelling…", "btn btn-danger btn-small")}</div>
      </div>
    </details>
  );

  const head = {
    awaiting_payment: { title: "Waiting for confirmation", text: `We have your request for ${formatInr(sub.priceInr)} a ${PLAN.period}. We'll get in touch at ${email} to confirm it, and your first paper is made the Sunday after.` },
    active: lapsed
      ? { title: "Renewal due", text: `Your paid time ended on ${day(sub.currentPeriodEnd!)}. We'll be in touch to renew; papers stop until then.` }
      : { title: "Active", text: `Paid until ${sub.currentPeriodEnd ? day(sub.currentPeriodEnd) : "—"}. A new paper is made every Sunday night.` },
    paused: { title: "Paused", text: "No papers while you're paused. Resume whenever you like." },
    cancelled: { title: "Cancelled", text: "You won't get any more papers. Subscribe again any time, with your settings as they were." },
  }[sub.status];

  return (
    <section className="panel stack" aria-labelledby="sub-title">
      <div className="row-actions" style={{ justifyContent: "space-between" }}>
        <h2 id="sub-title" style={{ fontSize: "1.5rem" }}>
          {head.title}
        </h2>
        <span className={`badge ${lapsed ? "awaiting_payment" : sub.status}`}>{lapsed ? "renewal due" : sub.status.replace("_", " ")}</span>
      </div>
      <p className="sans small">{head.text}</p>
      <div className="row-actions" style={{ gap: "0.75rem" }}>
        {sub.status === "active" && !lapsed && act("pause", "Pause my paper", "Pausing…")}
        {sub.status === "paused" && act("resume", "Resume my paper", "Resuming…", "btn")}
        {sub.status === "cancelled" && act("resubscribe", "Subscribe again", "Sending…", "btn")}
      </div>
      {sub.status !== "cancelled" && cancel}
    </section>
  );
}

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ welcome?: string }> }) {
  const user = await requireUser("/account");
  const account = await ensureAccount(user.id, user.email);
  if (!account.readerCode) redirect("/start");
  const [profile, sub, issues, rated] = await Promise.all([readerProfile(account.readerCode), subscriptionOf(account.readerCode), issuesOf(account.readerCode), ratedDates(account.readerCode)]);
  if (!profile || !sub) redirect("/start");
  const welcome = (await searchParams).welcome === "1";

  return (
    <main>
      <div className="wrap stack-lg">
        <div className="page-title" style={{ marginBottom: 0 }}>
          <span className="kicker">Your paper</span>
          <h1>Printed for {profile.name}</h1>
          <p className="sans small muted">
            Signed in as {user.email} · reader {profile.readerCode}
          </p>
        </div>

        {welcome && (
          <div className="notice ok" role="status">
            <strong>You&rsquo;re all set up.</strong>
            <span>Your request is in. We&rsquo;ll be in touch to confirm your subscription.</span>
          </div>
        )}

        <div className="two-col">
          <SubscriptionPanel sub={sub} email={user.email} />
          <section className="stack" aria-labelledby="papers-title">
            <h2 id="papers-title" style={{ fontSize: "1.5rem" }}>
              Your papers
            </h2>
            {issues.filter((i) => i.status !== "failed").length === 0 ? (
              <p className="sans small muted">Your papers will appear here, each as a PDF, from your first edition on.</p>
            ) : (
              <div className="table-scroll">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Edition</th>
                      <th>Paper</th>
                      <th>Links</th>
                      <th>Your verdict</th>
                    </tr>
                  </thead>
                  <tbody>
                    {issues
                      .filter((i) => i.status !== "failed")
                      .map((i) => (
                        <tr key={i.editionDate}>
                          <td>{edition(i.editionDate)}</td>
                          <td>{i.pdfObject ? <a href={`/account/papers/${i.editionDate}`}>PDF</a> : <span className="muted">—</span>}</td>
                          <td>{i.linksUrl ? <a href={i.linksUrl}>Every link</a> : <span className="muted">—</span>}</td>
                          <td>
                            {rated.has(i.editionDate) ? (
                              <a href={`/account/feedback/${i.editionDate}`} aria-label={`Your rating: ${rated.get(i.editionDate)} of 5. Change it`}>
                                <span aria-hidden="true">{stars(rated.get(i.editionDate)!)}</span>
                              </a>
                            ) : (
                              <a href={`/account/feedback/${i.editionDate}`}>Rate</a>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        <section aria-labelledby="settings-title">
          <div className="page-title" style={{ marginBottom: "1rem", borderBottom: 0 }}>
            <h2 id="settings-title" style={{ fontSize: "1.75rem" }}>
              Paper settings
            </h2>
            <p className="sans small">Changes apply from your next paper.</p>
          </div>
          {profile.interests.length === 0 && profile.xHandle && profile.derivedInterests.length > 0 && (
            <div className="notice" role="note" style={{ marginBottom: "1.5rem" }}>
              <strong>Topics we worked out from your X{profile.derivedAt ? ` (${day(profile.derivedAt)})` : ""}</strong>
              <span>{profile.derivedInterests.join(" · ")}</span>
              <span className="small">
                Your paper is chosen by these because you haven&rsquo;t typed any interests. Type your own below to use those instead.
              </span>
            </div>
          )}
          <SettingsForm
            timeZones={timeZoneList()}
            initial={{
              name: profile.name,
              xHandle: profile.xHandle ?? "",
              interests: profile.interests.join("\n"),
              topicsToSkip: profile.topicsToSkip.join("\n"),
              tone: profile.tone,
              timeZone: profile.timeZone,
              xConsent: Boolean(profile.xHandle),
            }}
          />
        </section>
      </div>
    </main>
  );
}
