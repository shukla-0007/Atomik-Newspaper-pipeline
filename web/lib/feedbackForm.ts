// Reader feedback on a paper (user decision, 2026-10-24): one rating and an
// optional comment. Pure, so tests/unit.test.ts checks it.

export const RATINGS = [
  { value: 5, label: "Loved it", hint: "I'd miss it if it stopped" },
  { value: 4, label: "Good", hint: "Mostly what I want" },
  { value: 3, label: "Okay", hint: "Some of it worked" },
  { value: 2, label: "Not great", hint: "Little of it was for me" },
  { value: 1, label: "Not for me", hint: "It missed" },
] as const;

export const COMMENT_MAX = 2000;

// An edition's links page name: the date plus 12 random characters (src/lib/linksSite.ts linksSlug).
export const LINKS_SLUG = /^\d{4}-\d{2}-\d{2}-[a-z0-9]{12}$/;

export function parseFeedback(form: { rating: unknown; comment: unknown }): { ok: true; value: { rating: number; comment: string | null } } | { ok: false } {
  const rating = Number(form.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { ok: false };
  const comment = String(form.comment ?? "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, COMMENT_MAX);
  return { ok: true, value: { rating, comment: comment || null } };
}

export function ratingLabel(rating: number): string {
  return RATINGS.find((r) => r.value === rating)?.label ?? String(rating);
}

/** "★★★★☆" for 4. */
export function stars(rating: number): string {
  const n = Math.max(0, Math.min(5, Math.round(rating)));
  return "★".repeat(n) + "☆".repeat(5 - n);
}
