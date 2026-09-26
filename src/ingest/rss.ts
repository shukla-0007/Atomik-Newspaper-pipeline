import Parser from "rss-parser";
import type { SourceItem, SourceType } from "../types/index.js";
import { stableHash, stripHtml } from "../lib/text.js";
import type { FeedConfig } from "./config.js";

const parser = new Parser({ timeout: 10_000 });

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

export async function fetchFeed(
  feed: FeedConfig,
  readerId: string
): Promise<SourceItem[]> {
  const parsed = await parseWithRetry(feed.url);
  const source: SourceType = feed.source === "youtube" ? "youtube" : "rss";
  // A YouTube channel feed names its channel in <title> ("Google for
  // Developers"); the configured label only knows the channel id.
  const publication = (feed.source === "youtube" && parsed.title?.trim()) || feed.label;

  return (parsed.items ?? []).map((item) => {
    const url = item.link ?? feed.url;
    const publishedAt = item.isoDate ?? item.pubDate ?? new Date().toISOString();
    // The HTML body first: rss-parser's contentSnippet strips tags but keeps the
    // text inside <script> blocks, which stripHtml removes properly.
    const rawText = item.content ?? item.contentSnippet ?? item.summary ?? "";

    return {
      id: stableHash(source, url, publishedAt),
      source,
      readerId,
      url,
      author: item.creator ?? item.author ?? publication,
      publishedAt,
      title: item.title ? stripHtml(item.title) : undefined,
      text: stripFeedMetadata(stripHtml(rawText)),
      publication,
    } satisfies SourceItem;
  });
}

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

export async function fetchAllFeeds(
  feeds: FeedConfig[],
  readerId: string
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

  return { items, errors };
}
