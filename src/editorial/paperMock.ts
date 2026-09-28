import type { Reader, SourceItem } from "../types/index.js";
import type { BriefItem, Paper, SectionPage, StoryBlock } from "../render/v2/types.js";
import { BRAND, feedbackUrl, masthead, sourceLineFor, windowLabel } from "../render/v2/brand.js";
import { lookbackHours } from "../ingest/config.js";
import { keywordsFrom, matchesAny } from "../lib/text.js";

// Deterministic Atomik News paper — no AI. Two uses:
//   1. free test runs (the default, no --ai), to exercise the whole pipeline at $0;
//   2. the FALLBACK edition, built from shared web feeds only when a reader's
//      own sources or the AI stage fail, so no reader is ever skipped.
//
// Nothing here is written: every headline is the source's own title (or, for
// an untitled X post, the post's opening words), every body is the source's
// own text cut at whole sentences. So it can't invent anything — and in the
// fallback case that's exactly what goes to print.
//
// Placement: X posts fill page 2 (when there are too few — a thin X night — page 2
// becomes more web stories under an honest heading), web items fill the front
// and page 3, the longest remaining web item is the page-4 deep dive. Lists are
// over-provisioned; the fit step keeps what fits. The stat strip, VC wire and
// short version need figures and takeaways extracted by the AI stage, so they
// stay empty here (the fit step then picks the banner front page).

const MIN_X_ITEMS_FOR_X_PAGE = 4;

const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const sentences = (t: string) => [...segmenter.segment(t)].map((s) => s.segment.trim()).filter(Boolean);
const words = (t: string) => t.trim().split(/\s+/).filter(Boolean);

function excerpt(text: string, maxSentences: number): string[] {
  // Linked-page metadata lines added by X ingestion are context for the AI, not print.
  const body = text.split("\n").filter((l) => !l.startsWith("[Linked page:")).join(" ");
  const kept = sentences(body).slice(0, maxSentences).join(" ");
  return kept ? [kept] : [];
}

