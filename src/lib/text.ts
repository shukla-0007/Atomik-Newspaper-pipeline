// Shared text-cleaning helpers, used by every ingestion source.

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", ndash: "–", mdash: "—", hellip: "…",
  pound: "£", euro: "€", copy: "©", reg: "®", trade: "™", deg: "°",
  times: "×", divide: "÷", minus: "−", middot: "·", bull: "•", laquo: "«", raquo: "»",
  frac12: "½", frac14: "¼", frac34: "¾", rarr: "→", larr: "←", prime: "′", Prime: "″",
};

// Decodes numeric (&#8217; &#x2019;) and common named entities. Feeds send
// titles like "Roku&#8217;s first OLED TVs" — printing them raw puts the code
// on paper. Unknown named entities are left as they are.
export function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? m;
  });
}

// Removes `window.NAME = { ... };` page-script assignments that some feeds
// put in the article body as bare text, not inside a <script> tag (seen: The
// Verge's "window.HYPE_DESK_CONFIG = {...}"). Braces are matched, so nested
// objects go with it.
export function stripInlineScriptAssignments(input: string): string {
  let out = input;
  const start = /\bwindow\.[A-Za-z_$][\w$.]*\s*=\s*\{/g;
  for (let m = start.exec(out); m; m = start.exec(out)) {
    let depth = 0;
    let end = -1;
    for (let i = m.index + m[0].length - 1; i < out.length; i++) {
      if (out[i] === "{") depth++;
      else if (out[i] === "}" && --depth === 0) {
        end = i + 1;
        break;
      }
    }
    if (end === -1) break; // unbalanced — leave it rather than guess
    if (out[end] === ";") end++;
    out = out.slice(0, m.index) + " " + out.slice(end);
    start.lastIndex = m.index;
  }
  return out;
}

export function stripHtml(input: string): string {
  // Script/style blocks are removed WITH their contents first, then bare
  // page-script assignments: removing only the tags would print the code.
  // Pictures' captions and credits aren't article text either (The Verge's feed
  // put "Photographer: …" and "Image: Samsung" into printed stories, 2026-09-30).
  const noCode = stripInlineScriptAssignments(input.replace(/<(script|style|noscript|figcaption|figure)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " "));
  return decodeEntities(noCode.replace(/<[^>]*>/g, " "))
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

// An advert, not reporting: never printed, by either editorial stage
// (2026-10-03: the first test of the page-3 top-up pulled in an "MIT
// Technology Review Insights" piece; The Register's feed carries "SPONSORED
// FEATURE:" and "PARTNER CONTENT:" posts). Marked by the outlets themselves.
export function isSponsored(item: { author?: string; title?: string; text: string }): boolean {
  return (
    /\bTechnology Review Insights\b/i.test(item.author ?? "") ||
    /^(sponsored|partner content|paid post)\b/i.test(item.title?.trim() ?? "") ||
    /\b(SPONSORED(?: POST| FEATURE| CONTENT)?|PARTNER CONTENT|PAID POST|ADVERTORIAL)\s*:/.test(item.text.slice(0, 300))
  );
}

export function truncateWords(text: string, maxWords: number): string {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return text.trim();
  return words.slice(0, maxWords).join(" ") + "…";
}
