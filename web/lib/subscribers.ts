import "server-only";
import type pg from "pg";
import { db, transaction } from "./db";
import { PLAN } from "./plan";
import { nextStatus, type SubscriptionAction, type SubscriptionStatus } from "./lifecycle";

// Everything the website reads and writes about subscribers
// (db/migrations/003_accounts_subscriptions.sql). The pipeline only reads
// readers.status: a paper is built for 'active' readers, so every change here
// keeps readers.status in step with the subscription.

export interface Account {
  userId: string;
  email: string;
  readerCode: string | null;
}

export interface ReaderProfile {
  readerCode: string;
  name: string;
  xHandle: string | null;
  interests: string[];
  topicsToSkip: string[];
  tone: string;
  timeZone: string;
  derivedInterests: string[]; // worked out from their X when they typed none
  derivedAt: string | null;
}

export interface Subscription {
  status: SubscriptionStatus;
  priceInr: number;
  currentPeriodEnd: string | null; // ISO
  createdAt: string;
}

export interface Issue {
  editionDate: string;
  status: "built" | "fallback" | "failed";
  pdfObject: string | null;
  linksUrl: string | null;
}

export async function ensureAccount(userId: string, email: string): Promise<Account> {
  const { rows } = await db().query<{ user_id: string; email: string; reader_code: string | null }>(
    `insert into accounts (user_id, email) values ($1, $2)
     on conflict (user_id) do update set email = excluded.email, updated_at = now()
     returning user_id, email, reader_code`,
    [userId, email]
  );
  return { userId: rows[0].user_id, email: rows[0].email, readerCode: rows[0].reader_code };
}

export async function readerProfile(readerCode: string): Promise<ReaderProfile | undefined> {
  const { rows } = await db().query(
    "select reader_code, name, x_handle, interests, topics_to_skip, tone, time_zone, derived_interests, derived_at from readers where reader_code = $1",
    [readerCode]
  );
  const r = rows[0];
  return (
    r && {
      readerCode: r.reader_code,
      name: r.name,
      xHandle: r.x_handle,
      interests: r.interests,
      topicsToSkip: r.topics_to_skip,
      tone: r.tone,
      timeZone: r.time_zone,
      derivedInterests: r.derived_interests ?? [],
      derivedAt: r.derived_at?.toISOString() ?? null,
    }
  );
}

export async function subscriptionOf(readerCode: string): Promise<Subscription | undefined> {
  const { rows } = await db().query("select status, price_inr, current_period_end, created_at from subscriptions where reader_code = $1", [readerCode]);
  const s = rows[0];
  return s && { status: s.status, priceInr: s.price_inr, currentPeriodEnd: s.current_period_end?.toISOString() ?? null, createdAt: s.created_at.toISOString() };
}

export async function issuesOf(readerCode: string, limit = 12): Promise<Issue[]> {
  const { rows } = await db().query(
    "select edition_date, status, pdf_object, links_url from issues where reader_code = $1 order by edition_date desc limit $2",
    [readerCode, limit]
  );
  return rows.map((r) => ({ editionDate: r.edition_date, status: r.status, pdfObject: r.pdf_object, linksUrl: r.links_url }));
}

export interface NewSubscriber {
  name: string;
  xHandle: string | null;
  interests: string[];
  topicsToSkip: string[];
  tone: string;
  timeZone: string;
}

/** A new reader (waiting for activation), their subscription request, and the account link — all or nothing. */
export async function createSubscriber(account: Account, input: NewSubscriber): Promise<string> {
  return transaction(async (c) => {
    const existing = await c.query<{ reader_code: string | null }>("select reader_code from accounts where user_id = $1 for update", [account.userId]);
    if (existing.rows[0]?.reader_code) return existing.rows[0].reader_code; // a double submit: already set up
    const { rows } = await c.query<{ code: string }>("select 'R' || nextval('reader_code_seq') as code");
    const code = rows[0].code;
    await c.query(
      `insert into readers (reader_code, name, time_zone, interests, topics_to_skip, tone, x_handle, status)
       values ($1, $2, $3, $4, $5, $6, $7, 'pending')`,
      [code, input.name, input.timeZone, input.interests, input.topicsToSkip, input.tone, input.xHandle]
    );
    await c.query(
      `update accounts set reader_code = $2, terms_accepted_at = now(), x_consent_at = case when $3 then now() end, updated_at = now() where user_id = $1`,
      [account.userId, code, Boolean(input.xHandle)]
    );
    await c.query(`insert into subscriptions (reader_code, plan, price_inr, status) values ($1, $2, $3, 'awaiting_payment')`, [code, PLAN.id, PLAN.priceInr]);
    await event(c, code, "requested", "reader", { priceInr: PLAN.priceInr, plan: PLAN.id });
    return code;
  });
}

export async function updateProfile(readerCode: string, input: NewSubscriber, userId: string): Promise<void> {
  await transaction(async (c) => {
    await c.query(
      `update readers set name = $2, time_zone = $3, interests = $4, topics_to_skip = $5, tone = $6, x_handle = $7, updated_at = now() where reader_code = $1`,
      [readerCode, input.name, input.timeZone, input.interests, input.topicsToSkip, input.tone, input.xHandle]
    );
    // Reading their X needs their agreement; given again whenever a handle is set.
    await c.query(`update accounts set x_consent_at = case when $2 then coalesce(x_consent_at, now()) end, updated_at = now() where user_id = $1`, [userId, Boolean(input.xHandle)]);
  });
}

