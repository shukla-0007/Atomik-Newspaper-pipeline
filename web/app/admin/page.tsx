import type { Metadata } from "next";
import { requireAdmin } from "@/lib/session";
import { latestEdition, listSubscribers, type SubscriberRow } from "@/lib/subscribers";
import { healthFromDatabase } from "@/lib/operations";
import { ratingsFor, recentFeedback } from "@/lib/feedback";
import { ratingLabel, stars } from "@/lib/feedbackForm";
import { formatInr } from "@/lib/plan";
import { hasLapsed } from "@/lib/lifecycle";
import { SubmitButton } from "@/app/components/SubmitButton";
import { adminChange } from "./actions";

export const metadata: Metadata = { title: "Admin", robots: { index: false } };

const day = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }).format(new Date(iso)) : "—");

function Actions({ row }: { row: SubscriberRow }) {
  if (!row.subscription) return <span className="muted small">Set up by hand</span>;
  const hidden = (action: string) => (
    <>
      <input type="hidden" name="readerCode" value={row.readerCode} />
      <input type="hidden" name="action" value={action} />
    </>
  );
  const months = (
    <select name="months" defaultValue="1" aria-label="Months">
      {[1, 3, 6, 12].map((m) => (
        <option key={m} value={m}>
          {m} mo
        </option>
      ))}
    </select>
  );
  const simple = (action: string, label: string, cls = "btn btn-quiet btn-small") => (
    <form action={adminChange}>
      {hidden(action)}
      <SubmitButton className={cls} pendingText="…">
        {label}
      </SubmitButton>
    </form>
  );
  const s = row.subscription;
  return (
    <div className="row-actions">
      {s !== "active" && (
        <form action={adminChange}>
          {hidden("activate")}
          {months}
          <SubmitButton className="btn btn-small" pendingText="…">
            Activate
          </SubmitButton>
        </form>
      )}
      {s === "active" && (
        <form action={adminChange}>
          {hidden("extend")}
          {months}
          <SubmitButton className="btn btn-quiet btn-small" pendingText="…">
            Extend
          </SubmitButton>
        </form>
      )}
      {s === "active" && simple("pause", "Pause")}
      {s === "paused" && simple("resume", "Resume")}
      {s !== "cancelled" && (
        <details>
          <summary className="linkish small sans">Cancel…</summary>
          {simple("cancel", "Confirm cancel", "btn btn-danger btn-small")}
        </details>
      )}
    </div>
  );
}

