import type { Reader, SourceItem } from "../types/index.js";
import type { BriefItem, Paper, SectionPage, StoryBlock } from "../render/v2/types.js";
import { BRAND, feedbackUrl, masthead, sourceLineFor, webPage2Intro, windowLabel } from "../render/v2/brand.js";
import { lookbackHours } from "../ingest/config.js";
import { isSponsored, keywordsFrom, matchesAny } from "../lib/text.js";
import { splitSentences } from "../lib/sentences.js";
import { NOT_A_STATEMENT } from "../lib/topUp.js";
import { printedStory, storyMatcher, weekScore, type PrintedStory } from "../lib/weekRank.js";

// Deterministic Atomik News paper — no AI. Two uses:
//   1. free test runs (the default, no --ai), to exercise the whole pipeline at $0;
//   2. the FALLBACK edition, built when a reader's own sources or the AI stage
//      fail, so no reader is ever skipped. When only the AI stage failed, the
//      reader's X posts were fetched fine and are printed as usual (each in its
//      author's own words, credited to the @handle); when their own sources
//      failed, it's shared web feeds only.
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

const sentences = (t: string) => splitSentences(t);
const words = (t: string) => t.trim().split(/\s+/).filter(Boolean);

// Bare links in a post ("https://x.com/…/photo/1", a quoted post's address)
// print as unreadable strings; the links page has each item's address.
// Removal only.
const withoutUrls = (t: string) => t.replace(/\s*https?:\/\/\S+/g, "").trim();

// Some feeds cut their summary off mid-word and append a link line ("…here are
// Goog … Read the full story at The Verge." printed on a fallback front page,
// 2026-10-01): the link line goes, and so does the cut-off last sentence when
// there's a whole one before it. Removal only.
function untruncated(body: string): string {
  const t = body.replace(/\s*(\.\.\.|…)?\s*(Read the full story|Continue reading)\b.*$/i, " …").trim();
  if (!/(\.\.\.|…)$/.test(t)) return t;
  const ss = sentences(t);
  return ss.length > 1 ? ss.slice(0, -1).join(" ") : t;
}

/** An item's text as it may be printed: one paragraph, without linked-page
 *  lines, bare links or a feed's cut-off ending. Removal only. */
export function printableText(text: string): string {
  // Linked-page metadata lines added by X ingestion are context for the AI, not print.
  return untruncated(withoutUrls(text.split("\n").filter((l) => !l.startsWith("[Linked page:")).join(" ")));
}

