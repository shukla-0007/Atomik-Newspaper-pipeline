import type { Masthead, SourceLine } from "./types.js";
import type { SourceItem } from "../../types/index.js";
import { lookbackHours } from "../../ingest/config.js";

// Fixed branding for Atomik News (from the Figma mock-ups), plus the two
// values that change per deployment, read from .env: the edition label and
// the feedback link. Everything reader- or night-specific comes in as
// arguments.

export const BRAND = {
  title: "ATOMIK NEWS",
  tagline: "All the News Your Feed Was Too Fast to Show",
  volume: "Vol. I",
  slogan: "One copy, yours only",
  footer: "atomikgrowth.com · Tech Media & Distribution",
  colophon: "Compiled from what you follow, not what everyone else is reading.",
};

// "last 24 hours", "last 2 days", "last 36 hours" — for the page intros, from
// the same lookback settings the ingest uses.
export function windowLabel(hours: number): string {
  return hours % 24 === 0 && hours > 24 ? `last ${hours / 24} days` : `last ${hours} hours`;
}

/** Page 2's line under the running head when it isn't the X page. A reader
 *  without an X account isn't told their X feed was short (R100, 2026-10-26:
 *  "Not enough from your X feed this week" on a paper with no X at all). */
export function webPage2Intro(o: { readerHasX: boolean; sourcesFailed?: boolean; webWindow: string }): string {
  if (o.sourcesFailed) return "Your personal sources were unavailable this week — from shared feeds instead";
  return o.readerHasX ? "Not enough from your X feed this week — more from the sites you read instead" : `More from the sites you read · ${o.webWindow}`;
}

export function editionLabel(): string {
  return process.env.PAPER_EDITION_LABEL?.trim() || "Pilot Edition";
}

// Empty until the pilot's feedback link exists — the feedback box then prints without a QR.
export function feedbackUrl(): string | undefined {
  return process.env.FEEDBACK_URL?.trim() || undefined;
}

// "2026-09-19" -> "Friday, September 19, 2026". The edition date is a calendar
// date, so it's formatted as one (UTC noon), never shifted by a time zone.
export function dateLabel(date: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${date}T12:00:00Z`)
  );
}

/** Days one edition covers: the web lookback window in whole days (7 for the weekly paper, 2026-10-02). */
export function editionDays(): number {
  return Math.max(1, Math.round(lookbackHours("rss") / 24));
}

/** A weekly edition, read on `date` (the Monday), covers the seven days before it:
 *  "Week of September 28 – October 4, 2026". A daily one keeps its date. */
export function editionDateLabel(date: string): string {
  const days = editionDays();
  if (days < 7) return dateLabel(date);
  const day = (offset: number) => new Date(Date.parse(`${date}T12:00:00Z`) + offset * 86_400_000);
  const start = day(-days);
  const end = day(-1);
  const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { ...o, timeZone: "UTC" }).format(d);
  const sameMonth = fmt(start, { month: "long" }) === fmt(end, { month: "long" });
  return `Week of ${fmt(start, { month: "long", day: "numeric" })} – ${sameMonth ? fmt(end, { day: "numeric" }) : fmt(end, { month: "long", day: "numeric" })}, ${fmt(end, { year: "numeric" })}`;
}

export function masthead(opts: { readerName: string; date: string; issueNumber?: number; sourceCount: number }): Masthead {
  return {
    title: BRAND.title,
    tagline: BRAND.tagline,
    editionLabel: editionLabel(),
    readerName: opts.readerName,
    sourceCount: opts.sourceCount,
    volume: BRAND.volume,
    issueNumber: opts.issueNumber,
    dateLabel: editionDateLabel(opts.date),
    slogan: BRAND.slogan,
  };
}

// Source line under a story: "X · @handle", "BBC World News · Jane Doe", or just the publication.
export function sourceLineFor(item: SourceItem): SourceLine {
  const pub = item.publication ?? (item.source === "x" ? "X" : undefined);
  const author = item.author && item.author !== pub ? item.author : undefined;
  return { label: [pub, author].filter(Boolean).join(" · ") || item.author, url: item.url };
}

/** One source line for a piece built from several items (the front lead can
 *  cite up to 4): each outlet once, no bylines; the QR code goes to the first. */
export function sourceLineForItems(items: SourceItem[]): SourceLine {
  if (items.length === 1) return sourceLineFor(items[0]);
  // An X post is credited to its account (@handle), not to "X".
  const outlets = items.map((i) => (i.source === "x" ? i.author : i.publication ?? i.author)?.trim()).filter((o, k, all) => o && all.indexOf(o) === k);
  return { label: outlets.join(" · "), url: items[0].url };
}
