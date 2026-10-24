import nodemailer, { type Transporter } from "nodemailer";
import { databaseConfigured, pool } from "../db/client.js";

// Email from the pipeline (user decision, 2026-10-24): "your paper is ready" to
// each reader, alerts to the operator. Sent through the operator's Gmail with
// an app password (the same one Supabase uses for the sign-in codes; Gmail
// allows about 500 emails a day). Off unless SMTP_USER and SMTP_PASS are set.
// Every send is logged (db/migrations/006_email_log.sql) so nothing goes twice.

export interface MailSettings {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  operator: string; // who gets the alerts
}

export function mailSettings(): MailSettings | undefined {
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.replace(/\s+/g, ""); // Google shows app passwords in groups of four
  if (!user || !pass) return undefined;
  const port = Number(process.env.SMTP_PORT?.trim() || 465);
  return {
    host: process.env.SMTP_HOST?.trim() || "smtp.gmail.com",
    port: Number.isInteger(port) && port > 0 ? port : 465,
    user,
    pass,
    from: process.env.MAIL_FROM?.trim() || `"Atomik News" <${user}>`,
    operator: process.env.OPERATOR_EMAIL?.trim() || user,
  };
}

/** The subscribers' website: SITE_URL, else the links pages' address without its /l. */
export function siteUrl(): string | undefined {
  const explicit = process.env.SITE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const links = process.env.LINKS_BASE_URL?.trim().replace(/\/+$/, "");
  return links?.endsWith("/l") ? links.slice(0, -2) : undefined;
}

let transport: Transporter | undefined;
/** Tests hand in a transport that records messages instead of sending them. */
export function useTransport(t: Transporter | undefined): void {
  transport = t;
}
function transporter(s: MailSettings): Transporter {
  transport ??= nodemailer.createTransport({ host: s.host, port: s.port, secure: s.port === 465, auth: { user: s.user, pass: s.pass } });
  return transport;
}

export interface Message {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Sends one email and logs it under each key it covers (an alert email can
 *  carry several). Never throws: returns the error instead. */
export async function sendLogged(s: MailSettings, kind: "paper_ready" | "alert", keys: string[], m: Message): Promise<string | undefined> {
  let error: string | undefined;
  try {
    await transporter(s).sendMail({ from: s.from, to: m.to, subject: m.subject, text: m.text, html: m.html });
  } catch (err) {
    error = String(err instanceof Error ? err.message : err).slice(0, 500);
  }
  if (databaseConfigured()) {
    for (const key of keys) {
      await pool()
        .query("insert into email_log (kind, key, recipient, subject, status, error) values ($1, $2, $3, $4, $5, $6)", [kind, key, m.to, m.subject, error ? "failed" : "sent", error ?? null])
        .catch((err) => console.warn(`mail: not logged (${String(err)})`));
    }
  }
  return error;
}

/** "a•••@gmail.com", for logs. */
export function maskEmail(email: string): string {
  const [name, domain] = email.split("@");
  return domain ? `${name.slice(0, 1)}•••@${domain}` : "•••";
}

/** Whether this email already went out (within `withinHours`, when given). */
export async function alreadySent(kind: "paper_ready" | "alert", key: string, withinHours?: number): Promise<boolean> {
  if (!databaseConfigured()) return false;
  const { rows } = await pool().query(
    `select 1 from email_log where kind = $1 and key = $2 and status = 'sent'
        and ($3::int is null or sent_at > now() - make_interval(hours => $3::int)) limit 1`,
    [kind, key, withinHours ?? null]
  );
  return rows.length > 0;
}
