import type { BriefItem, Paper } from "../render/v2/types.js";
import type { SourceItem } from "../types/index.js";
import { printedUnits } from "../checks/paper.js";
import { printedStory, storyMatcher } from "./weekRank.js";
import { isSponsored } from "./text.js";

// Unused headlines fill short lists: page 4's rail printed 65mm short on the
// nineteenth run (user decision, 2026-10-01) and page 3 ~190mm short on the
// twenty-fifth, where the one-story-once guard can also shorten its quick
// hits (user decision, 2026-10-03: fill it). Page 3's quick hits, then page
// 4's "More this week", are topped up with unused web items' own headlines,
// verbatim — nothing is written, so nothing needs checking — skipping any that
// repeat a story already printed (lib/weekRank.ts: storyMatcher, plus a
// stricter shared-words test) or a VC Wire company. Page 3 is "Around the
// web", so never an X post; never an advert, a job thread or a deals post
// either (the first test, 2026-10-03, added "Ask HN: Who is hiring?"). The fit
// step trims each list from the end when it overflows.
// Since 2026-10-25 (user: page 3's one-liners were bare headlines with nothing
// for this reader — celebrity news, French riots): the items chosen for this
// reader come first, then the other candidates ranked by relevance to the
// reader (not in feed order), and the lists stop at 10 and 8, since pages 2-3
// now have picture cards in their rails. (Selected items alone, tried first,
// left R002's second paid run with an almost empty page 3.)
const PAGE3_QUICK_HITS_MAX = 10;
const NOT_NEWS = /^(ask|tell) hn\b|who is hiring|who wants to be hired|^roundtables?:|promo codes?|coupons?|\b\d+% off\b|\bdeals? (of|on|for)\b|buying guide|best .{0,40} deals/i;
const MORE_THIS_WEEK_MAX = 8;
// Not a statement of news, so never a one-liner (R001/R100, 2026-10-26: "Can you
// see everything?", "I can't get enough of the iPhone Duo's matte inner
// display", "8 Things to Know About the iPhone Duo", "Engadget review recap").
export const NOT_A_STATEMENT = /\?\s*$|^(no|yes|so|ok|okay|well),\s|\b(i|i'm|i’m|i've|i’ve|i'd|i’d|my|we|we're|we’re|we've|we’ve|our)\b|^\d+\s+(things|ways|reasons|best|tips|lessons|questions|takeaways|biggest|great|favou?rite|surprising)\b|^(the\s+)?\d+\s+best\b|\breview( recap)?(:|$)|^review\b|\b(recap|hands-on|first look|live blog|how to|what to know|need to know|explained|quiz)\b/i;
const TOPUP_MIN_WORDS = 5;
// At most this many top-up lines share a topic (two telling words): R100's page 4 printed five iPhone Duo headlines.
const TOPUP_PER_TOPIC = 2;
const STOP = new Set(["that", "this", "with", "from", "have", "will", "their", "about", "after", "into", "your", "what", "when", "they", "says", "said", "more", "than", "over", "just", "been", "were", "which"]);
const keyWords = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\p{N}$]+/gu) ?? []).filter((w) => w.length >= 4 && !STOP.has(w)));
export type TopUpList = "front.inBrief" | "page2.quickHits" | "page3.quickHits" | "page4.moreThisWeek";
export function topUpHeadlines(p: Paper, pool: SourceItem[], byId: Map<string, SourceItem>): { page3: number; page4: number } {
  const added = topUpLists(p, pool, byId, [
    { list: "page3.quickHits", max: PAGE3_QUICK_HITS_MAX },
    { list: "page4.moreThisWeek", max: MORE_THIS_WEEK_MAX },
  ]);
  return { page3: added["page3.quickHits"] ?? 0, page4: added["page4.moreThisWeek"] ?? 0 };
}

/** The lists `targets` names, each filled up to its `max` with unused items'
 *  own headlines (see above). Also used by the release gate (lib/gate.ts) to
 *  fill a hole in the page with a larger `max`. Returns how many each got. */
export function topUpLists(p: Paper, pool: SourceItem[], byId: Map<string, SourceItem>, targets: { list: TopUpList; max: number }[]): Partial<Record<TopUpList, number>> {
  const units = printedUnits(p);
  const used = new Set(units.flatMap((u) => u.sourceIds));
  const printed = [...units.map((u) => u.headline ?? ""), ...[...used].map((id) => byId.get(id)?.title ?? "")].filter(Boolean).map(keyWords);
  const sameStoryAs = storyMatcher([...byId.values()]);
  const told = units.filter((u) => !u.verbatim).map((u) => printedStory(u.headline ?? u.text, u.sourceIds.map((id) => byId.get(id))));
  const companies = p.front.wire.map((w) => w.company.toLowerCase()).filter((c) => c.length >= 3);
  const latin = /^[\p{Script=Latin}\p{N}\p{P}\p{S}\s]+$/u;
  const lines: Set<string>[] = []; // the top-up's own lines so far, for the per-topic limit
  const fill = (list: BriefItem[], max: number) => {
    let added = 0;
    for (const i of pool) {
      if (list.length >= max) break;
      const title = i.title?.trim() ?? "";
      if (used.has(i.id) || i.source === "x" || title.length < 20 || title.length > 140 || !latin.test(title) || NOT_NEWS.test(title) || isSponsored(i)) continue;
      if (NOT_A_STATEMENT.test(title) || title.split(/\s+/).length < TOPUP_MIN_WORDS) continue;
      const words = keyWords(title);
      const repeats = printed.some((w) => [...words].filter((x) => w.has(x)).length >= Math.max(2, Math.ceil(Math.min(words.size, w.size) * 0.4)));
      const story = printedStory(title, [i]);
      if (repeats || told.some((t) => sameStoryAs(t, story)) || companies.some((c) => title.toLowerCase().includes(c))) continue;
      if (lines.filter((w) => [...words].filter((x) => w.has(x)).length >= 2).length >= TOPUP_PER_TOPIC) continue;
      list.push({ lead: "", text: title, source: i.publication ?? i.author, sourceIds: [i.id] });
      used.add(i.id);
      printed.push(words);
      lines.push(words);
      told.push(story);
      added++;
    }
    return added;
  };
  const listOf = (k: TopUpList): BriefItem[] =>
    k === "front.inBrief" ? p.front.inBrief : k === "page2.quickHits" ? p.page2.quickHits : k === "page3.quickHits" ? p.page3.quickHits : p.page4.moreThisWeek;
  const out: Partial<Record<TopUpList, number>> = {};
  for (const t of targets) out[t.list] = (out[t.list] ?? 0) + fill(listOf(t.list), t.max);
  return out;
}