/**
 * Applies a subscription change (lib/lifecycle.ts says which are allowed) and
 * keeps the reader's status in step. Returns false when the change isn't
 * allowed from the current status (e.g. resuming a cancelled subscription).
 */
export async function changeSubscription(readerCode: string, action: SubscriptionAction, actor: string, months = 1): Promise<boolean> {
  return transaction(async (c) => {
    const { rows } = await c.query<{ status: SubscriptionStatus; current_period_end: Date | null }>(
      "select status, current_period_end from subscriptions where reader_code = $1 for update",
      [readerCode]
    );
    if (!rows[0]) return false;
    const next = nextStatus(rows[0].status, action, rows[0].current_period_end, new Date());
    if (!next) return false;
    if (action === "activate" || action === "extend") {
      // Paid (or granted) for `months` more, counted from the end of the current period if it's still running.
      const r = await c.query<{ current_period_end: Date }>(
        `update subscriptions set status = 'active', current_period_end = greatest(coalesce(current_period_end, now()), now()) + make_interval(months => $2), updated_at = now()
          where reader_code = $1 returning current_period_end`,
        [readerCode, months]
      );
      await event(c, readerCode, action === "activate" ? "activated" : "extended", actor, { months, until: r.rows[0].current_period_end.toISOString() });
    } else {
      await c.query("update subscriptions set status = $2, updated_at = now() where reader_code = $1", [readerCode, next.subscription]);
      await event(c, readerCode, next.event, actor, null);
    }
    await c.query("update readers set status = $2, updated_at = now() where reader_code = $1", [readerCode, next.reader]);
    return true;
  });
}

async function event(c: pg.PoolClient, readerCode: string, name: string, actor: string, detail: object | null): Promise<void> {
  await c.query("insert into subscription_events (reader_code, event, actor, detail) values ($1, $2, $3, $4)", [readerCode, name, actor, detail ? JSON.stringify(detail) : null]);
}

// --- Admin ---

export interface SubscriberRow {
  readerCode: string;
  name: string;
  email: string | null;
  xHandle: string | null;
  readerStatus: string;
  subscription: SubscriptionStatus | null;
  priceInr: number | null;
  currentPeriodEnd: string | null;
  requestedAt: string | null;
  lastIssue: { date: string; status: string } | null;
}

export async function listSubscribers(): Promise<SubscriberRow[]> {
  const { rows } = await db().query(
    `select r.reader_code, r.name, r.x_handle, r.status as reader_status, a.email,
            s.status as subscription, s.price_inr, s.current_period_end, s.created_at as requested_at,
            i.edition_date as last_date, i.status as last_status
       from readers r
       left join accounts a on a.reader_code = r.reader_code
       left join subscriptions s on s.reader_code = r.reader_code
       left join lateral (select edition_date, status from issues where reader_code = r.reader_code order by edition_date desc limit 1) i on true
      order by case s.status when 'awaiting_payment' then 0 when 'active' then 1 when 'paused' then 2 else 3 end, s.created_at desc nulls last, r.reader_code`
  );
  return rows.map((r) => ({
    readerCode: r.reader_code,
    name: r.name,
    email: r.email,
    xHandle: r.x_handle,
    readerStatus: r.reader_status,
    subscription: r.subscription,
    priceInr: r.price_inr,
    currentPeriodEnd: r.current_period_end?.toISOString() ?? null,
    requestedAt: r.requested_at?.toISOString() ?? null,
    lastIssue: r.last_date ? { date: r.last_date, status: r.last_status } : null,
  }));
}

export interface EditionSummary {
  date: string;
  built: number;
  fallback: number;
  failed: number;
  costUsd: number;
  issues: { readerCode: string; name: string; status: string; checksPassed: number | null; checksFailed: number | null; costUsd: number | null; pdfObject: string | null; linksUrl: string | null }[];
}

/** The latest edition the pipeline built: who got a paper, how it went, what it cost. */
export async function latestEdition(): Promise<EditionSummary | undefined> {
  const { rows } = await db().query(
    `select i.edition_date, i.reader_code, r.name, i.status, i.checks_passed, i.checks_failed, i.cost_usd, i.pdf_object, i.links_url
       from issues i join readers r using (reader_code)
      where i.edition_date = (select max(edition_date) from issues)
      order by i.reader_code`
  );
  if (!rows.length) return undefined;
  const issues = rows.map((r) => ({
    readerCode: r.reader_code,
    name: r.name,
    status: r.status,
    checksPassed: r.checks_passed,
    checksFailed: r.checks_failed,
    costUsd: r.cost_usd === null ? null : Number(r.cost_usd),
    pdfObject: r.pdf_object,
    linksUrl: r.links_url,
  }));
  return {
    date: rows[0].edition_date,
    built: issues.filter((i) => i.status === "built").length,
    fallback: issues.filter((i) => i.status === "fallback").length,
    failed: issues.filter((i) => i.status === "failed").length,
    costUsd: issues.reduce((n, i) => n + (i.costUsd ?? 0), 0),
    issues,
  };
}

export async function issueFor(readerCode: string, editionDate: string): Promise<Issue | undefined> {
  const { rows } = await db().query("select edition_date, status, pdf_object, links_url from issues where reader_code = $1 and edition_date = $2", [readerCode, editionDate]);
  const r = rows[0];
  return r && { editionDate: r.edition_date, status: r.status, pdfObject: r.pdf_object, linksUrl: r.links_url };
}
