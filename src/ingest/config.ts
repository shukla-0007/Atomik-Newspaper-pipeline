// Shared feed list (same for every reader — this is the brief's "union fetch"
// pattern: shared sources are fetched once, not per reader). Per-reader
// YouTube channels come from the reader's own record (Step 4) instead, via
// youtubeFeedUrl() below.

export interface FeedConfig {
  url: string;
  source: "rss" | "youtube";
  label: string; // human-readable name, used as `author` fallback
}

export const SHARED_FEEDS: FeedConfig[] = [
  { url: "https://hnrss.org/frontpage", source: "rss", label: "Hacker News" },
  { url: "https://feeds.bbci.co.uk/news/world/rss.xml", source: "rss", label: "BBC World News" },
  { url: "https://www.theverge.com/rss/index.xml", source: "rss", label: "The Verge" },
];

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
