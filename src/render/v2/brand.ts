import type { Masthead, SourceLine } from "./types.js";
import type { SourceItem } from "../../types/index.js";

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

export function masthead(opts: { readerName: string; date: string; issueNumber?: number; sourceCount: number }): Masthead {
  return {
    title: BRAND.title,
    tagline: BRAND.tagline,
    editionLabel: editionLabel(),
    readerName: opts.readerName,
    sourceCount: opts.sourceCount,
    volume: BRAND.volume,
    issueNumber: opts.issueNumber,
    dateLabel: dateLabel(opts.date),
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
