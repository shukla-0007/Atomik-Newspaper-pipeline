import type { Reader, SourceItem } from "../types/index.js";
import { keywordsFrom, matchesAny } from "./text.js";

// The week's top stories (user decision, 2026-10-02: the paper runs once a
// week, with the content of the week and its top things). Two signals, both
// from what the sources themselves say — nothing judged here is printed:
//   coverage   — how many outlets ran the same story this week (titles
//                sharing most of their key words); a story everyone covered
//                is a big one.
//   engagement — an X post's likes and reposts, as X reports them.
// They're shown to the selection and writing models next to each item, and
// they order the shortlist the selection model ranks from: a week is ~1,000+
// items, far more than one prompt should carry.

const STOP = new Set(["that", "this", "with", "from", "have", "will", "their", "about", "after", "into", "your", "what", "when", "they", "says", "said", "more", "than", "over", "just", "been", "were", "which", "here", "how", "why", "new", "its", "the", "and", "for", "are", "now", "out", "could", "would", "week", "today"]);

export function keyWords(s: string): Set<string> {
  return new Set((s.toLowerCase().match(/[\p{L}\p{N}$]+/gu) ?? []).filter((w) => w.length >= 3 && !STOP.has(w)));
}

/** Two titles about the same story: they share at least two key words, and at least half of the shorter one's. */
export function sameStory(a: Set<string>, b: Set<string>): boolean {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared >= Math.max(2, Math.ceil(Math.min(a.size, b.size) * 0.5));
}

// One outlet, however many of its feeds ran it ("BBC World News", "BBC Technology").
const outletOf = (i: SourceItem) => (i.publication ?? i.author ?? "").trim().split(/\s+/)[0].toLowerCase();

/** Sets `coverage` on every titled web item: the number of outlets that ran its story. */
export function markCoverage(items: SourceItem[]): void {
  const web = items.filter((i) => i.source !== "x" && i.title?.trim());
  const words = web.map((i) => keyWords(i.title!));
  for (let a = 0; a < web.length; a++) {
    const outlets = new Set([outletOf(web[a])]);
    for (let b = 0; b < web.length; b++) if (b !== a && words[a].size && sameStory(words[a], words[b])) outlets.add(outletOf(web[b]));
    web[a].coverage = outlets.size;
  }
}

/** An X post's reach: likes, plus reposts and quotes weighted double. */
export function engagementScore(i: SourceItem): number {
  const e = i.engagement;
  return e ? e.likes + 2 * (e.reposts + e.quotes) + e.replies : 0;
}

const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

/** How strongly an item belongs in the week's paper, for ordering the shortlist. */
export function weekScore(i: SourceItem, interests: string[]): number {
  let s = 0;
  s += 3 * Math.max(0, (i.coverage ?? 1) - 1); // each further outlet that ran the story
  s += Math.log10(1 + engagementScore(i)); // 10 -> 1, 1,000 -> 3, 100,000 -> 5
  if (matchesAny(`${i.title ?? ""} ${i.text}`, interests)) s += 2;
  const n = words(i.text);
  if (n >= 40) s += 1;
  if (n < 12 && !i.title) s -= 2; // a few words of post: rarely news
  return s;
}

/** The week's pool cut to `max` items, strongest first. A big story is
 *  carried by its best copy: the second outlet's copy gets half the coverage
 *  bonus and later copies none, so one story ten outlets ran can't crowd out
 *  the rest of the week (two copies still reach the writer, for a lead that
 *  credits several outlets). */
