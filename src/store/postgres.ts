import type { Reader, ReaderStatus, SourceItem } from "../types/index.js";
import type { Paper } from "../render/v2/types.js";
import { printedUnits } from "../checks/paper.js";
import { closePool, pool, withTransaction } from "../db/client.js";
import type { IssueRecord, Store } from "./index.js";

// Postgres-backed store (schema: db/migrations/). Retention follows the
// brief — raw items 48h, full edition content 30 days, story metadata kept —
// with both windows tunable in .env.

interface ReaderRow {
  reader_code: string;
  name: string;
  plus_address: string | null;
  time_zone: string;
  interests: string[];
  topics_to_skip: string[];
  tone: string;
  x_handle: string | null;
  youtube_channel_ids: string[];
  status: ReaderStatus;
  forward_confirmed: boolean;
}

function toReader(row: ReaderRow): Reader {
  return {
    readerCode: row.reader_code,
    name: row.name,
    plusAddress: row.plus_address ?? "", // email intake is a later stage
    timeZone: row.time_zone,
    interests: row.interests,
    topicsToSkip: row.topics_to_skip,
    tone: row.tone,
    youtubeChannelIds: row.youtube_channel_ids,
    ...(row.x_handle ? { xHandle: row.x_handle } : {}),
    status: row.status,
    forwardConfirmed: row.forward_confirmed,
  };
}

function positiveIntFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name}="${raw}" is invalid — must be a whole number of at least 1`);
  return n;
}

// Story metadata rows, in reading order: every printed unit of the paper
// (stories, list items, quotes). Headline + source URL/type only — the brief
// keeps this metadata longer than the full content.
function storyRows(paper: Paper, items: SourceItem[]) {
  const byId = new Map(items.map((i) => [i.id, i]));
  return printedUnits(paper).map((u, position) => {
    const first = u.sourceIds.map((id) => byId.get(id)).find(Boolean);
    return {
      position,
      section: u.path,
      headline: (u.headline ?? u.text).slice(0, 300),
      sourceUrl: first?.url ?? null,
      sourceType: first?.source ?? null,
    };
  });
}

function isoOrNull(value: string | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export class PostgresStore implements Store {
  readonly kind = "postgres" as const;

  async listReaders(opts: { activeOnly?: boolean } = {}): Promise<Reader[]> {
    const { rows } = await pool().query<ReaderRow>(
      `select * from readers ${opts.activeOnly ? "where status = 'active'" : ""} order by reader_code`
    );
    return rows.map(toReader);
  }

  async doneReaders(date: string, stored: boolean): Promise<Set<string>> {
    const { rows } = await pool().query<{ reader_code: string }>(
      `select reader_code from issues
        where edition_date = $1 and status in ('built', 'fallback') and ($2::boolean = false or pdf_object is not null)`,
      [date, stored]
    );
    return new Set(rows.map((r) => r.reader_code));
  }

  async expireSubscriptions(): Promise<string[]> {
    return withTransaction(async (client) => {
      const { rows } = await client.query<{ reader_code: string }>(
        `update subscriptions set status = 'awaiting_payment', updated_at = now()
          where status = 'active' and current_period_end is not null and current_period_end < now()
          returning reader_code`
      );
      const codes = rows.map((r) => r.reader_code);
      if (codes.length) {
        await client.query(`update readers set status = 'pending', updated_at = now() where reader_code = any($1) and status = 'active'`, [codes]);
        await client.query(
          `insert into subscription_events (reader_code, event, actor) select unnest($1::text[]), 'expired', 'pipeline'`,
          [codes]
        );
      }
      return codes;
    });
  }

  async saveDerivedInterests(readerCode: string, interests: string[]): Promise<void> {
    await pool().query("update readers set derived_interests = $2, derived_at = now() where reader_code = $1", [readerCode, interests]);
  }

  async nextIssueNumber(readerCode: string, date: string): Promise<number> {
    const { rows } = await pool().query<{ n: number }>(
      `select count(*)::int as n from issues
        where reader_code = $1 and edition_date < $2 and status <> 'failed'`,
      [readerCode, date]
    );
    return rows[0].n + 1;
  }

  async saveIssue(r: IssueRecord): Promise<void> {
    const checks = r.checks ?? [];
    const checksFailed = checks.filter((c) => !c.passed && !c.skipped).length;

    await withTransaction(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `insert into issues (reader_code, edition_date, issue_number, status, fallback_reason, page_count, pdf_path,
                             checks, checks_passed, checks_failed, fact_check, cost_usd, usage, edition, pdf_object, links_url,
                             x_cost_usd, x_reads)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
         on conflict (reader_code, edition_date) do update set
           issue_number = excluded.issue_number, status = excluded.status,
           fallback_reason = excluded.fallback_reason, page_count = excluded.page_count,
           pdf_path = excluded.pdf_path, pdf_object = excluded.pdf_object, links_url = excluded.links_url, checks = excluded.checks,
           checks_passed = excluded.checks_passed, checks_failed = excluded.checks_failed,
           fact_check = excluded.fact_check, cost_usd = excluded.cost_usd,
           usage = excluded.usage, edition = excluded.edition,
           x_cost_usd = excluded.x_cost_usd, x_reads = excluded.x_reads, updated_at = now()
         returning id`,
        [
          r.readerCode,
          r.date,
          r.issueNumber ?? null,
          r.status,
          r.fallbackReason ?? null,
          r.pageCount ?? null,
          r.pdfPath ?? null,
          r.checks ? JSON.stringify(r.checks) : null,
          r.checks ? checks.length - checksFailed : null,
          r.checks ? checksFailed : null,
          r.factCheck ? JSON.stringify(r.factCheck) : null,
          r.usage ? r.usage.totalCostUsd.toFixed(4) : null,
          r.usage ? JSON.stringify(r.usage) : null,
          r.paper ? JSON.stringify(r.paper) : null,
          r.pdfObject ?? null,
          r.linksUrl ?? null,
          r.xSpend ? r.xSpend.costUsd.toFixed(4) : null,
          r.xSpend ? JSON.stringify({ accounts: r.xSpend.accounts, posts: r.xSpend.posts }) : null,
        ]
      );
      const issueId = rows[0].id;

      await client.query("delete from stories where issue_id = $1", [issueId]);
      if (r.paper) {
        const stories = storyRows(r.paper, r.items ?? []);
        if (stories.length > 0) {
          await client.query(
            `insert into stories (issue_id, position, section, headline, source_url, source_type)
             select $1, * from unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::text[])`,
            [
              issueId,
              stories.map((s) => s.position),
              stories.map((s) => s.section),
              stories.map((s) => s.headline),
              stories.map((s) => s.sourceUrl),
              stories.map((s) => s.sourceType),
            ]
          );
        }
      }

      await client.query("delete from source_items where reader_code = $1 and edition_date = $2", [r.readerCode, r.date]);
      const items = [...new Map((r.items ?? []).map((i) => [i.id, i])).values()]; // one row per item id
      if (items.length > 0) {
        await client.query(
          `insert into source_items (reader_code, edition_date, item_id, source, url, author, title, body, published_at)
           select $1, $2, * from unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::timestamptz[])`,
          [
            r.readerCode,
            r.date,
            items.map((i) => i.id),
            items.map((i) => i.source),
            items.map((i) => i.url ?? null),
            items.map((i) => i.author ?? null),
            items.map((i) => i.title ?? null),
            items.map((i) => i.text),
            items.map((i) => isoOrNull(i.publishedAt)),
          ]
        );
      }
    });
  }

  async purgeExpired(): Promise<string> {
    // 8 days, not the brief's 48h (user decision, 2026-10-02): the weekly paper needs the whole week.
    const rawHours = positiveIntFromEnv("RAW_RETENTION_HOURS", 192);
    const editionDays = positiveIntFromEnv("EDITION_RETENTION_DAYS", 30);
    const raw = await pool().query(
      "delete from source_items where fetched_at < now() - make_interval(hours => $1)",
      [rawHours]
    );
    const editions = await pool().query(
      "update issues set edition = null where edition is not null and created_at < now() - make_interval(days => $1)",
      [editionDays]
    );
    // Job heartbeats (admin page) and the email log (it holds addresses) are kept 180 days.
    const jobs = await pool()
      .query("delete from job_runs where started_at < now() - interval '180 days'")
      .catch(() => ({ rowCount: 0 }));
    await pool()
      .query("delete from email_log where sent_at < now() - interval '180 days'")
      .catch(() => undefined);
    return `retention: removed ${raw.rowCount} raw item(s) older than ${rawHours}h, cleared ${editions.rowCount} edition(s) older than ${editionDays} days${jobs.rowCount ? `, ${jobs.rowCount} job record(s) older than 180 days` : ""}`;
  }

  async close(): Promise<void> {
    await closePool();
  }
}
