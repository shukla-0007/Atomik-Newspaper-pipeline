import Parser from "rss-parser";
import type { SourceItem, SourceType } from "../types/index.js";
import { stableHash, stripHtml } from "../lib/text.js";
import { lookbackHours, type FeedConfig } from "./config.js";

// The media fields feeds put pictures in (step 2e): media:content (Ars
// Technica), media:thumbnail (BBC, Wired, Engadget, The Register), and YouTube's
// media:group. Others carry one only as an <img> in the body (The Verge,
// Techmeme) or as an enclosure.
const parser = new Parser({
  timeout: 10_000,
  customFields: { item: [["media:content", "mediaContent", { keepArray: true }], ["media:thumbnail", "mediaThumbnail", { keepArray: true }], ["media:group", "mediaGroup"]] as never },
});

type MediaAttrs = { url?: string; width?: string; height?: string; type?: string; medium?: string };
type FeedItem = Record<string, unknown> & { enclosure?: { url?: string; type?: string }; content?: string };
const attrsOf = (list: unknown): MediaAttrs[] => (Array.isArray(list) ? list : list ? [list] : []).map((m) => (m as { $?: MediaAttrs }).$ ?? {}).filter((a) => a.url);
const decodeUrl = (u: string) => u.replace(/&(amp|#0*38|#x0*26);/gi, "&").trim();

/** The picture a feed item carries, if any — the largest offered. BBC
 *  thumbnails (240px) are asked for at 976px, a size the BBC serves too. */
export function feedImageUrl(item: FeedItem): string | undefined {
  const isImage = (a: MediaAttrs) => !a.type || a.type.startsWith("image/") || a.medium === "image";
  const group = (item.mediaGroup ?? {}) as Record<string, unknown>;
  const candidates = [...attrsOf(item.mediaContent), ...attrsOf(group["media:content"])].filter(isImage);
  const thumbs = [...attrsOf(item.mediaThumbnail), ...attrsOf(group["media:thumbnail"])];
  const largest = (list: MediaAttrs[]) => [...list].sort((a, b) => Number(b.width ?? 0) - Number(a.width ?? 0))[0]?.url;
  const fromBody = /<img[^>]+src=["']([^"']+)["']/i.exec(String(item["content:encoded"] ?? item.content ?? ""))?.[1];
  const enclosure = item.enclosure?.url && (item.enclosure.type ?? "image/").startsWith("image/") ? item.enclosure.url : undefined;
  const url = largest(candidates) ?? largest(thumbs) ?? enclosure ?? fromBody;
  if (!url || !/^https?:\/\//i.test(decodeUrl(url))) return undefined;
  return decodeUrl(url).replace(/(ichef\.bbci\.co\.uk\/(?:ace\/standard|news))\/\d+\//, "$1/976/");
}

// The HN feed (hnrss.org, a free third-party proxy, not the official HN
// API) has hit a real 429 rate limit multiple times across this project's
// actual runs — observed in logs, not hypothetical. A transient-error retry
// costs nothing (RSS is free) and directly fixes a failure mode we've
// repeatedly seen firsthand rather than a speculative one.
const RETRYABLE_STATUS = /status code (429|5\d\d)/i;

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function parseWithRetry(url: string, maxAttempts = 3): Promise<Awaited<ReturnType<typeof parser.parseURL>>> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await parser.parseURL(url);
    } catch (err) {
      lastErr = err;
      const retryable = RETRYABLE_STATUS.test(String(err));
      if (!retryable || attempt === maxAttempts) throw err;
      const delayMs = 500 * 2 ** (attempt - 1); // 500ms, 1000ms, ...
      console.warn(`ingest(rss): ${url} failed (attempt ${attempt}/${maxAttempts}, ${String(err)}) — retrying in ${delayMs}ms`);
      await sleep(delayMs);
    }
  }
  throw lastErr;
}

// Once per night: each feed URL is fetched once per process (= one nightly
// run) and every reader shares the result — before this, each reader re-fetched
// every shared feed, and Hacker News answered the second reader with 429s. A
// failed fetch is shared too, so a down feed isn't hammered once per reader.
const fetched = new Map<string, ReturnType<typeof parseWithRetry>>();
function parseOnce(url: string): ReturnType<typeof parseWithRetry> {
  let p = fetched.get(url);
  if (!p) {
    p = parseWithRetry(url);
    fetched.set(url, p);
  }
  return p;
}
/** Feeds actually requested from the network in this run. */
export function feedsFetched(): number {
  return fetched.size;
}

export async function fetchFeed(
  feed: FeedConfig,
  readerId: string
): Promise<SourceItem[]> {
  const parsed = await parseOnce(feed.url);
  const source: SourceType = feed.source === "youtube" ? "youtube" : "rss";
  // A YouTube channel feed names its channel in <title> ("Google for
  // Developers"); the configured label only knows the channel id.
  const publication = (feed.source === "youtube" && parsed.title?.trim()) || feed.label;

  return (parsed.items ?? []).flatMap((item) => {
    const url = item.link ?? feed.url;
    // An item without a readable date can't be shown to be recent, so it's
    // left out (it used to be stamped "now", which let any age through).
    const stamp = Date.parse(item.isoDate ?? item.pubDate ?? "");
    if (Number.isNaN(stamp)) return [];
    const publishedAt = new Date(stamp).toISOString();
    // The HTML body first: rss-parser's contentSnippet strips tags but keeps the
    // text inside <script> blocks, which stripHtml removes properly.
    const rawText = item.content ?? item.contentSnippet ?? item.summary ?? "";
    const { title, credit, text } = splitCredit(item.title ? stripHtml(item.title) : undefined, stripFeedMetadata(stripHtml(rawText)));

    return {
      id: stableHash(source, url, publishedAt),
      source,
      readerId,
      url,
      // Trimmed: some feeds pad names ("Kyle Orland " printed as "KYLE ORLAND , ARS TECHNICA").
      author: (credit ?? item.creator ?? item.author ?? publication)?.trim(),
      publishedAt,
      title,
      text,
      publication,
      ...((u) => (u ? { image: { url: u, credit: publication } } : {}))(feedImageUrl(item as unknown as FeedItem)),
    } satisfies SourceItem as SourceItem;
  });
}

// Aggregators credit the original story in the title and text (seen: Techmeme —
// title "Automattic CEO … (Sarah Perez/TechCrunch)", text "Sarah Perez /
// TechCrunch : Automattic CEO …"). The credit moves to the author field, so
// the source line reads "Techmeme · Sarah Perez/TechCrunch", and the title
// and text keep just the story. (The 184-character title overflowed the
// fallback edition's front page, 2026-09-27.)
export function splitCredit(title: string | undefined, text: string): { title: string | undefined; credit?: string; text: string } {
  const m = title?.match(/^(.*\S)\s*\(([^()]{2,80}\/[^()]{2,60})\)\s*$/);
  if (!m) return { title, text };
  const credit = m[2].trim();
  const [who, outlet] = credit.split("/").map((x) => x.trim());
  const prefix = new RegExp(`^\\s*${esc(who)}\\s*/\\s*${esc(outlet)}\\s*:\\s*`, "i");
  let body = text.replace(prefix, "");
  // The text then repeats the headline before " — summary": keep the summary.
  const norm = (x: string) => x.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").toLowerCase();
  if (norm(body).startsWith(norm(m[1]))) body = body.slice(m[1].length).replace(/^\s*[—–:-]\s*/, "");
  return { title: m[1], credit, text: body || text };
}
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Aggregator feeds put link/score metadata where the article text would be
// (seen: hnrss.org — "Article URL: … Comments URL: … Points: 198 # Comments:
// 83"). It's not content: removed, leaving just the title for such items.
function stripFeedMetadata(text: string): string {
  return text
    .replace(/\b(Article URL|Comments URL|URL):\s*\S+/gi, " ")
    .replace(/\bPoints:\s*\d+/gi, " ")
    .replace(/#\s*Comments:\s*\d+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// A publication's events desk ("TechCrunch Events") posts conference promos —
// session line-ups, judges, pass discounts, exhibit tables — in its news feed.
// They reached stories and the fallback front page as ads (2026-09-28).
export const isEventPromo = (item: SourceItem) => /\bevents$/i.test(item.author?.trim() ?? "");

export function withinLookback(items: SourceItem[], now: Date): SourceItem[] {
  return items.filter((i) => Date.parse(i.publishedAt) >= now.getTime() - lookbackHours(i.source === "youtube" ? "youtube" : "rss") * 3_600_000);
}

export async function fetchAllFeeds(
  feeds: FeedConfig[],
  readerId: string,
  now = new Date()
): Promise<{ items: SourceItem[]; errors: { feed: string; error: string }[] }> {
  const items: SourceItem[] = [];
  const errors: { feed: string; error: string }[] = [];

  const results = await Promise.allSettled(
    feeds.map((feed) => fetchFeed(feed, readerId))
  );

  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      items.push(...result.value);
    } else {
      errors.push({ feed: feeds[i].url, error: String(result.reason) });
    }
  });

  // Only what was published inside each source's window (RSS_LOOKBACK_HOURS /
  // YOUTUBE_LOOKBACK_HOURS). A feed lists whatever it still holds — a YouTube
  // channel feed its last 15 uploads, however old.
  const fresh = withinLookback(items, now);
  if (fresh.length < items.length) console.log(`ingest(rss): kept ${fresh.length} of ${items.length} feed items (${items.length - fresh.length} older than the lookback window)`);
  const news = fresh.filter((i) => !isEventPromo(i));
  if (news.length < fresh.length) console.log(`ingest(rss): skipped ${fresh.length - news.length} event promo(s)`);
  return { items: news, errors };
}
