import type { Edition, Reader, SourceItem, Story } from "../types/index.js";

// Stage 1 / Step 5: mock editorial stage. Deterministic selection + fixed
// templated text — NO LLM call. Purpose: prove the data contract between
// ingestion and rendering (the Edition schema, word budgets, sourceIds)
// works end to end before Stage 1.5 spends anything on real Claude calls.
//
// Story bodies here are raw truncated source excerpts, NOT written prose —
// this stage never claims to produce real editorial quality. Stage 1.5
// (Step 10) replaces this module's internals with cluster -> write ->
// fact-check, keeping the same Edition output shape.
//
// Stage 1 / Step 8: buildFallbackEdition below — per the brief, a fallback
// edition is generated whenever a reader's personal sources fail, so no
// reader is ever skipped. It's restricted to shared/non-personal data only
// (the SHARED_FEEDS RSS pool — never email, never the reader's own YouTube
// subscriptions), same restriction the brief places on its Exa+X fallback.

const WORD_BUDGETS = {
  lead: 350,
  brief: 80,
  inboxItem: 90,
  feedItem: 80,
  deepDive: 450,
} as const;

// Interests/skip topics are phrases like "AI/tech industry news" — matching
// the whole phrase verbatim against article text almost never hits. Instead,
// tokenize into individual words (>=4 chars, to cut noise from short words
// like "ai" false-matching inside unrelated words) and match any of them as
// a word-start prefix (so "tech" also matches "technology").
function keywordsFrom(phrases: string[]): string[] {
  const words = phrases.flatMap((p) => p.toLowerCase().split(/[^a-z0-9]+/)).filter((w) => w.length >= 4);
  return [...new Set(words)];
}

function matchesAny(haystack: string, keywords: string[]): boolean {
  const lower = haystack.toLowerCase();
  return keywords.some((k) => new RegExp(`\\b${k}`).test(lower));
}

function truncateWords(text: string, maxWords: number): string {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return text.trim();
  return words.slice(0, maxWords).join(" ") + "…";
}

function toStory(item: SourceItem, section: string, wordBudget: number): Story {
  return {
    section,
    headline: item.title ?? `${item.author}: untitled`,
    dek: "[MOCK — unedited source excerpt, not written prose]",
    body: truncateWords(item.text, wordBudget),
    sourceIds: [item.id],
  };
}

function rankByInterest(items: SourceItem[], interestKeywords: string[]): SourceItem[] {
  return [...items].sort((a, b) => {
    const aScore = matchesAny(`${a.title ?? ""} ${a.text}`, interestKeywords) ? 1 : 0;
    const bScore = matchesAny(`${b.title ?? ""} ${b.text}`, interestKeywords) ? 1 : 0;
    if (aScore !== bScore) return bScore - aScore;
    return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime();
  });
}

interface AssembleOptions {
  isFallback: boolean;
  inboxFilter: (item: SourceItem) => boolean;
  feedFilter: (item: SourceItem) => boolean;
  worthWatchingFilter: (item: SourceItem) => boolean;
  funFact: string;
  date?: string; // YYYY-MM-DD label override; defaults to today. See buildEdition's date param docs.
}

function assembleEdition(reader: Reader, items: SourceItem[], opts: AssembleOptions): Edition {
  const skipKeywords = keywordsFrom(reader.topicsToSkip);
  const interestKeywords = keywordsFrom(reader.interests);

  const notSkipped = items.filter(
    (item) => !matchesAny(`${item.title ?? ""} ${item.text}`, skipKeywords)
  );
  const ranked = rankByInterest(notSkipped, interestKeywords);

  const used = new Set<string>();
  function take(pool: SourceItem[], n: number): SourceItem[] {
    const picked: SourceItem[] = [];
    for (const item of pool) {
      if (picked.length >= n) break;
      if (used.has(item.id)) continue;
      used.add(item.id);
      picked.push(item);
    }
    return picked;
  }

  const inboxPool = ranked.filter(opts.inboxFilter);
  const feedPool = ranked.filter(opts.feedFilter);
  const worthWatchingPool = ranked.filter(opts.worthWatchingFilter);

  const [leadItem] = take(ranked, 1);
  const briefItems = take(ranked, 2);
  const inboxItems = take(inboxPool, 5);
  const feedItems = take(feedPool, 6);
  const [deepDiveItem] = take(ranked, 1);
  const worthWatchingItems = take(worthWatchingPool, 2);

  const placeholderStory: Story = {
    section: "placeholder",
    headline: "(no eligible item — too few sources for this slot)",
    body: "",
    sourceIds: [],
  };

  const briefs: [Story, Story] = [
    briefItems[0] ? toStory(briefItems[0], "brief", WORD_BUDGETS.brief) : placeholderStory,
    briefItems[1] ? toStory(briefItems[1], "brief", WORD_BUDGETS.brief) : placeholderStory,
  ];

  return {
    readerCode: reader.readerCode,
    date: opts.date ?? new Date().toISOString().slice(0, 10),
    page1: {
      lead: leadItem ? toStory(leadItem, "lead", WORD_BUDGETS.lead) : placeholderStory,
      briefs,
    },
    page2: {
      inbox: inboxItems.map((i) => toStory(i, "inbox", WORD_BUDGETS.inboxItem)),
    },
    page3: {
      feeds: feedItems.map((i) => toStory(i, "feeds", WORD_BUDGETS.feedItem)),
    },
    page4: {
      deepDive: deepDiveItem
        ? toStory(deepDiveItem, "deepDive", WORD_BUDGETS.deepDive)
        : placeholderStory,
      worthWatching: worthWatchingItems.map((i) => toStory(i, "worthWatching", WORD_BUDGETS.feedItem)),
      funFact: opts.funFact,
    },
    isFallback: opts.isFallback,
  };
}

export async function buildEdition(reader: Reader, items: SourceItem[], date?: string): Promise<Edition> {
  return assembleEdition(reader, items, {
    isFallback: false,
    inboxFilter: (i) => i.source === "email",
    feedFilter: (i) => i.source === "rss" || i.source === "youtube",
    worthWatchingFilter: (i) => i.source === "youtube",
    funFact:
      "This edition was built by the Stage 1 mock editorial stage — no AI was used to select or write this content.",
    date,
  });
}

export async function buildFallbackEdition(reader: Reader, items: SourceItem[], date?: string): Promise<Edition> {
  // Restrict to shared/non-personal sources only — mirrors the brief's rule
  // that the fallback edition uses only shared (Exa+X, here: shared RSS)
  // data, never anything reader-specific that might be the thing that failed.
  const sharedOnly = items.filter((i) => i.source === "rss");
  return assembleEdition(reader, sharedOnly, {
    isFallback: true,
    inboxFilter: () => true,
    feedFilter: () => true,
    worthWatchingFilter: () => false, // no YouTube in the fallback pool
    funFact:
      "This is a fallback edition. Your personal sources were unavailable tonight, so this edition was built from general shared sources only — you're never skipped.",
    date,
  });
}
