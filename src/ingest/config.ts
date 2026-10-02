// Shared feed list (same for every reader). Each feed is fetched once per
// night and shared across readers (rss.ts, the brief's "union fetch").
// Per-reader YouTube channels come from the reader's own record (Step 4)
// instead, via youtubeFeedUrl() below.

export interface FeedConfig {
  url: string;
  source: "rss" | "youtube";
  label: string; // human-readable name, used as `author` fallback
}

// Mainly tech, plus world news (user decision, 2026-09-27: keep the BBC, keep
// it mainly tech, add the "global tech" group). Each URL was fetched and
// checked on 2026-09-27; most of these feeds carry a 12-25-word summary rather
// than the article, so they add breadth (stories, briefs) more than long
// leads. Not added: VentureBeat (429 on first fetch), Entrackr (feed 404).
const BASE_FEEDS: FeedConfig[] = [
  { url: "https://hnrss.org/frontpage", source: "rss", label: "Hacker News" },
  { url: "https://feeds.bbci.co.uk/news/world/rss.xml", source: "rss", label: "BBC World News" },
  { url: "https://www.theverge.com/rss/index.xml", source: "rss", label: "The Verge" },
  { url: "https://techcrunch.com/feed/", source: "rss", label: "TechCrunch" },
  { url: "https://feeds.arstechnica.com/arstechnica/index", source: "rss", label: "Ars Technica" },
  { url: "https://www.wired.com/feed/rss", source: "rss", label: "Wired" },
  { url: "https://www.engadget.com/rss.xml", source: "rss", label: "Engadget" },
  { url: "https://www.techmeme.com/feed.xml", source: "rss", label: "Techmeme" },
  { url: "https://www.theregister.com/headlines.atom", source: "rss", label: "The Register" },
  { url: "https://feeds.bbci.co.uk/news/technology/rss.xml", source: "rss", label: "BBC Technology" },
  { url: "https://www.technologyreview.com/feed/", source: "rss", label: "MIT Technology Review" },
];

// The shared list plus any added in .env without a code change:
//   EXTRA_RSS_FEEDS=Nieman Lab|https://www.niemanlab.org/feed/,Inc42|https://inc42.com/feed/
export function sharedFeeds(): FeedConfig[] {
  const raw = process.env.EXTRA_RSS_FEEDS?.trim();
  if (!raw) return BASE_FEEDS;
  const extra = raw.split(",").map((entry) => {
    const [label, url] = entry.split("|").map((x) => x?.trim());
    if (!label || !url || !/^https?:\/\/\S+$/.test(url)) throw new Error(`EXTRA_RSS_FEEDS entry "${entry.trim()}" is invalid — use Label|https://feed-url`);
    return { url, source: "rss" as const, label };
  });
  return [...BASE_FEEDS, ...extra.filter((f) => !BASE_FEEDS.some((b) => b.url === f.url))];
}

// Per the brief: https://www.youtube.com/feeds/videos.xml?channel_id=<id> —
// free, no quota, no auth needed.
export function youtubeFeedUrl(channelId: string): string {
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
}

export function youtubeFeedsForReader(channelIds: string[]): FeedConfig[] {
  return channelIds.map((id) => ({
    url: youtubeFeedUrl(id),
    source: "youtube",
    label: `YouTube channel ${id}`,
  }));
}

// --- X ingestion settings, all read from .env (see .env.example) ---
// Read lazily (a function, not module-level constants): .env is loaded at CLI
// startup in run.ts, after this module's imports have already been evaluated.
//
// The caps exist because X bills per resource RETURNED ($0.005/post,
// $0.010/followed-account — Project_Overview §4a), so an uncapped follow list
// is an uncapped bill. Defaults are deliberately small for a first live test;
// raise them in .env once real spend is understood.

export interface XSettings {
  enabled: boolean; // X_INGEST_ENABLED — master switch; mock runs are "free" by convention, so X must be opted into
  bearerToken: string | undefined; // X_API_BEARER_TOKEN
  handles: Map<string, string>; // X_HANDLES — readerCode -> handle (no leading @)
  lookbackHours: number; // X_LOOKBACK_HOURS
  maxFollowedAccounts: number; // X_MAX_FOLLOWED_ACCOUNTS — one page of the follow list, so this also bounds the follow-read bill
  maxPostsPerAccount: number; // X_MAX_POSTS_PER_ACCOUNT — one page of posts per followed account
}

// X usernames: letters, numbers, underscore, up to 15 characters.
const X_HANDLE_PATTERN = /^[A-Za-z0-9_]{1,15}$/;

export function normalizeXHandle(raw: string, where: string): string {
  const handle = raw.trim().replace(/^@/, "");
  if (!X_HANDLE_PATTERN.test(handle)) {
    throw new Error(`${where}: "${raw}" is not a valid X handle (letters, numbers, underscore; max 15 characters)`);
  }
  return handle;
}

function intFromEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name}="${raw}" is invalid — must be a whole number from ${min} to ${max}`);
  }
  return n;
}

// How far back each source reaches, in hours (.env). Every source needs one:
// before 2026-09-26 only X had a window, and a YouTube feed still listing
// 40-day-old videos put them on pages labelled "last 24 hours". The page
// labels are built from these same values (render/v2/brand.ts), so they can't drift.
export function lookbackHours(source: "x" | "rss" | "youtube"): number {
  // Weekly edition (user decision, 2026-10-02): every source reaches back 7 days by default.
  if (source === "x") return intFromEnv("X_LOOKBACK_HOURS", 168, 1, 168);
  if (source === "youtube") return intFromEnv("YOUTUBE_LOOKBACK_HOURS", 168, 1, 720);
  return intFromEnv("RSS_LOOKBACK_HOURS", 168, 1, 720);
}

function boolFromEnv(name: string): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw || raw === "false") return false;
  if (raw === "true") return true;
  throw new Error(`${name}="${raw}" is invalid — use true or false`);
}

// "R000:jack,R001:@naval" -> Map. An entry with an empty handle ("R002:") is
// treated as "not set", so placeholders can sit in .env without erroring.
function parseXHandles(raw: string | undefined): Map<string, string> {
  const handles = new Map<string, string>();
  for (const entry of (raw ?? "").split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(":");
    const code = parts[0]?.trim();
    const handle = parts[1]?.trim();
    if (!code || parts.length !== 2) {
      throw new Error(`X_HANDLES entry "${trimmed}" must look like R000:handle`);
    }
    if (!handle) continue;
    handles.set(code, normalizeXHandle(handle, `X_HANDLES entry for ${code}`));
  }
  return handles;
}

export function xSettings(): XSettings {
  return {
    enabled: boolFromEnv("X_INGEST_ENABLED"),
    bearerToken: process.env.X_API_BEARER_TOKEN?.trim() || undefined,
    handles: parseXHandles(process.env.X_HANDLES),
    lookbackHours: lookbackHours("x"),
    maxFollowedAccounts: intFromEnv("X_MAX_FOLLOWED_ACCOUNTS", 25, 1, 1000), // API allows 1-1000 per page
    // A week of posts (user decision, 2026-10-02: up to 20 per account, ranked by likes and reposts).
    maxPostsPerAccount: intFromEnv("X_MAX_POSTS_PER_ACCOUNT", 20, 5, 100), // API allows 5-100 per page
  };
}
