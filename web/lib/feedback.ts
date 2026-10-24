import "server-only";
import { db } from "./db";

// Reader feedback on each paper (db/migrations/005_feedback.sql). One rating
// and comment per reader per paper; sending again replaces it.

export interface PaperRef {
  readerCode: string;
  editionDate: string;
  name: string;
}
export interface Feedback {
  rating: number;
  comment: string | null;
  updatedAt: string;
}
export interface FeedbackRow extends Feedback, PaperRef {
  source: "paper" | "account";
}

/** The paper whose links page has this name (issues.links_url ends in /<slug>). */
export async function paperBySlug(slug: string): Promise<PaperRef | undefined> {
  const { rows } = await db().query(
    `select i.reader_code, i.edition_date, r.name
       from issues i join readers r using (reader_code)
      where i.links_url is not null and right(i.links_url, length($1) + 1) = '/' || $1
      limit 1`,
    [slug]
  );
  const r = rows[0];
  return r && { readerCode: r.reader_code, editionDate: r.edition_date, name: r.name };
}

export async function feedbackOf(readerCode: string, editionDate: string): Promise<Feedback | undefined> {
  const { rows } = await db().query("select rating, comment, updated_at from feedback where reader_code = $1 and edition_date = $2", [readerCode, editionDate]);
  const r = rows[0];
  return r && { rating: r.rating, comment: r.comment, updatedAt: r.updated_at.toISOString() };
}

export async function saveFeedback(readerCode: string, editionDate: string, v: { rating: number; comment: string | null }, source: "paper" | "account"): Promise<void> {
  await db().query(
    `insert into feedback (reader_code, edition_date, rating, comment, source) values ($1, $2, $3, $4, $5)
     on conflict (reader_code, edition_date) do update set rating = excluded.rating, comment = excluded.comment, source = excluded.source, updated_at = now()`,
    [readerCode, editionDate, v.rating, v.comment, source]
  );
}

/** The latest feedback, newest first, for the admin page. */
export async function recentFeedback(limit = 25): Promise<FeedbackRow[]> {
  const { rows } = await db().query(
    `select f.reader_code, f.edition_date, r.name, f.rating, f.comment, f.source, f.updated_at
       from feedback f join readers r using (reader_code)
      order by f.updated_at desc limit $1`,
    [limit]
  );
  return rows.map((r) => ({ readerCode: r.reader_code, editionDate: r.edition_date, name: r.name, rating: r.rating, comment: r.comment, source: r.source, updatedAt: r.updated_at.toISOString() }));
}

/** Each reader's rating of one edition. */
export async function ratingsFor(editionDate: string): Promise<Map<string, number>> {
  const { rows } = await db().query("select reader_code, rating from feedback where edition_date = $1", [editionDate]);
  return new Map(rows.map((r) => [r.reader_code as string, r.rating as number]));
}

/** Which of a reader's papers they've already rated. */
export async function ratedDates(readerCode: string): Promise<Map<string, number>> {
  const { rows } = await db().query("select edition_date, rating from feedback where reader_code = $1", [readerCode]);
  return new Map(rows.map((r) => [r.edition_date as string, r.rating as number]));
}
