// Shared types, mirroring the shapes defined in the original engineering brief.

export type SourceType = "email" | "rss" | "youtube" | "x";

export interface SourceItem {
  id: string; // stable hash
  source: SourceType;
  readerId: string;
  url?: string; // for QR code / citation
  author: string;
  publishedAt: string; // ISO
  title?: string;
  text: string; // cleaned plain text
  publication?: string; // where it was published, for source lines: a feed name ("BBC World News") or "X"
  // The item's own picture, as its feed or X gives it (step 2e, user decision
  // 2026-09-30: all sources, credited). Articles without one may still get
  // their page's preview image when the images are resolved (lib/images.ts).
  image?: { url: string; credit: string };
  // Set when a print-quality picture was found for it tonight (lib/images.ts);
  // the writer sees it as "PHOTO".
  photo?: boolean;
  // Signals for the week's top stories (user decision, 2026-10-02: a weekly
  // paper with the top things from the week): an X post's likes and reposts
  // as X reports them, and how many outlets this week ran the same story
  // (lib/weekRank.ts). Shown to the models; never printed.
  engagement?: { likes: number; reposts: number; replies: number; quotes: number };
  coverage?: number;
  // Which story it reports, decided once per paper before writing (lib/stories.ts):
  // items with the same storyId are one story, printed once.
  storyId?: string;
}

export interface Reader {
  readerCode: string; // e.g. "R001"
  name: string;
  plusAddress: string; // personal forwarding address, e.g. "in+r001@ourdomain.test"
  timeZone: string;
  interests: string[];
  topicsToSkip: string[];
  tone: string;
  youtubeChannelIds: string[]; // per-reader YouTube channels, per the brief's data model
  // Reader's own X handle (no "@"), used to resolve who they follow. Optional
  // and opt-in per reader (unlike youtubeChannelIds, not a REQUIRED_FIELD in
  // readers.ts) — X ingestion degrades to a no-op for any reader without one,
  // and for every reader until X_API_BEARER_TOKEN is actually set in .env
  // (see src/ingest/x.ts). Existing readers (R000-R002) don't need updating.
  xHandle?: string;
  // Only "active" readers get a paper. Website sign-ups start "pending" until
  // their subscription is activated (db/migrations/003); "cancelled" ends it.
  status: ReaderStatus;
  forwardConfirmed: boolean;
}

export type ReaderStatus = "pending" | "active" | "paused" | "cancelled";

export interface FactCheckStats {
  totalStories: number;
  revisedStories: number;
}

export interface CheckResult {
  name: string;
  passed: boolean;
  detail?: string;
  // true when this check genuinely can't run yet (e.g. fact-check removal
  // rate, before Stage 1.5 adds a real fact-check pass) — distinct from a
  // failure, so it doesn't silently masquerade as "passed" or "failed".
  skipped?: boolean;
}
