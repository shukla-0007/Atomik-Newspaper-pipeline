import type { BriefItem, Paper, StoryBlock } from "../render/v2/types.js";
import { sentenceSplit } from "../render/v2/cards.js";
import type { SourceItem } from "../types/index.js";
import { itemStories, printedStory, storyMatcher } from "./weekRank.js";

// Arranging the paper for print (user decisions, 2026-10-01: "at least 5-8
// pictures on each page … the stories we do take should strictly have
// pictures"; a story without a good picture becomes a one-line headline; on a
// night with few pictured X posts, page 2 is topped up with pictured web
// stories). Runs after the pictures are placed (the picture desk, or each
// story's own picture in the fallback edition) and before the fit step:
//
//   1. Every story card must carry a picture. A feed story, the anchor, or a
//      page 2/3/4 story without one becomes a one-line headline at the top of
//      that page's list (In brief, quick hits, more this week) — nothing is
//      lost, and an X post keeps its @handle.
//   2. The front page's cards: the anchor, then page 3's highest-ranked
//      pictured stories (the writer ranks page 3 most important first and is
//      told its top stories print on the front).
//   3. The front's "Today in your feed" is topped up from page 2's
//      lower-ranked pictured stories (page 2 keeps at least two); then page 2
//      is topped up to its card count from page 3's lower-ranked pictured
//      stories (page 3 keeps at least three), then page 4's.
//   4. Extra pictured stories beyond a page's cards fill page 4, then become
//      headlines. Leads and the deep dive stay where they are, with or without
//      a picture (the layout has a text-only lead).
//   5. Pages 2 and 3 split their cards (user, 2026-10-25: their rails were only
//      one-liners; page 1's rail of picture cards read well): the top three
//      stories make the main column's first row, the next three are picture
//      cards at the top of the rail, and any after that a second row, which
//      the fit step drops first when the page is full.
//
// Only moves and removes — every story keeps its written, fact-checked text.

export const CARDS = { front: 6, feed: 3, page2: 9, page3: 9, page4: 5 };
// Page 2 is topped up with web stories only to its first row and rail (an X page stays mostly X).
const PAGE2_TOPUP = 6;
const PAGE2_KEEPS = 2;
const PAGE3_KEEPS = 3;

const pictured = (s: StoryBlock) => Boolean(s.image?.src);

/** A story as a one-liner, credited like a brief: the @handle for an X post,
 *  otherwise the outlet. Its text is the story's first sentence when that's a
 *  whole sentence of 4-25 words — a headline isn't a fact (user, 2026-10-26:
 *  demoted headlines like "Ambition can't be taught, only lived" filled page 4)
 *  — otherwise the headline. */