// A headline can't be trimmed by the fit step, so a feed title too long for
// the layout is cut at its first natural break (a colon, dash or semicolon
// after the first few words), else at a word, marked "…". Removal only.
const MAX_HEADLINE_CHARS = 90;
export function clampHeadline(t: string): string {
  if (t.length <= MAX_HEADLINE_CHARS) return t;
  for (const re of [/: /, / — /, / – /, /; /, / \| /, / - /]) {
    const i = t.search(re);
    if (i >= 25 && i <= MAX_HEADLINE_CHARS) return t.slice(0, i);
  }
  const cut = t.slice(0, MAX_HEADLINE_CHARS);
  return `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}

function headlineFor(item: SourceItem): string {
  if (item.title?.trim()) return clampHeadline(item.title.trim());
  const first = sentences(item.text.split("\n")[0])[0] ?? item.text;
  const w = words(first);
  return w.length <= 12 ? first.replace(/[.!?]+$/, "") : `${w.slice(0, 12).join(" ")}…`;
}

function kickerFor(item: SourceItem): string {
  return item.source === "x" ? `X · ${item.author}` : item.publication ?? "Web";
}

function story(item: SourceItem, maxSentences: number): StoryBlock {
  return { kicker: kickerFor(item), headline: headlineFor(item), paragraphs: excerpt(item.text, maxSentences), source: sourceLineFor(item), sourceIds: [item.id] };
}

function brief(item: SourceItem): BriefItem {
  return { lead: "", text: headlineFor(item), source: item.source === "x" ? item.author : item.publication ?? item.author, sourceIds: [item.id] };
}

function rank(items: SourceItem[], reader: Reader): SourceItem[] {
  const interests = keywordsFrom(reader.interests);
  const score = (i: SourceItem) => (matchesAny(`${i.title ?? ""} ${i.text}`, interests) ? 1 : 0);
  return [...items].sort((a, b) => score(b) - score(a) || Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

// Enough text to fill a lead's excerpt (the front lead holds ~150 words).
const LEAD_MIN_WORDS = 100;

export interface MockPaperOptions {
  date: string;
  issueNumber?: number;
  fallback: boolean;
}

export function buildMockPaper(reader: Reader, items: SourceItem[], opts: MockPaperOptions): Paper {
  const skip = keywordsFrom(reader.topicsToSkip);
  // Posts of a few words ("shipped") carry no news: never printed. Title-only
  // items (e.g. Hacker News, whose feed has no article text) can still be
  // one-line briefs, but never stories.
  const hasText = (i: SourceItem) => excerpt(i.text, 1).length > 0 && words(i.text).length >= 5;
  const eligible = items.filter((i) => !matchesAny(`${i.title ?? ""} ${i.text}`, skip) && (hasText(i) || Boolean(i.title?.trim())));
  // The fallback edition never uses anything personal (X, email): shared web feeds only.
  const web = rank(eligible.filter((i) => i.source === "rss" || i.source === "youtube"), reader);
  const x = opts.fallback ? [] : rank(eligible.filter((i) => i.source === "x"), reader);

  const used = new Set<string>();
  const take = (pool: SourceItem[], n: number, pred: (i: SourceItem) => boolean = hasText) => {
    const out: SourceItem[] = [];
    for (const i of pool) {
      if (out.length >= n) break;
      if (used.has(i.id) || !pred(i)) continue;
      used.add(i.id);
      out.push(i);
    }
    return out;
  };
  const substantial = (i: SourceItem) => words(i.text).length >= 30;
  // A lead: the top-ranked item with enough text to fill a lead, otherwise the
  // longest one left — consuming exactly one. (Taking the first 30-word item
  // led a fallback edition with a 35-word event advert and left the front lead
  // mostly empty, 2026-09-28.)
  const takeOne = (pool: SourceItem[]): SourceItem | undefined => {
    const longest = pool.filter((i) => !used.has(i.id) && hasText(i)).sort((a, b) => words(b.text).length - words(a.text).length)[0];
    return take(pool, 1, (i) => words(i.text).length >= LEAD_MIN_WORDS)[0] ?? (longest && take([longest], 1)[0]) ?? take(pool, 1)[0];
  };

  // Front page lead first, then the deep dive is reserved straight away — the
  // longest remaining web item — so pages 2-3 can't use up every substantial
  // item on a thin night and leave page 4 empty. (Found on a real run where a
  // rate-limited feed left fewer web items than usual.)
  const leadItem = takeOne(web);
  const deepItem = web.filter((i) => !used.has(i.id) && hasText(i)).sort((a, b) => words(b.text).length - words(a.text).length)[0];
  if (deepItem) used.add(deepItem.id);
  const xPage = x.length >= MIN_X_ITEMS_FOR_X_PAGE;
  const feedItems = xPage ? take(x, 3) : take(web, 3);
  const [anchorItem] = take(web, 1, substantial);
  const inBriefItems = take(web, 5, () => true);

  // Page 2: the reader's X feed, or — on a thin X night — more web stories, honestly labelled.
  const p2Pool = xPage ? x : web;
  const p2Lead = takeOne(p2Pool);
  // On a web-only night pages 2 and 3 share one pool: page 3's lead is
  // reserved now and the remaining stories are split, so page 3 isn't left
  // empty. (Found on a fallback edition once feeds were limited to the last
  // 24 hours and Hacker News was rate-limited, 2026-09-26.)
  const p3Reserved = xPage ? undefined : takeOne(web);
  const webStoriesLeft = web.filter((i) => !used.has(i.id) && hasText(i)).length;
  const p2Stories = take(p2Pool, xPage ? 10 : Math.min(10, Math.ceil(webStoriesLeft / 2)));
  const quoteItem = xPage ? x.find((i) => !used.has(i.id) && words(i.text).length >= 8 && words(i.text).length <= 30 && !i.text.includes("[Linked page:")) : undefined;
  if (quoteItem) used.add(quoteItem.id);
  const p2Hits = take(p2Pool, 9, () => true);
  const page2: SectionPage = {
    label: xPage ? "From your X feed" : "More from around the web",
    intro: xPage ? `Posts from the accounts you follow · ${windowLabel(lookbackHours("x"))}` : opts.fallback ? "Your personal sources were unavailable tonight — from shared feeds instead" : "Not enough from your X feed tonight — more from the sites you read instead",
    lead: p2Lead ? story(p2Lead, 12) : { headline: "Nothing new from your feed tonight", paragraphs: [] },
    stories: p2Stories.map((i) => story(i, 3)),
    quote: quoteItem ? { quote: quoteItem.text.trim(), attribution: quoteItem.author, url: quoteItem.url, sourceIds: [quoteItem.id] } : undefined,
    quickHits: p2Hits.map(brief),
  };

  // Page 3: web.
  const p3Lead = p3Reserved ?? takeOne(web);
  const p3Stories = take(web, 10);
  const p3Hits = take(web, 9, () => true);
  const page3: SectionPage = {
    label: "Around the web",
    intro: `From the sites you read · ${windowLabel(Math.max(lookbackHours("rss"), lookbackHours("youtube")))}`,
    lead: p3Lead ? story(p3Lead, 12) : { headline: "Nothing new from the web tonight", paragraphs: [] },
    stories: p3Stories.map((i) => story(i, 3)),
    quickHits: p3Hits.map(brief),
  };

  // Page 4: the deep dive reserved above, plus stories to fill beneath it.
  const backStories = take(web, 8);
  const more = take(web, 13, () => true);

  const allCited = [leadItem, ...feedItems, anchorItem, ...inBriefItems, p2Lead, ...p2Stories, quoteItem, ...p2Hits, p3Lead, ...p3Stories, ...p3Hits, deepItem, ...backStories, ...more].filter(Boolean) as SourceItem[];

  const lead = leadItem ? story(leadItem, 6) : { headline: "No stories available tonight", paragraphs: [] };
  return {
    front: {
      variant: "classic",
      masthead: masthead({ readerName: reader.name, date: opts.date, issueNumber: opts.issueNumber, sourceCount: new Set(allCited.map((i) => i.id)).size }),
      stats: [],
      lead: { ...lead, kicker: opts.fallback ? "Tonight's edition · shared sources" : lead.kicker },
      feed: feedItems.map((i) => story(i, 3)),
      wire: [],
      anchor: anchorItem ? story(anchorItem, 4) : undefined,
      inBrief: inBriefItems.map(brief),
      footer: { left: BRAND.footer },
    },
    page2,
    page3,
    page4: {
      deepDive: deepItem ? { ...story(deepItem, 40), kicker: "Deep dive" } : { headline: "No deep dive tonight", paragraphs: [] },
      worthWatching: [],
      stories: backStories.map((i) => story(i, 3)),
      moreThisWeek: more.map(brief),
      feedback: {
        headline: "Tell us what you think",
        text: feedbackUrl() ? "Scan to tell us what you liked, what you didn't, and what you'd add." : "Your feedback shapes tomorrow's edition.",
        url: feedbackUrl(),
      },
      colophon: BRAND.colophon,
    },
  };
}
