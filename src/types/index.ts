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
  status: "active" | "paused";
  forwardConfirmed: boolean;
}

export interface Story {
  section: string;
  headline: string;
  dek?: string;
  body: string;
  sourceIds: string[];
}

export interface Edition {
  readerCode: string;
  date: string; // ISO date
  // Sequential count of editions this reader has received, per the brief's
  // masthead spec ("reader name, reader code, issue number and date").
  // Optional because the editorial modules (mock + AI) build Editions
  // without filesystem access — pipeline.ts is the only place that knows
  // the output directory, so it's the only place that sets this, right
  // after an Edition is constructed and before it's rendered.
  issueNumber?: number;
  page1: { lead: Story; briefs: [Story, Story] };
  page2: { inbox: Story[] };
  page3: { feeds: Story[] };
  page4: { deepDive: Story; worthWatching: Story[]; funFact: string };
  isFallback: boolean;
}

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