export function shortlist(items: SourceItem[], reader: Reader, max: number): SourceItem[] {
  if (items.length <= max) return items;
  const interests = keywordsFrom(reader.interests);
  const scored = items
    .map((i, n) => ({ i, n, s: weekScore(i, interests), words: i.source !== "x" && i.title ? keyWords(i.title) : undefined }))
    .sort((a, b) => b.s - a.s || Date.parse(b.i.publishedAt) - Date.parse(a.i.publishedAt) || a.n - b.n);
  const stories: { words: Set<string>; copies: number }[] = [];
  for (const x of scored) {
    if (!x.words?.size) continue;
    const story = stories.find((st) => sameStory(st.words, x.words!));
    if (!story) {
      stories.push({ words: x.words, copies: 1 });
      continue;
    }
    story.copies++;
    const bonus = 3 * Math.max(0, (x.i.coverage ?? 1) - 1);
    x.s -= story.copies === 2 ? bonus / 2 : bonus;
  }
  return scored
    .sort((a, b) => b.s - a.s || Date.parse(b.i.publishedAt) - Date.parse(a.i.publishedAt) || a.n - b.n)
    .slice(0, max)
    .map((x) => x.i);
}

// One story, printed once (user decision, 2026-10-02: the twenty-fifth paid
// run printed 3-4 stories twice in every paper — usually a story and, from
// another outlet, the same news as a one-line headline). The writer is told
// not to; guards.ts and the fallback edition make sure. Within one paper only:
// different readers' papers may carry the same story (user, 2026-10-02). Two printed pieces
// tell the same story when the telling words of their headlines (or brief
// lines) and of their sources' own titles pass sameStory. Telling words leave out:
//   - words common in this week's items (in more than 1.5% of them, and more
//     than 6): "OpenAI" or "agents" — or an event's "women", "team", "gold" —
//     don't make two pieces one story; "Argon", "earbuds", "Roslansky" do;
//   - news verbs and placement words ("launches", "wins", "front page");
//   - the outlets' names ("Reuters: …", "The Verge notes");
//   - for two pieces from the same X account, that account's own name (two of
//     Garry Tan's posts aren't one story because both say "Garry Tan").
// Tuned on every saved draft (2026-10-02, 75 pairs judged by hand): it caught
// 49 of 56 real repeats and wrongly joined 2 (two different Reddit changes;
// two different bronze medals). Matching on one rare shared word was tried
// and dropped: it joined pieces on "ready", "led", "turned".
const GENERIC = new Set(
  ("wins win won winning buys buy bought acquires acquiring launches launch launched launching releases release released " +
    "ships ship shipped adds add added gets get got takes take took hits hit makes make made brings bring says say first new now " +
    "report reports reportedly announces announced unveils unveiled debuts starts start sees see lands land arrives goes plans wants " +
    "can may might all one two three four five six more most best big top latest last next back still own off where who people " +
    "company companies hacker news front page thread show post posts posted via techmeme").split(" ")
);
const COMMON_SHARE = 0.015;
const COMMON_MIN = 6;
// A weekly pool (2026-10-25, R002's paper: 1,733 items) holds a big story many
// times over: "Tesla" was in 27 items and "SpaceX" in 35, so above the limit
// above, and the Tesla–SpaceX merger printed twice (a page-1 card and a page-3
// quick hit; the same for Claude Duet). Words up to this share of the pool
// still count, but only when three or more telling words are shared: that
// catches "tesla spacex merger" without joining "$10.9b raised by Indian
// startups" to "$133.9M across 15 Indian startups" on "indian startups". For a
// day-sized pool (~150 items) both limits are COMMON_MIN, as before.
const WEAK_SHARE = 0.03;

/** A printed piece, as the same-story test sees it. */
export interface PrintedStory {
  texts: string[]; // its printed headline or brief line, and its web sources' own titles
  accounts: string[]; // the X accounts it cites ("garrytan")
  storyIds: string[]; // its sources' story ids (lib/stories.ts), when they have them
}

export function printedStory(printed: string, sources: (SourceItem | undefined)[]): PrintedStory {
  const items = sources.filter((i): i is SourceItem => Boolean(i));
  return {
    texts: [printed, ...items.filter((i) => i.source !== "x" && i.title?.trim()).map((i) => i.title!)],
    accounts: items.filter((i) => i.source === "x").map((i) => (i.author ?? "").replace(/^@/, "").toLowerCase()).filter(Boolean),
    storyIds: [...new Set(items.map((i) => i.storyId).filter((s): s is string => Boolean(s)))],
  };
}

