// The date printed on a paper, and used for its files and its issue record.
//
// The paper is built the night before and read the next morning, so it carries
// the READING date, in the pilot's time zone (user decision, 2026-09-26: "reading
// date, IST"). Rule: the date in PAPER_TIME_ZONE twelve hours after the run
// starts — a run from noon to just before midnight is the next morning's paper;
// a late re-run just after midnight is still that same morning's paper.
//
//   run 21:30 IST, 26 Sep  ->  2026-09-27
//   run 00:40 IST, 27 Sep  ->  2026-09-27
//
// --date on the CLI still overrides it (tests, or regenerating a past edition).

const READ_OFFSET_MS = 12 * 3_600_000;

export function paperTimeZone(): string {
  const tz = process.env.PAPER_TIME_ZONE?.trim() || "Asia/Kolkata";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    throw new Error(`PAPER_TIME_ZONE="${tz}" is not a valid IANA time zone (e.g. Asia/Kolkata)`);
  }
  return tz;
}

export function editionDate(now = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: paperTimeZone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now.getTime() + READ_OFFSET_MS));
}
