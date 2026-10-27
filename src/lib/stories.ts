import type { SourceItem } from "../types/index.js";
import type { ApiCallUsage } from "./usage.js";
import { keyWords } from "./weekRank.js";
import { truncateWords } from "./text.js";

// Story ids (2026-10-26, Status item 68). Which items report the same story is
// decided ONCE per paper, before anything is written, and every later stage
// (guards, refill, the headline top-up, arranging, the release gate, the
// checks) compares story ids through lib/weekRank.ts storyMatcher instead of
// each guessing again from shared words. An item's `storyId` is its group's
// id; an item in no group has its own.
//
//   1. Code, for every item (free): the same article address (an X post that
//      links to an article joins that article), or the same title word for word.
//   2. AI papers: a model (Sonnet 5.5, editorial/v2/stories.ts) groups the items the paper can print (the writer's
//      list and the next candidates for one-line headlines) by the news they
//      report — what shared words can't see (R001, 2026-10-26: "Kimi K3.1 Pro:
//      strong scores, cheaper tokens" from an X post and Techmeme's "Moonshot
//      unveils Kimi K3.1 Pro…" share only "kimi" and "pro").
//
// Groups only ever say "these are one story". The word matcher still runs as a
// second test, so a missed group can still be caught there.

/** An article's address, normalised so two copies of one link compare equal.
 *  X addresses are left out: a post's own address isn't an article. */
export function canonicalUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
  const host = u.hostname.toLowerCase().replace(/^(www|m|amp|mobile)\./, "");
  if (/(^|\.)(x\.com|twitter\.com|t\.co)$/.test(host)) return undefined;
  const query = [...u.searchParams]
    .filter(([k]) => !/^(utm_.*|ref|ref_src|ref_url|source|src|fbclid|gclid|mc_cid|mc_eid|smid|cmpid|guccounter|share|s|t|taid|via)$/i.test(k))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const pathPart = u.pathname.replace(/\/amp\/?$/i, "").replace(/\/+$/, "");
  return `${host}${pathPart}${query ? `?${query}` : ""}`;
}

/** The articles an item is: its own address (web), or what an X post links to. */
export function articleUrls(item: SourceItem): string[] {
  const out = new Set<string>();
  if (item.source !== "x") {
    const own = canonicalUrl(item.url);
    if (own) out.add(own);
  } else {
    for (const m of item.text.matchAll(/https?:\/\/[^\s)\]]+/g)) {
      const c = canonicalUrl(m[0].replace(/[.,;:!?]+$/, ""));
      if (c) out.add(c);
    }
  }
  return [...out];
}

/** A title as compared word for word (only titles with at least two key words count). */
export function titleKey(title: string | undefined): string | undefined {
  const t = title?.trim();
  if (!t || keyWords(t).size < 2) return undefined;
  return t.toLowerCase().replace(/[^\p{L}\p{N}$]+/gu, " ").trim();
}

/** The titles an item carries: its own, and for an X post the pages it links to. */
function titlesOf(item: SourceItem): string[] {
  const out: string[] = [];
  const own = titleKey(item.title);
  if (own) out.push(own);
  if (item.source === "x") {
    for (const m of item.text.matchAll(/\[Linked page: ([^\]]+?)(?: — [^\]]*)?(?: \(https?:[^)]*\))?\]/g)) {
      const k = titleKey(m[1]);
      if (k) out.push(k);
    }
  }
  return out;
}