export function asBrief(s: StoryBlock): BriefItem {
  const parts = (s.source?.label ?? "").split(" · ").map((x) => x.trim()).filter(Boolean);
  const source = parts[0] === "X" ? parts[1] : parts[0];
  const first = s.paragraphs[0] ? sentenceSplit(s.paragraphs[0])[0]?.trim() : undefined;
  const n = first ? first.split(/\s+/).length : 0;
  const whole = Boolean(first) && /[.!?]["”’)]?$/.test(first!) && n >= 4 && n <= ONE_LINER_MAX_WORDS;
  return { lead: "", text: whole ? first! : s.headline, source, sourceIds: s.sourceIds };
}
const ONE_LINER_MAX_WORDS = 25;

/** A page's ranked pictured stories as [main column, rail] (step 5): first row, rail cards, then a second row. */
export function railSplit(list: StoryBlock[]): [StoryBlock[], StoryBlock[]] {
  return [[...list.slice(0, 3), ...list.slice(6, 9)], list.slice(3, 6)];
}

export function arrangeForPrint(p: Paper): string[] {
  const notes: string[] = [];
  // A one-liner that would still end "…" is left out (user, 2026-10-25: half-written posts).
  const demote = (list: StoryBlock[], into: BriefItem[], where: string): BriefItem[] => {
    const briefs = list.map(asBrief);
    const whole = briefs.filter((b) => !b.text.endsWith("…"));
    if (list.length) notes.push(`${list.length} ${where} without a picture → headlines${whole.length < briefs.length ? ` (${briefs.length - whole.length} cut short, left out)` : ""}`);
    return [...whole, ...into];
  };
  const split = (list: StoryBlock[]) => [list.filter(pictured), list.filter((s) => !pictured(s))] as const;

  // 1. Pictures or headlines.
  const [feed, feedNo] = split(p.front.feed);
  p.front.feed = feed.slice(0, CARDS.feed);
  const anchor = p.front.anchor && pictured(p.front.anchor) ? p.front.anchor : undefined;
  p.front.inBrief = demote([...feedNo, ...feed.slice(CARDS.feed), ...(p.front.anchor && !anchor ? [p.front.anchor] : [])], p.front.inBrief, "front feed/anchor stories");
  delete p.front.anchor;
  const [p2, p2No] = split(p.page2.stories);
  const [p3, p3No] = split(p.page3.stories);
  const [p4, p4No] = split(p.page4.stories ?? []);

  // 2. The front page's cards.
  const frontFrom3 = p3.splice(0, Math.max(0, CARDS.front - (anchor ? 1 : 0)));
  p.front.stories = [...(anchor ? [anchor] : []), ...frontFrom3];
  if (frontFrom3.length) notes.push(`${frontFrom3.length} pictured page 3 stor${frontFrom3.length === 1 ? "y" : "ies"} → front page cards`);

  // 3. The feed, then page 2, topped up from the bottom of the next page's list.
  const feedNeed = Math.max(0, CARDS.feed - p.front.feed.length);
  const toFeed = Math.min(feedNeed, Math.max(0, p2.length - PAGE2_KEEPS));
  if (toFeed) {
    p.front.feed.push(...p2.splice(p2.length - toFeed, toFeed));
    notes.push(`front feed topped up with ${toFeed} pictured page 2 stor${toFeed === 1 ? "y" : "ies"}`);
  }
  // Still short (no pictured X posts tonight): page 3's lower-ranked pictured stories.
  const feedFrom3 = Math.min(Math.max(0, CARDS.feed - p.front.feed.length), Math.max(0, p3.length - PAGE3_KEEPS));
  if (feedFrom3) {
    p.front.feed.push(...p3.splice(p3.length - feedFrom3, feedFrom3));
    notes.push(`front feed topped up with ${feedFrom3} pictured page 3 stor${feedFrom3 === 1 ? "y" : "ies"}`);
  }
  const p2Need = Math.max(0, PAGE2_TOPUP - p2.length);
  const fromP3 = Math.min(p2Need, Math.max(0, p3.length - PAGE3_KEEPS));
  const toP2 = fromP3 ? p3.splice(p3.length - fromP3, fromP3) : [];
  const fromP4 = Math.min(p2Need - toP2.length, Math.max(0, p4.length - CARDS.page4));
  toP2.push(...(fromP4 ? p4.splice(p4.length - fromP4, fromP4) : []));
  if (toP2.length) {
    notes.push(`page 2 topped up with ${toP2.length} pictured web stor${toP2.length === 1 ? "y" : "ies"}`);
    if (p.page2.label === "From your X feed") {
      const [head, ...rest] = (p.page2.intro ?? "Posts from the accounts you follow").split(" · ");
      p.page2.intro = [`${head}, with pictured stories from the sites you read`, ...rest].join(" · ");
    }
  }

  // 4. Extras: page 3 → page 4 → headlines.
  const p3Extra = p3.splice(CARDS.page3);
  const toP4 = p3Extra.splice(0, Math.max(0, CARDS.page4 - p4.length));
  p4.push(...toP4);
  if (toP4.length) notes.push(`${toP4.length} pictured page 3 stor${toP4.length === 1 ? "y" : "ies"} → page 4`);

  [p.page2.stories, p.page2.rail] = railSplit([...p2.slice(0, CARDS.page2), ...toP2].slice(0, CARDS.page2));
  p.page2.quickHits = demote([...p2No, ...p2.slice(CARDS.page2)], p.page2.quickHits, "page 2 stories");
  [p.page3.stories, p.page3.rail] = railSplit(p3);
  p.page3.quickHits = demote([...p3No, ...p3Extra], p.page3.quickHits, "page 3 stories");
  p.page4.stories = p4.slice(0, CARDS.page4);
  p.page4.moreThisWeek = demote([...p4No, ...p4.slice(CARDS.page4)], p.page4.moreThisWeek, "page 4 stories");
  return notes;
}

/** One-liners (In brief, quick hits, more this week) that cite one of the deep
 *  dive's items or retell one of its stories are dropped (2026-10-26: R002's
 *  re-run printed Anthropic's 5% fund pledge as a front-page one-liner and in
 *  the deep dive). Only one-liners go — never a lead or a card, so nothing has
 *  to be promoted — and after arrangeForPrint, so demoted stories are covered.
 *  Returns what was dropped, for the log. */
export function dropBriefsRetellingDeepDive(p: Paper, pool: SourceItem[]): string[] {
  const byId = new Map(pool.map((i) => [i.id, i]));
  const deepIds = new Set(p.page4.deepDive.sourceIds ?? []);
  const deep = itemStories([...deepIds].map((id) => byId.get(id)));
  if (!deep.length) return [];
  const sameStoryAs = storyMatcher(pool);
  const dropped: string[] = [];
  const keep = (list: BriefItem[], where: string) =>
    list.filter((b) => {
      const ids = b.sourceIds ?? [];
      const story = printedStory(`${b.lead} ${b.text}`.trim(), ids.map((id) => byId.get(id)));
      const repeats = ids.some((id) => deepIds.has(id)) || deep.some((d) => sameStoryAs(d, story));
      if (repeats) dropped.push(`${where}: ${b.text.slice(0, 60)}`);
      return !repeats;
    });
  p.front.inBrief = keep(p.front.inBrief, "front.inBrief");
  p.page2.quickHits = keep(p.page2.quickHits, "page2.quickHits");
  p.page3.quickHits = keep(p.page3.quickHits, "page3.quickHits");
  p.page4.moreThisWeek = keep(p.page4.moreThisWeek, "page4.moreThisWeek");
  return dropped;
}