function excerpt(text: string, maxSentences: number): string[] {
  const kept = sentences(printableText(text)).slice(0, maxSentences).join(" ");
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

export function headlineFor(item: SourceItem): string {
  if (item.title?.trim()) return clampHeadline(item.title.trim());
  const text = withoutUrls(item.text);
  const first = sentences(text.split("\n")[0])[0] ?? text;
  const w = words(first);
  return w.length <= 12 ? first.replace(/[.!?]+$/, "") : `${w.slice(0, 12).join(" ")}…`;
}

function kickerFor(item: SourceItem): string {
  return item.source === "x" ? `X · ${item.author}` : item.publication ?? "Web";
}

function story(item: SourceItem, maxSentences: number): StoryBlock {
  return { kicker: kickerFor(item), headline: headlineFor(item), paragraphs: excerpt(item.text, maxSentences), source: sourceLineFor(item), sourceIds: [item.id] };
}

// A one-liner is a whole sentence (user, 2026-10-25: quick hits ending "…"
// read as half-written X posts): an article's title, or a post whose first
// sentence is short enough. A post that opens with a longer sentence isn't
// used as a one-liner at all.
const ONE_LINER_MAX_WORDS = 20;
function oneLiner(item: SourceItem): string | undefined {
  const title = item.title?.trim();
  // A web line is a statement of news (lib/topUp.ts NOT_A_STATEMENT: no questions,
  // first-person columns, listicles or reviews). X posts are the reader's own feed, in their authors' words.
  const statement = (t: string) => (item.source === "x" || !NOT_A_STATEMENT.test(t) ? t : undefined);
  if (title) {
    if (!statement(title)) return undefined;
    // A one-liner can wrap, so a title is printed whole up to 25 words; a longer
    // one only when it has a natural break (never cut with "…").
    if (words(title).length <= 25) return title;
    const clamped = clampHeadline(title);
    return clamped.endsWith("…") ? undefined : clamped;
  }
  const first = sentences(withoutUrls(item.text).split("\n")[0])[0];
  return first && words(first).length <= ONE_LINER_MAX_WORDS ? statement(first) : undefined;
}
const hasOneLiner = (i: SourceItem) => oneLiner(i) !== undefined;

function brief(item: SourceItem): BriefItem {
  return { lead: "", text: oneLiner(item) ?? headlineFor(item), source: item.source === "x" ? item.author : item.publication ?? item.author, sourceIds: [item.id] };
}

// The week's strongest first (lib/weekRank.ts: how many outlets ran the story,
// likes and reposts, the reader's interests), newest first among equals.
function rank(items: SourceItem[], reader: Reader): SourceItem[] {
  const interests = keywordsFrom(reader.interests);
  return [...items].sort((a, b) => weekScore(b, interests) - weekScore(a, interests) || Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

// Enough text to fill a lead's excerpt (the front lead holds ~150 words).
const LEAD_MIN_WORDS = 100;
// A deep dive with a picture needs about this much text to fill its page (picture-card layout).
const DEEP_MIN_WORDS = 150;

export interface MockPaperOptions {
  date: string;
  issueNumber?: number;
  fallback: boolean;
  /** The reader's own sources (X) couldn't be fetched: the fallback is shared
   *  web feeds only and says so. Otherwise the AI stage failed and their X
   *  posts are still used. */
  sourcesFailed?: boolean;
  /** Whether an item has a print-quality picture: leads prefer one. */
  pictured?: (id: string) => boolean;
}

export function buildMockPaper(reader: Reader, items: SourceItem[], opts: MockPaperOptions): Paper {
  const skip = keywordsFrom(reader.topicsToSkip);
  // Posts of a few words ("shipped") carry no news: never printed. Title-only
  // items (e.g. Hacker News, whose feed has no article text) can still be
  // one-line briefs, but never stories.
  // @mentions don't count: a reply that's mostly mentions says nothing.
  const hasText = (i: SourceItem) => excerpt(i.text, 1).length > 0 && words(withoutUrls(i.text)).filter((w) => !w.startsWith("@")).length >= 5;
  // Deals and promo pieces ("30% Off Canon Promo Codes") are never printed — the writer's rule too.
  const promo = (i: SourceItem) => /promo codes?|coupons?|\b\d+% off\b|\bdeals? (of|on|for)\b|buying guide|best .{0,40} deals/i.test(i.title ?? "");
  const eligible = items.filter((i) => !promo(i) && !isSponsored(i) && !matchesAny(`${i.title ?? ""} ${i.text}`, skip) && (hasText(i) || Boolean(i.title?.trim())));
  // X posts are used whenever they were fetched — including in the fallback
  // edition when only the AI stage failed (it used to drop them, which printed
  // a paper with no X at all on a night X worked fine, 2026-10-01).
  const web = rank(eligible.filter((i) => i.source === "rss" || i.source === "youtube"), reader);
  const x = opts.sourcesFailed ? [] : rank(eligible.filter((i) => i.source === "x"), reader);

  const used = new Set<string>();
  // One story, once (lib/weekRank.ts): another outlet's copy of a story
  // already in the paper is skipped (the strongest copy comes first in rank order).
  const sameStoryAs = storyMatcher(items);
  const told: PrintedStory[] = [];
  const storyOf = (i: SourceItem) => printedStory(headlineFor(i), [i]);
  const retells = (i: SourceItem) => {
    const story = storyOf(i);
    return told.some((t) => sameStoryAs(t, story));
  };
  const take = (pool: SourceItem[], n: number, pred: (i: SourceItem) => boolean = hasText) => {
    const out: SourceItem[] = [];
    for (const i of pool) {
      if (out.length >= n) break;
      if (used.has(i.id) || !pred(i) || retells(i)) continue;
      used.add(i.id);
      told.push(storyOf(i));
      out.push(i);
    }
    return out;
  };
  const substantial = (i: SourceItem) => words(i.text).length >= 30;
  // A lead: the top-ranked item with enough text to fill a lead, otherwise the
  // longest one left — consuming exactly one. (Taking the first 30-word item
  // led a fallback edition with a 35-word event advert and left the front lead
  // mostly empty, 2026-09-28.)
  // Among those, one with a picture first: a lead's space is sized for a
  // photo plus text, and without one a fallback front page printed 114 words
  // in a three-column lead, two columns empty (2026-10-01).
  const pictured = opts.pictured ?? (() => false);
  const takeOne = (pool: SourceItem[]): SourceItem | undefined => {
    const longest = pool.filter((i) => !used.has(i.id) && hasText(i) && !retells(i)).sort((a, b) => words(b.text).length - words(a.text).length)[0];
    const leadLength = (i: SourceItem) => words(i.text).length >= LEAD_MIN_WORDS;
    return take(pool, 1, (i) => leadLength(i) && pictured(i.id))[0] ?? take(pool, 1, leadLength)[0] ?? (longest && take([longest], 1)[0]) ?? take(pool, 1)[0];
  };

  // Front page lead first, then the deep dive is reserved straight away — the
  // longest remaining web item — so pages 2-3 can't use up every substantial
  // item on a thin night and leave page 4 empty. (Found on a real run where a
  // rate-limited feed left fewer web items than usual.)
  const leadItem = takeOne(web);
  // The longest one with a picture when it's substantial (a text-only deep dive
  // left page 4 without a photo, 2026-10-01), else the longest.
  const byLength = web.filter((i) => !used.has(i.id) && hasText(i) && !retells(i)).sort((a, b) => words(b.text).length - words(a.text).length);
  const deepItem = byLength.find((i) => pictured(i.id) && words(i.text).length >= DEEP_MIN_WORDS) ?? byLength[0];
  if (deepItem) {
    used.add(deepItem.id);
    told.push(storyOf(deepItem));
  }
  const xPage = x.length >= MIN_X_ITEMS_FOR_X_PAGE;
  const feedItems = xPage ? take(x, 3) : take(web, 3);
  const [anchorItem] = take(web, 1, substantial);
  const inBriefItems = take(web, 16, hasOneLiner); // fills the front rail too when its third feed card doesn't fit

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
  const quoteItem = xPage ? x.find((i) => !used.has(i.id) && words(withoutUrls(i.text)).length >= 8 && words(withoutUrls(i.text)).length <= 30 && !i.text.includes("[Linked page:")) : undefined;
  if (quoteItem) used.add(quoteItem.id);
  // Quick hits are over-provisioned too (9 left the rail 100mm short, 2026-10-01); the fit drops from the bottom.
  const p2Hits = take(p2Pool, 16, hasOneLiner);
  const page2: SectionPage = {
    label: xPage ? "From your X feed" : "More from around the web",
    intro: xPage
      ? `Posts from the accounts you follow${opts.fallback ? ", in their own words" : ""} · ${windowLabel(lookbackHours("x"))}`
      : webPage2Intro({ readerHasX: Boolean(reader.xHandle) || x.length > 0, sourcesFailed: opts.fallback && opts.sourcesFailed, webWindow: windowLabel(Math.max(lookbackHours("rss"), lookbackHours("youtube"))) }),
    lead: p2Lead ? story(p2Lead, 12) : { headline: "Nothing new from your feed this week", paragraphs: [] },
    stories: p2Stories.map((i) => story(i, 3)),
    quote: quoteItem ? { quote: withoutUrls(quoteItem.text), attribution: quoteItem.author, url: quoteItem.url, sourceIds: [quoteItem.id] } : undefined,
    quickHits: p2Hits.map(brief),
  };

  // Page 3: web.
  const p3Lead = p3Reserved ?? takeOne(web);
  // Page 3's top pictured stories become the front page's cards (lib/arrange.ts), so it gets the most.
  // Stories are picture cards (lib/arrange.ts): with pictures known, page 3 and
  // page 4 take items that have one; the rest still reach the paper as headlines.
  const storyPred = opts.pictured ? (i: SourceItem) => hasText(i) && pictured(i.id) : hasText;
  const p3Stories = take(web, 24, storyPred);
  const p3Hits = take(web, 16, hasOneLiner);
  const page3: SectionPage = {
    label: "Around the web",
    intro: `From the sites you read · ${windowLabel(Math.max(lookbackHours("rss"), lookbackHours("youtube")))}`,
    lead: p3Lead ? story(p3Lead, 12) : { headline: "Nothing new from the web this week", paragraphs: [] },
    stories: p3Stories.map((i) => story(i, 3)),
    quickHits: p3Hits.map(brief),
  };

  // Page 4: the deep dive reserved above, plus stories to fill beneath it.
  const backStories = take(web, 8, storyPred);
  const more = take(web, 20, hasOneLiner);

  const allCited = [leadItem, ...feedItems, anchorItem, ...inBriefItems, p2Lead, ...p2Stories, quoteItem, ...p2Hits, p3Lead, ...p3Stories, ...p3Hits, deepItem, ...backStories, ...more].filter(Boolean) as SourceItem[];

  // Over-provisioned like everything else: the fit step trims what doesn't fit.
  const lead = leadItem ? story(leadItem, 12) : { headline: "No stories available this week", paragraphs: [] };
  // The fallback says what happened: this week's stories weren't written up,
  // they're each source's own text (and, if the reader's sources failed, from
  // shared feeds only).
  const fallbackKicker = opts.sourcesFailed ? "This week's edition · shared sources" : "This week's edition · from your sources";
  return {
    front: {
      variant: "classic",
      masthead: masthead({ readerName: reader.name, date: opts.date, issueNumber: opts.issueNumber, sourceCount: new Set(allCited.map((i) => i.id)).size }),
      stats: [],
      lead: { ...lead, kicker: opts.fallback ? fallbackKicker : lead.kicker },
      feed: feedItems.map((i) => story(i, 3)),
      wire: [],
      anchor: anchorItem ? story(anchorItem, 4) : undefined,
      inBrief: inBriefItems.map(brief),
      footer: { left: BRAND.footer },
    },
    page2,
    page3,
    page4: {
      deepDive: deepItem ? { ...story(deepItem, 40), kicker: "Deep dive" } : { headline: "No deep dive this week", paragraphs: [] },
      worthWatching: [],
      stories: backStories.map((i) => story(i, 3)),
      moreThisWeek: more.map(brief),
      feedback: {
        headline: "Tell us what you think",
        text: feedbackUrl() ? "Scan to tell us what you liked, what you didn't, and what you'd add." : "Your feedback shapes next week's edition.",
        url: feedbackUrl(),
      },
      colophon: BRAND.colophon,
    },
  };
}