class Groups {
  private parent = new Map<string, string>();
  find(x: string): string {
    let p = this.parent.get(x) ?? x;
    if (p !== x) {
      p = this.find(p);
      this.parent.set(x, p);
    }
    return p;
  }
  join(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

/** Code grouping (free): items -> story id. Every item gets one. */
export function groupByCode(items: SourceItem[]): Map<string, string> {
  const g = new Groups();
  const byUrl = new Map<string, string>();
  const byTitle = new Map<string, string>();
  for (const i of items) {
    for (const url of articleUrls(i)) {
      const first = byUrl.get(url);
      if (first) g.join(first, i.id);
      else byUrl.set(url, i.id);
    }
    for (const t of titlesOf(i)) {
      const first = byTitle.get(t);
      if (first) g.join(first, i.id);
      else byTitle.set(t, i.id);
    }
  }
  return new Map(items.map((i) => [i.id, `s:${g.find(i.id)}`]));
}

/** The reader's own copies of the items, each with its story id. (Web items
 *  are shared by every reader in a run, so they're never marked in place.) */
export function withStoryIds(items: SourceItem[], storyOf: Map<string, string> = groupByCode(items)): SourceItem[] {
  return items.map((i) => ({ ...i, storyId: storyOf.get(i.id) ?? `s:${i.id}` }));
}

/** Joins whole groups: every item whose story is one of a group's members'
 *  stories gets that group's story id. Items are the reader's copies (mutated).
 *  Returns how many story ids were merged away. */
export function joinStories(items: SourceItem[], groups: string[][]): number {
  const byId = new Map(items.map((i) => [i.id, i]));
  const g = new Groups();
  let merged = 0;
  for (const ids of groups) {
    const stories = [...new Set(ids.map((id) => byId.get(id)?.storyId).filter((s): s is string => Boolean(s)))];
    for (const s of stories.slice(1)) {
      if (g.find(stories[0]) !== g.find(s)) merged++;
      g.join(stories[0], s);
    }
  }
  if (merged) for (const i of items) if (i.storyId) i.storyId = g.find(i.storyId);
  return merged;
}

/** Multi-item groups, for the log and the writer's item list: story id -> item ids. */
export function storyGroups(items: SourceItem[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const i of items) if (i.storyId) out.set(i.storyId, [...(out.get(i.storyId) ?? []), i.id]);
  for (const [k, v] of out) if (v.length < 2) out.delete(k);
  return out;
}

// ---- AI grouping (paid: one Haiku call per AI paper, about a cent) ----

// Tightened 2026-10-27 after the first paid check (Status item 69), which made
// three wrong joins on a shared word or company and missed one account's third
// post on the same company. Each group must now state the fact its items share.
export const STORY_GROUP_SYSTEM = `You find repeated coverage for a printed newspaper, so that no story is printed twice. Below are news items: articles from websites and posts from X accounts.

Group items only when they report the SAME NEW FACT: the same event, announcement, launch, release, deal, funding round, lawsuit, ruling, result, statement or incident. A reader who has read one item of a group would learn nothing new from the main news of another.

- Sharing a company, person, product, place, word or topic is NOT enough. Different stories, for example: two different medical firsts; a change to one product's feature and a review of another product from the same company; a preview of an upcoming event and reviews of a device launched earlier; a company's revenue milestone and its new product; a funding round and a later lawsuit.
- Reviews, first impressions and opinion pieces about the same newly released product are ONE story. News about that product's effect on something else (a rival's sales, a supplier) is a different story.
- Several posts by the same X account about the same company or person in the same week are ONE story, even when they make different points.
- A follow-up on the same event (a reaction, a denial, a correction, a fix) is the same story.
- When unsure, keep items apart.

For each group, state in one short sentence the fact every item in it reports (who did what) — or, for one account's posts, the account and the company or person they're all about. If you can't state one, don't make the group. Return only groups of two or more items; leave every other item out. Call story_groups once.`;

/** How an item is shown for grouping: its id, where it's from, its title and opening words. */
export function itemForGrouping(i: SourceItem): string {
  const where = i.source === "x" ? `X ${i.author}` : i.publication ?? "web";
  const body = truncateWords(i.text.split("\n").filter((l) => !l.startsWith("[Linked page:")).join(" "), 40);
  const linked = i.source === "x" ? i.text.match(/\[Linked page: ([^\]]{0,140})/)?.[1] : undefined;
  return `[${i.id}] (${where}) ${i.title ? `${i.title} — ` : ""}${body}${linked ? ` [links to: ${linked}]` : ""}`;
}

export interface StoryGroupAnswer {
  groups: { fact: string; ids: string[] }[];
}

export interface StoryGroup {
  fact: string; // what every item in it reports, as the model stated it
  ids: string[];
}

/** Haiku's answer as clean groups: known ids only, each id in one group, at
 *  least two per group, and a stated shared fact (a group without one isn't kept). */
export function cleanGroups(answer: StoryGroupAnswer, ids: Set<string>): StoryGroup[] {
  const seen = new Set<string>();
  const out: StoryGroup[] = [];
  for (const grp of answer.groups ?? []) {
    const fact = String(grp.fact ?? "").trim();
    if (fact.split(/\s+/).filter(Boolean).length < 3) continue;
    const members = [...new Set((grp.ids ?? []).filter((id) => ids.has(id) && !seen.has(id)))];
    if (members.length < 2) continue;
    members.forEach((id) => seen.add(id));
    out.push({ fact, ids: members });
  }
  return out;
}

/** The model call, as a function so tests can stand in for it. */
export type GroupingCall = (system: string, userText: string) => Promise<{ answer: StoryGroupAnswer; usage: ApiCallUsage }>;

/** Groups `items` by the news they report (paid unless `call` is a stand-in). */
export async function groupStoriesWithAI(items: SourceItem[], call: GroupingCall): Promise<{ groups: StoryGroup[]; usage: ApiCallUsage }> {
  const userText = [`${items.length} items:`, "", ...items.map(itemForGrouping)].join("\n");
  const { answer, usage } = await call(STORY_GROUP_SYSTEM, userText);
  return { groups: cleanGroups(answer, new Set(items.map((i) => i.id))), usage };
}
