import Parser from "rss-parser";
import type { SourceItem, SourceType } from "../types/index.js";
import { stableHash, stripHtml } from "../lib/text.js";
import type { FeedConfig } from "./config.js";

const parser = new Parser({ timeout: 10_000 });

export async function fetchFeed(
  feed: FeedConfig,
  readerId: string
): Promise<SourceItem[]> {
  const parsed = await parser.parseURL(feed.url);
  const source: SourceType = feed.source === "youtube" ? "youtube" : "rss";

  return (parsed.items ?? []).map((item) => {
    const url = item.link ?? feed.url;
    const publishedAt = item.isoDate ?? item.pubDate ?? new Date().toISOString();
    const rawText = item.contentSnippet ?? item.content ?? item.summary ?? "";

    return {
      id: stableHash(source, url, publishedAt),
      source,
      readerId,
      url,
      author: item.creator ?? item.author ?? feed.label,
      publishedAt,
      title: item.title,
      text: stripHtml(rawText),
    } satisfies SourceItem;
  });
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
