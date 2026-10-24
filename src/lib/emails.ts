import { escapeHtml } from "../render/v2/text.js";

// What the pipeline's emails say (lib/mail.ts sends them). Plain words, a plain
// text version for every HTML one, no images or tracking. Pure, so
// test-fixtures/emails-test.ts checks them.

const wrap = (body: string) =>
  `<!doctype html><html><body style="margin:0;background:#f4efe6"><div style="max-width:560px;margin:0 auto;padding:24px 20px;font:16px/1.5 Georgia,serif;color:#15120d">${body}</div></body></html>`;
const link = (url: string, text: string) => `<a href="${escapeHtml(url)}" style="color:#8c2f18">${escapeHtml(text)}</a>`;
const small = (html: string) => `<p style="font:13px/1.5 system-ui,sans-serif;color:#6d665a">${html}</p>`;

export interface PaperReady {
  name: string; // as printed on the masthead
  dateLabel: string; // "Monday, October 26, 2026"
  downloadUrl?: string; // the PDF, a link that works for a week
  accountUrl?: string;
  linksUrl?: string;
  feedbackUrl?: string;
}

export function paperReadyEmail(p: PaperReady): { subject: string; text: string; html: string } {
  const subject = `Your Atomik News for ${p.dateLabel} is ready`;
  const lines = [
    `Hello ${p.name},`,
    "",
    `This week's paper is ready.`,
    ...(p.downloadUrl ? ["", `Download it (PDF, link works for 7 days): ${p.downloadUrl}`] : []),
    ...(p.accountUrl ? ["", `All your papers: ${p.accountUrl}`] : []),
    ...(p.linksUrl ? ["", `Every link in this edition: ${p.linksUrl}`] : []),
    ...(p.feedbackUrl ? ["", `Tell us what you think of it: ${p.feedbackUrl}`] : []),
    "",
    "Atomik News",
    "",
    `You get this email because you subscribe to Atomik News.${p.accountUrl ? ` Pause or cancel any time: ${p.accountUrl}` : ""}`,
  ];
  const html = wrap(
    [
      `<p>Hello ${escapeHtml(p.name)},</p>`,
      `<p>This week&rsquo;s paper is ready.</p>`,
      p.downloadUrl ? `<p style="margin:24px 0"><a href="${escapeHtml(p.downloadUrl)}" style="background:#8c2f18;color:#fbf8f2;padding:10px 18px;text-decoration:none;font:600 15px system-ui,sans-serif">Download your paper (PDF)</a></p>${small("The download link works for 7 days.")}` : "",
      p.accountUrl ? `<p>${link(p.accountUrl, "All your papers")}</p>` : "",
      p.linksUrl ? `<p>${link(p.linksUrl, "Every link in this edition")}</p>` : "",
      p.feedbackUrl ? `<p>${link(p.feedbackUrl, "Tell us what you think of it")}</p>` : "",
      `<p>Atomik News</p>`,
      small(`You get this email because you subscribe to Atomik News.${p.accountUrl ? ` ${link(p.accountUrl, "Pause or cancel any time")}.` : ""}`),
    ].join("")
  );
  return { subject, text: lines.join("\n"), html };
}

export interface AlertItem {
  key: string; // what it's about, for the log: one email per key
  repeatHours?: number; // an ongoing problem is repeated at most this often; unset = once
  title: string;
  lines: string[];
}

export function alertEmail(alerts: AlertItem[], adminUrl?: string): { subject: string; text: string; html: string } {
  const subject = alerts.length === 1 ? `Atomik News: ${alerts[0].title}` : `Atomik News: ${alerts.length} things need a look`;
  const text = [
    ...alerts.flatMap((a) => [a.title, ...a.lines.map((l) => `  ${l}`), ""]),
    ...(adminUrl ? [`Details: ${adminUrl}`, ""] : []),
    "This is an automatic message from the Atomik News pipeline.",
  ].join("\n");
  const html = wrap(
    [
      ...alerts.map((a) => `<h2 style="font-size:18px;margin:20px 0 6px">${escapeHtml(a.title)}</h2>${a.lines.map((l) => `<p style="margin:4px 0">${escapeHtml(l)}</p>`).join("")}`),
      adminUrl ? `<p style="margin-top:20px">${link(adminUrl, "See System and spending")}</p>` : "",
      small("This is an automatic message from the Atomik News pipeline."),
    ].join("")
  );
  return { subject, text, html };
}