export default async function AdminPage() {
  await requireAdmin();
  // The health checks are a convenience here: if they fail, the subscriber list still shows.
  const [rows, edition, health, feedback] = await Promise.all([listSubscribers(), latestEdition(), healthFromDatabase().catch(() => undefined), recentFeedback().catch(() => [])]);
  const ratings = edition ? await ratingsFor(edition.date).catch(() => new Map<string, number>()) : new Map<string, number>();
  const avg = ratings.size ? [...ratings.values()].reduce((n, r) => n + r, 0) / ratings.size : undefined;
  const attention = health?.rows.filter((h) => h.verdict.health === "bad" || h.verdict.health === "warn") ?? [];
  const now = new Date();
  const count = (s: string) => rows.filter((r) => r.subscription === s).length;
  const waiting = rows.filter((r) => r.subscription === "awaiting_payment");

  return (
    <main>
      <div className="wrap stack-lg">
        <div className="page-title" style={{ marginBottom: 0 }}>
          <span className="kicker">Admin</span>
          <h1>Subscribers</h1>
          <p className="sans small">
            {count("awaiting_payment")} waiting for confirmation · {count("active")} active · {count("paused")} paused · {count("cancelled")} cancelled. Activating stands in for payment until a gateway is chosen: confirm the payment, then activate for the months paid.
          </p>
          <p className="sans small">
            <a href="/admin/system">System and spending →</a>
          </p>
        </div>

        {attention.length > 0 && (
          <div className="notice warn" role="status">
            <strong>
              {attention.length === 1 ? "One part needs" : `${attention.length} parts need`} a look: {attention.map((h) => h.part).join(", ")}
            </strong>
            <span>
              <a href="/admin/system">See System and spending</a>
            </span>
          </div>
        )}

        {waiting.length > 0 && (
          <div className="notice warn" role="status">
            <strong>
              {waiting.length} waiting for confirmation: {waiting.map((w) => w.name).join(", ")}
            </strong>
            <span>No paper is made for them until they&rsquo;re activated.</span>
          </div>
        )}

        <section className="stack" aria-labelledby="subs">
          <h2 id="subs" style={{ fontSize: "1.4rem" }}>
            Everyone
          </h2>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Reader</th>
                  <th>Contact</th>
                  <th>Subscription</th>
                  <th>Paid until</th>
                  <th>Last paper</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const lapsed = r.subscription ? hasLapsed(r.subscription, r.currentPeriodEnd, now) : false;
                  return (
                    <tr key={r.readerCode}>
                      <td>
                        <strong>{r.name}</strong>
                        <div className="muted small">
                          {r.readerCode}
                          {r.requestedAt ? ` · asked ${day(r.requestedAt)}` : ""}
                        </div>
                      </td>
                      <td>
                        {r.email ?? <span className="muted">—</span>}
                        <div className="muted small">{r.xHandle ? `@${r.xHandle}` : "no X"}</div>
                      </td>
                      <td>
                        {r.subscription ? (
                          <span className={`badge ${lapsed ? "awaiting_payment" : r.subscription}`}>{lapsed ? "renewal due" : r.subscription.replace("_", " ")}</span>
                        ) : (
                          <span className={`badge ${r.readerStatus}`}>{r.readerStatus}</span>
                        )}
                        {r.priceInr && <div className="muted small">{formatInr(r.priceInr)}/mo</div>}
                      </td>
                      <td>{day(r.currentPeriodEnd)}</td>
                      <td>{r.lastIssue ? <span className={`badge ${r.lastIssue.status}`}>{r.lastIssue.date}</span> : <span className="muted">—</span>}</td>
                      <td>
                        <Actions row={r} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="stack" aria-labelledby="edition">
          <h2 id="edition" style={{ fontSize: "1.4rem" }}>
            Latest edition{edition ? `: ${edition.date}` : ""}
          </h2>
          {!edition ? (
            <p className="sans small muted">No papers built yet.</p>
          ) : (
            <>
              <p className="sans small">
                {edition.built} built · {edition.fallback} fallback · {edition.failed} failed · ${edition.costUsd.toFixed(2)} measured API cost
                {avg !== undefined ? ` · rated ${avg.toFixed(1)} of 5 by ${ratings.size} reader${ratings.size === 1 ? "" : "s"}` : " · no ratings yet"}
              </p>
              <div className="table-scroll">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Reader</th>
                      <th>Status</th>
                      <th>Checks</th>
                      <th>Cost</th>
                      <th>Rating</th>
                      <th>Paper</th>
                    </tr>
                  </thead>
                  <tbody>
                    {edition.issues.map((i) => (
                      <tr key={i.readerCode}>
                        <td>
                          {i.name} <span className="muted small">{i.readerCode}</span>
                        </td>
                        <td>
                          <span className={`badge ${i.status}`}>{i.status}</span>
                        </td>
                        <td>{i.checksPassed === null ? "—" : `${i.checksPassed}/${i.checksPassed + (i.checksFailed ?? 0)}`}</td>
                        <td>{i.costUsd === null ? "—" : `$${i.costUsd.toFixed(2)}`}</td>
                        <td>{ratings.has(i.readerCode) ? <span title={ratingLabel(ratings.get(i.readerCode)!)}>{stars(ratings.get(i.readerCode)!)}</span> : <span className="muted">—</span>}</td>
                        <td className="row-actions">
                          {i.pdfObject ? <a href={`/admin/papers/${i.readerCode}/${edition.date}`}>PDF</a> : <span className="muted">—</span>}
                          {i.linksUrl && <a href={i.linksUrl}>Links</a>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>

        <section className="stack" aria-labelledby="feedback">
          <h2 id="feedback" style={{ fontSize: "1.4rem" }}>
            Reader feedback
          </h2>
          {feedback.length === 0 ? (
            <p className="sans small muted">No feedback yet. Readers rate each paper from its links page (the printed QR codes) or from their account page.</p>
          ) : (
            <div className="table-scroll">
              <table className="data">
                <thead>
                  <tr>
                    <th>Reader</th>
                    <th>Paper</th>
                    <th>Rating</th>
                    <th>Comment</th>
                    <th>When</th>
                  </tr>
                </thead>
                <tbody>
                  {feedback.map((f) => (
                    <tr key={`${f.readerCode}-${f.editionDate}`}>
                      <td>
                        {f.name} <span className="muted small">{f.readerCode}</span>
                      </td>
                      <td>{f.editionDate}</td>
                      <td>
                        <span title={ratingLabel(f.rating)}>{stars(f.rating)}</span>
                        <div className="muted small">{ratingLabel(f.rating)}</div>
                      </td>
                      <td style={{ whiteSpace: "pre-wrap", minWidth: "16rem" }}>{f.comment ?? <span className="muted">—</span>}</td>
                      <td className="small">
                        {day(f.updatedAt)}
                        <div className="muted">from {f.source === "paper" ? "the paper" : "their account"}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
