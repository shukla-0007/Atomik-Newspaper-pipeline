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

/** "covered by 4 outlets" / "♥ 1,234 · ↻ 210" — for the models' view of an item. */
export function signalsFor(i: SourceItem): string {
  const parts: string[] = [];
  if ((i.coverage ?? 1) > 1) parts.push(`covered by ${i.coverage} outlets this week`);
  if (i.engagement) parts.push(`${i.engagement.likes.toLocaleString("en-US")} likes, ${(i.engagement.reposts + i.engagement.quotes).toLocaleString("en-US")} reposts`);
  return parts.join(" · ");
}
