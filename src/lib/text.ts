// Shared text-cleaning helpers, used by every ingestion source.

export function stripHtml(input: string): string {
  return input
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function stableHash(...parts: string[]): string {
  // djb2 — good enough for a stable local id, no crypto dependency needed.
  let hash = 5381;
  const input = parts.join("|");
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 33) ^ input.charCodeAt(i);
  }
  return (hash >>> 0).toString(36);
}

// --- Email-specific preprocessing, per the brief's "Filter (rules)" stage:
// strip HTML, signatures, quoted replies and tracking links; drop OTP,
// receipt and payment mail before anything reaches the LLM. ---

export function stripQuotedReplies(text: string): string {
  // Cuts everything from the first "On ... wrote:" / forwarded-message marker
  // onward, keeping only what the reader themselves wrote plus the "quoted"
  // block starting with "> " lines up to that point (forwards typically ARE
  // the wanted content, so we keep leading "> " lines but drop nested replies).
  const lines = text.split("\n");
  const onWroteIdx = lines.findIndex((l) => /^On .+wrote:\s*$/.test(l.trim()));
  const cutIdx = onWroteIdx === -1 ? lines.length : onWroteIdx;
  return lines
    .slice(0, cutIdx)
    .map((l) => l.replace(/^>\s?/, ""))
    .join("\n")
    .trim();
}

export function stripSignature(text: string): string {
  // Standard signature delimiter is a line containing exactly "--".
  const idx = text.split("\n").findIndex((l) => l.trim() === "--" || l.trim() === "--\r");
  if (idx === -1) return text;
  return text.split("\n").slice(0, idx).join("\n").trim();
}

export function stripTrackingLinks(text: string): string {
  return text.replace(/https?:\/\/\S*unsub\S*/gi, "").trim();
}

export const SENSITIVE_PATTERNS = [
  /\bOTP\b/i,
  /one-time password/i,
  /verification code/i,
  /\breceipt\b/i,
  /\binvoice\b/i,
  /order\s*#?\d+/i,
  /payment (confirmation|method|charged)/i,
  /card ending in \d+/i,
  /\bcard (number|no\.?)\b/i,
  /\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b/, // raw card-number-shaped sequence
  /\baccount number\b/i,
];

export function isSensitiveOrPromotional(subject: string, body: string): boolean {
  const combined = `${subject}\n${body}`;
  return SENSITIVE_PATTERNS.some((re) => re.test(combined));
}

// --- Shared by both the mock and AI editorial stages ---

// Interests/skip topics are phrases like "AI/tech industry news" — matching
// the whole phrase verbatim against article text almost never hits. Instead,
// tokenize into individual words (>=4 chars, to cut noise from short words
// like "ai" false-matching inside unrelated words) and match any of them as
// a word-start prefix (so "tech" also matches "technology").
export function keywordsFrom(phrases: string[]): string[] {
  const words = phrases.flatMap((p) => p.toLowerCase().split(/[^a-z0-9]+/)).filter((w) => w.length >= 4);
  return [...new Set(words)];
}

export function matchesAny(haystack: string, keywords: string[]): boolean {
  const lower = haystack.toLowerCase();
  return keywords.some((k) => new RegExp(`\\b${k}`).test(lower));
}

export function truncateWords(text: string, maxWords: number): string {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return text.trim();
  return words.slice(0, maxWords).join(" ") + "…";
}