const normText = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}$]+/gu, " ").trim();
const sameText = (x: string, y: string) => keyWords(x).size >= 2 && normText(x) === normText(y);

/** The stories a multi-source piece (the deep dive) tells: one per source item,
 *  as its title, or an X post's opening words. Another piece telling one of them
 *  retells the deep dive (R002, 2026-10-25: a page-1 card on the Jio IPO, and
 *  the deep dive on India's IPO window built partly from other Jio IPO posts). */
export function itemStories(sources: (SourceItem | undefined)[]): PrintedStory[] {
  return sources
    .filter((i): i is SourceItem => Boolean(i))
    .map((i) => printedStory(i.title?.trim() || i.text.split(/\s+/).slice(0, 30).join(" "), [i]));
}

/** The same-story test for one paper, knowing which words are common in this
 *  week's `pool`. Returns the telling words two pieces share, or undefined. */
export function storyMatcher(pool: SourceItem[], commonShare = COMMON_SHARE, weakShare = WEAK_SHARE): (a: PrintedStory, b: PrintedStory) => string[] | undefined {
  const itemsWith = new Map<string, number>();
  for (const i of pool) for (const w of keyWords(`${i.title ?? ""} ${i.text}`)) itemsWith.set(w, (itemsWith.get(w) ?? 0) + 1);
  const common = Math.max(COMMON_MIN, pool.length * commonShare);
  const weak = Math.max(common, pool.length * weakShare);
  const strong = (w: string) => (itemsWith.get(w) ?? 0) <= common;
  const outlets = new Set(pool.filter((i) => i.source !== "x").flatMap((i) => [...keyWords(i.publication ?? "")]));
  const tellingOf = (text: string, ownNames: string[]) =>
    new Set([...keyWords(text)].filter((w) => !GENERIC.has(w) && !outlets.has(w) && (itemsWith.get(w) ?? 0) <= weak && !ownNames.some((h) => h.includes(w))));
  // The fallback edition asks about every item it considers: each text is read once.
  const cache = new Map<string, Set<string>>();
  const telling = (text: string, ownNames: string[]) => {
    if (ownNames.length) return tellingOf(text, ownNames);
    let words = cache.get(text);
    if (!words) cache.set(text, (words = tellingOf(text, [])));
    return words;
  };
  return (a, b) => {
    // The same story id (lib/stories.ts: decided once per paper, before writing) —
    // exact, so it comes first. Pieces citing the same item share its id too.
    const sameId = a.storyIds?.find((id) => b.storyIds?.includes(id));
    if (sameId) return [`story ${sameId}`];
    const sameAccount = a.accounts.filter((h) => b.accounts.includes(h));
    for (const x of a.texts)
      for (const y of b.texts) {
        // The same words exactly (2026-10-26: two Hacker News links both titled
        // "Claude Duet" printed one under the other) — however few or common.
        if (sameText(x, y)) return [...keyWords(x)];
        const wa = telling(x, sameAccount);
        const wb = telling(y, sameAccount);
        if (!sameStory(wa, wb)) continue;
        const shared = [...wa].filter((w) => wb.has(w));
        if (shared.length >= 3 || shared.every(strong)) return shared;
      }
    return undefined;
  };
}

/** "covered by 4 outlets" / "♥ 1,234 · ↻ 210" — for the models' view of an item. */
export function signalsFor(i: SourceItem): string {
  const parts: string[] = [];
  if ((i.coverage ?? 1) > 1) parts.push(`covered by ${i.coverage} outlets this week`);
  if (i.engagement) parts.push(`${i.engagement.likes.toLocaleString("en-US")} likes, ${(i.engagement.reposts + i.engagement.quotes).toLocaleString("en-US")} reposts`);
  return parts.join(" · ");
}
