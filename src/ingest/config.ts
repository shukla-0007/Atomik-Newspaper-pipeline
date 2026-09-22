// Stage 1 / Step 2: static feed list. Not reader-specific yet — that arrives
// in Step 4 (local reader record), where a reader's `interests` will map to
// a subset of feeds instead of everyone getting the same fixed list.

export interface FeedConfig {
  url: string;
  source: "rss" | "youtube";
  label: string; // human-readable name, used as `author` fallback
}

export const FEEDS: FeedConfig[] = [
  { url: "https://hnrss.org/frontpage", source: "rss", label: "Hacker News" },
  { url: "https://feeds.bbci.co.uk/news/world/rss.xml", source: "rss", label: "BBC World News" },
  { url: "https://www.theverge.com/rss/index.xml", source: "rss", label: "The Verge" },
  // YouTube channel feed format per the brief: videos.xml?channel_id=<id>
  // Example: Google Developers channel (public, stable ID, safe as a test fixture).
  {
    url: "https://www.youtube.com/feeds/videos.xml?channel_id=UC_x5XG1OV2P6uZZ5FSM9Ttw",
    source: "youtube",
    label: "Google Developers (YouTube)",
  },
];
