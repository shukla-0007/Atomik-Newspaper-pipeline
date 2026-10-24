import type { SystemReport } from "@/lib/operations";
import { modelName, TOP_UP_ERRORS, TOP_UP_SERVICES, usd, X_HANDLE_CHECK_USD, type Health, type TopUpError } from "@/lib/opsMath";

// What /admin/system shows (user decision, 2026-10-24): whether every part of
// the system is healthy, and what the papers cost — per run, per reader, per
// pipeline stage, in total — plus the top-up log. Display only: the page loads
// the report (lib/operations.ts) and passes the top-up actions in.

const HEALTH_LABEL: Record<Health, string> = { ok: "OK", warn: "Check", bad: "Problem", unknown: "Not set up" };

const when = (iso: string) =>
  new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }).format(new Date(iso));
const dateLabel = (d: string) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
const monthLabel = (d: string) => new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
const perPaper = (total: number, papers: number) => (papers ? usd(total / papers) : "—");
const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—");

type FormAction = (form: FormData) => Promise<void>;

export function SystemView({
  report,
  today,
  topUpNotice,
  actions,
}: {
  report: SystemReport;
  today: string;
  topUpNotice?: TopUpError | "saved";
  actions: { addTopUp: FormAction; deleteTopUp: FormAction };
}) {
  const t = report.totals;
  const lastRun = report.runs[0];
  const lastStageRun = report.runs.find((r) => r.date === report.stagesLastRun.date);
  const stageAllTotal = report.stagesAll.reduce((n, s) => n + s.costUsd, 0) + t.xAll + t.handleChecksAll * X_HANDLE_CHECK_USD;
  const problems = report.health.filter((h) => h.verdict.health === "bad").length;
  const checks = report.health.filter((h) => h.verdict.health === "warn").length;
  const a = report.anthropic;

  return (
    <main>
      <div className="wrap stack-lg">
        <div className="page-title" style={{ marginBottom: 0 }}>
          <span className="kicker">
            <a href="/admin">Admin</a> / System
          </span>
          <h1>System and spending</h1>
          <p className="sans small">
            {problems ? `${problems} problem${problems === 1 ? "" : "s"}` : "No problems"}
            {checks ? `, ${checks} to check` : ""}. Updated {when(report.generatedAt)} IST. Claude costs are measured from every call; X costs are estimates that can only be too high, never too low.
          </p>
        </div>

        {report.migrationMissing && (
          <div className="notice warn" role="status">
            <strong>Database update 004 isn&rsquo;t applied yet.</strong>
            <span>Job health, X costs and the top-up log appear once it is (npm run db:migrate).</span>
          </div>
        )}

        <section className="stack" aria-labelledby="health">
          <h2 id="health" style={{ fontSize: "1.4rem" }}>
            Health
          </h2>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Part</th>
                  <th>Status</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {report.health.map((h) => (
                  <tr key={h.part}>
                    <td>
                      <strong>{h.part}</strong>
                    </td>
                    <td>
                      <span className={`badge ${h.verdict.health}`}>{HEALTH_LABEL[h.verdict.health]}</span>
                    </td>
                    <td>{h.verdict.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="sans small muted">
            Not shown here: Google Cloud (free at this size; its budget alert emails you), and the free plans of Vercel, GitHub, Pixabay and Gmail, which are far from their limits.
          </p>
        </section>

        <section className="stack" aria-labelledby="spending">
          <h2 id="spending" style={{ fontSize: "1.4rem" }}>
            Spending
          </h2>
          <div className="tiles">
            <div className="tile">
              <span className="label">{monthLabel(t.month)}</span>
              <span className="big">{usd(t.claudeMonth + t.xMonth)}</span>
              <span className="sans small muted">
                Claude {usd(t.claudeMonth)} · X {usd(t.xMonth)} · {t.papersMonth} paper{t.papersMonth === 1 ? "" : "s"}, {perPaper(t.claudeMonth + t.xMonth, t.papersMonth)} each
              </span>
            </div>
            <div className="tile">
              <span className="label">All time</span>
              <span className="big">{usd(t.claudeAll + t.xAll + t.handleChecksAll * X_HANDLE_CHECK_USD)}</span>
              <span className="sans small muted">
                Claude {usd(t.claudeAll)} · X {usd(t.xAll + t.handleChecksAll * X_HANDLE_CHECK_USD)} · {t.papersAll} paper{t.papersAll === 1 ? "" : "s"}
              </span>
            </div>
            <div className="tile">
              <span className="label">Latest run{lastRun ? `: ${dateLabel(lastRun.date)}` : ""}</span>
              <span className="big">{lastRun ? usd(lastRun.claudeUsd + lastRun.xUsd) : "—"}</span>
              <span className="sans small muted">{lastRun ? `${lastRun.papers} paper${lastRun.papers === 1 ? "" : "s"}, ${perPaper(lastRun.claudeUsd + lastRun.xUsd, lastRun.papers)} each` : "No papers yet"}</span>
            </div>
            <div className="tile">
              <span className="label">Anthropic&rsquo;s figures, this month</span>
              <span className="big">{a.spend ? usd(a.spend.monthUsd) : "—"}</span>
              <span className="sans small muted">
                {a.spend
                  ? a.spend.workspaceMonthUsd !== undefined
                    ? `Whole organisation; the newspaper's workspace ${usd(a.spend.workspaceMonthUsd)}`
                    : "Whole organisation, every use of Claude"
                  : a.error ?? "Add ANTHROPIC_ADMIN_KEY to see them"}
              </span>
            </div>
          </div>
        </section>

        <section className="stack" aria-labelledby="credit-h" id="credit">
          <h2 id="credit-h" style={{ fontSize: "1.4rem" }}>
            Credit and top-ups
          </h2>
          {topUpNotice === "saved" && (
            <div className="notice ok" role="status">
              Top-up saved.
            </div>
          )}
          {topUpNotice && topUpNotice !== "saved" && (
            <div className="notice warn" role="alert">
              <strong>That top-up wasn&rsquo;t saved.</strong>
              <span>{TOP_UP_ERRORS[topUpNotice]}</span>
            </div>
          )}
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="num">Topped up</th>
                  <th className="num">Spent since</th>
                  <th>Estimate</th>
                </tr>
              </thead>
              <tbody>
                {report.credits.map((c) => (
                  <tr key={c.service}>
                    <td>
                      <strong>{TOP_UP_SERVICES[c.service]}</strong>
                      <div className="muted small">{c.service === "anthropic" ? "Balance: Claude Console → Settings → Billing" : "Balance: X Developer Console"}</div>
                    </td>
                    <td className="num">{c.topUpsUsd ? usd(c.topUpsUsd) : "—"}</td>
                    <td className="num">{c.spentUsd === undefined ? "—" : usd(c.spentUsd)}</td>
                    <td>
                      <span className={`badge ${c.verdict.health}`}>{HEALTH_LABEL[c.verdict.health]}</span> {c.verdict.text}
                      {c.spentSource && <div className="muted small">Spent: {c.spentSource}.</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form action={actions.addTopUp} className="panel topup-form">
            <div className="field">
              <label htmlFor="service">Account</label>
              <select id="service" name="service" defaultValue="anthropic">
                {Object.entries(TOP_UP_SERVICES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="amount">Amount (US$)</label>
              <input id="amount" name="amount" type="text" inputMode="decimal" required placeholder="50" maxLength={10} />
            </div>
            <div className="field">
              <label htmlFor="paidOn">Paid on</label>
              <input id="paidOn" name="paidOn" type="date" required defaultValue={today} max={today} min="2026-01-01" />
            </div>
            <div className="field">
              <label htmlFor="note">Note (optional)</label>
              <input id="note" name="note" type="text" maxLength={200} placeholder="Card ending 4242" />
            </div>
            <div className="topup-submit">
              <button className="btn btn-small" type="submit">
                Add top-up
              </button>
            </div>
            <p className="hint">First time: enter the balance each console shows today as a top-up dated today. After that, add each new payment.</p>
          </form>

          {report.topUps.length > 0 && (
            <div className="table-scroll">
              <table className="data">
                <thead>
                  <tr>
                    <th>Paid on</th>
                    <th>Account</th>
                    <th className="num">Amount</th>
                    <th>Note</th>
                    <th>Added by</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {report.topUps.map((u) => (
                    <tr key={u.id}>
                      <td>{dateLabel(u.paidOn)}</td>
                      <td>{TOP_UP_SERVICES[u.service]}</td>
                      <td className="num">{usd(u.amountUsd)}</td>
                      <td>{u.note ?? <span className="muted">—</span>}</td>
                      <td className="small">{u.addedBy}</td>
                      <td>
                        <details>
                          <summary className="linkish small sans">Remove…</summary>
                          <form action={actions.deleteTopUp}>
                            <input type="hidden" name="id" value={u.id} />
                            <button className="btn btn-danger btn-small" type="submit">
                              Confirm remove
                            </button>
                          </form>
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="stack" aria-labelledby="runs">
          <h2 id="runs" style={{ fontSize: "1.4rem" }}>
            By run
          </h2>
          {report.runs.length === 0 ? (
            <p className="sans small muted">No papers yet.</p>
          ) : (
            <div className="table-scroll">
              <table className="data">
                <thead>
                  <tr>
                    <th>Edition</th>
                    <th>Papers</th>
                    <th className="num">Claude</th>
                    <th className="num">X (est.)</th>
                    <th className="num">Total</th>
                    <th className="num">Per paper</th>
                    <th className="num">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {report.runs.map((r) => (
                    <tr key={r.date}>
                      <td>
                        <strong>{dateLabel(r.date)}</strong>
                        {!r.paid && <div className="muted small">free run (no Claude)</div>}
                      </td>
                      <td>
                        {r.built} built
                        {r.fallback ? <span className="muted small"> · {r.fallback} fallback</span> : null}
                        {r.failed ? <span className="muted small"> · {r.failed} failed</span> : null}
                      </td>
                      <td className="num">{usd(r.claudeUsd)}</td>
                      <td className="num">{usd(r.xUsd)}</td>
                      <td className="num">
                        <strong>{usd(r.claudeUsd + r.xUsd)}</strong>
                      </td>
                      <td className="num">{perPaper(r.claudeUsd + r.xUsd, r.papers)}</td>
                      <td className="num">{r.minutes ? `${r.minutes} min` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="stack" aria-labelledby="readers">
          <h2 id="readers" style={{ fontSize: "1.4rem" }}>
            By reader
          </h2>
          {report.readers.length === 0 ? (
            <p className="sans small muted">No papers yet.</p>
          ) : (
            <div className="table-scroll">
              <table className="data">
                <thead>
                  <tr>
                    <th>Reader</th>
                    <th className="num">Papers</th>
                    <th className="num">Claude</th>
                    <th className="num">X (est.)</th>
                    <th className="num">Total</th>
                    <th className="num">Per paper</th>
                    <th>Last paper</th>
                  </tr>
                </thead>
                <tbody>
                  {report.readers.map((r) => (
                    <tr key={r.readerCode}>
                      <td>
                        <strong>{r.name}</strong> <span className="muted small">{r.readerCode}</span>
                      </td>
                      <td className="num">{r.papers}</td>
                      <td className="num">{usd(r.claudeUsd)}</td>
                      <td className="num">{usd(r.xUsd)}</td>
                      <td className="num">
                        <strong>{usd(r.claudeUsd + r.xUsd)}</strong>
                      </td>
                      <td className="num">{perPaper(r.claudeUsd + r.xUsd, r.papers)}</td>
                      <td>{dateLabel(r.lastDate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="stack" aria-labelledby="stages">
          <h2 id="stages" style={{ fontSize: "1.4rem" }}>
            By pipeline stage
          </h2>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Stage</th>
                  <th className="num">Latest run{report.stagesLastRun.date ? ` (${dateLabel(report.stagesLastRun.date)})` : ""}</th>
                  <th className="num">All time</th>
                  <th className="num">Share</th>
                </tr>
              </thead>
              <tbody>
                {report.stagesAll.map((s) => {
                  const last = report.stagesLastRun.rows.find((r) => r.key === s.key);
                  return (
                    <tr key={s.key}>
                      <td>
                        <strong>{s.label}</strong>
                        <div className="muted small">
                          {s.models.map(modelName).join(", ")} · {s.calls} call{s.calls === 1 ? "" : "s"}
                          {s.webSearches ? ` · ${s.webSearches} web searches` : ""}
                        </div>
                      </td>
                      <td className="num">{last ? usd(last.costUsd) : "—"}</td>
                      <td className="num">{usd(s.costUsd)}</td>
                      <td className="num">{share(s.costUsd, stageAllTotal)}</td>
                    </tr>
                  );
                })}
                <tr>
                  <td>
                    <strong>Reading X</strong>
                    <div className="muted small">follows, posts and the reader&rsquo;s own posts · estimate</div>
                  </td>
                  <td className="num">{lastStageRun ? usd(lastStageRun.xUsd) : "—"}</td>
                  <td className="num">{usd(t.xAll)}</td>
                  <td className="num">{share(t.xAll, stageAllTotal)}</td>
                </tr>
                <tr>
                  <td>
                    <strong>Website handle checks</strong>
                    <div className="muted small">{t.handleChecksAll} check{t.handleChecksAll === 1 ? "" : "s"} that found an account, about $0.01 each</div>
                  </td>
                  <td className="num">—</td>
                  <td className="num">{usd(t.handleChecksAll * X_HANDLE_CHECK_USD)}</td>
                  <td className="num">{share(t.handleChecksAll * X_HANDLE_CHECK_USD, stageAllTotal)}</td>
                </tr>
                <tr>
                  <td>
                    <strong>Total</strong>
                  </td>
                  <td className="num">{lastStageRun ? <strong>{usd(lastStageRun.claudeUsd + lastStageRun.xUsd)}</strong> : "—"}</td>
                  <td className="num">
                    <strong>{usd(stageAllTotal)}</strong>
                  </td>
                  <td className="num">100%</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {(a.spend || report.x.usage) && (
          <section className="stack" aria-labelledby="providers">
            <h2 id="providers" style={{ fontSize: "1.4rem" }}>
              From Anthropic and X
            </h2>
            <div className="two-col">
              {a.spend && (
                <div className="table-scroll">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>Claude this month, by model</th>
                        <th className="num">Cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(a.spend.byModelMonth)
                        .sort((x, y) => y[1] - x[1])
                        .map(([m, v]) => (
                          <tr key={m}>
                            <td>{modelName(m)}</td>
                            <td className="num">{usd(v)}</td>
                          </tr>
                        ))}
                      <tr>
                        <td>
                          <strong>Whole organisation</strong>
                        </td>
                        <td className="num">
                          <strong>{usd(a.spend.monthUsd)}</strong>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}
              {report.x.usage && (
                <div className="panel stack" style={{ gap: "0.5rem" }}>
                  <span className="label">X posts read this billing cycle</span>
                  <span className="big-number">
                    {report.x.usage.postsUsed.toLocaleString("en-IN")}
                    {report.x.usage.postsCap ? <span className="muted small"> of {report.x.usage.postsCap.toLocaleString("en-IN")}</span> : null}
                  </span>
                  <span className="sans small muted">
                    {report.x.usage.resetDay ? `Resets on day ${report.x.usage.resetDay} of each month. ` : ""}X counts posts here, not money: it bills about $0.005 a post.
                  </span>
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
