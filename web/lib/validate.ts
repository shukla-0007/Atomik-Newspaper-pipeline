// Checking what readers type in. Pure functions (tests/unit.test.ts) — the
// same rules as the pipeline's reader records and the readers table.

// X's rule (and the readers table's check): 1-15 letters, digits or underscores.
const HANDLE = /^[A-Za-z0-9_]{1,15}$/;

/** "@Name", "x.com/Name", "https://twitter.com/Name?s=20" -> "Name"; undefined if it can't be one. */
export function normalizeHandle(raw: string): string | undefined {
  let s = raw.trim();
  if (!s) return undefined;
  const url = s.match(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/([^/?#\s]+)/i);
  if (url) s = url[1];
  s = s.replace(/^@/, "");
  return HANDLE.test(s) ? s : undefined;
}

/** A list typed as lines or commas: trimmed, de-duplicated, at most `max` of at most 60 characters. */
export function parseList(raw: string, max = 10): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,]/)) {
    const item = part.trim().replace(/\s+/g, " ").slice(0, 60);
    if (item && !seen.has(item.toLowerCase())) {
      seen.add(item.toLowerCase());
      out.push(item);
    }
    if (out.length >= max) break;
  }
  return out;
}

// How the paper is written for this reader (the writer's "tone" setting).
export const TONES = [
  { value: "concise, direct, a bit informal", label: "Concise and direct", hint: "Short sentences, no fluff. The default." },
  { value: "warm, narrative, slightly formal", label: "Warm and narrative", hint: "Reads like a feature section." },
  { value: "punchy, skeptical, a bit irreverent", label: "Punchy and skeptical", hint: "Questions the hype." },
  { value: "formal, precise, neutral", label: "Formal and precise", hint: "Newspaper of record." },
] as const;

export function isTone(v: string): boolean {
  return TONES.some((t) => t.value === v);
}

export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz.includes("/") || tz === "UTC";
  } catch {
    return false;
  }
}

/** The name printed on the masthead: 2-60 characters, no line breaks. */
export function cleanName(raw: string): string | undefined {
  const s = raw.replace(/\s+/g, " ").trim();
  return s.length >= 2 && s.length <= 60 ? s : undefined;
}

/** Where to go after signing in: only a path on this site (never "//elsewhere.com"). */
export function safeNext(raw: string | undefined, fallback = "/account"): string {
  return raw && raw.startsWith("/") && !raw.startsWith("//") && !raw.startsWith("/\\") ? raw : fallback;
}

// The time zone list. JavaScript's own list uses ICU's older names for some
// zones ("Asia/Calcutta", "Europe/Kiev"); readers see today's names instead.
const CURRENT_NAMES: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Europe/Kiev": "Europe/Kyiv",
  "Africa/Asmera": "Africa/Asmara",
  "America/Godthab": "America/Nuuk",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Catamarca": "America/Argentina/Catamarca",
  "America/Cordoba": "America/Argentina/Cordoba",
  "America/Jujuy": "America/Argentina/Jujuy",
  "America/Mendoza": "America/Argentina/Mendoza",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Louisville": "America/Kentucky/Louisville",
  "America/Coral_Harbour": "America/Atikokan",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "Pacific/Truk": "Pacific/Chuuk",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "Pacific/Enderbury": "Pacific/Kanton",
};

export function timeZoneList(): string[] {
  return [...new Set(Intl.supportedValuesOf("timeZone").map((z) => CURRENT_NAMES[z] ?? z).filter(isTimeZone))].sort();
}
