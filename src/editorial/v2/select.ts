import type { Reader, SourceItem } from "../../types/index.js";
import type { ApiCallUsage } from "../../lib/usage.js";
import { isSponsored, keywordsFrom, matchesAny, truncateWords } from "../../lib/text.js";
import { client, EditorialStageError, MODEL_HAIKU, toolInput, usageFrom, wordCount } from "./shared.js";
import { engagementScore, shortlist, signalsFor } from "../../lib/weekRank.js";

// Stage 1 — select. Cheap (Haiku) narrowing of the night's pool to the items
// most relevant to this reader, ranked. Skip topics and contentless items are
// removed in code first. When the pool is already small enough for the
// writer, the call is skipped entirely (no cost, one less failure point).
//
// The writer must get enough items to fill the paper without reusing any: a
// full paper prints ~65 distinct sources (front ~9, pages 2-3 ~21 each, back
// ~15). On the second paid run (2026-09-26) Haiku returned ~40 of the "up
// to 70" asked for; the writer had to reuse sources, the guards dropped the
// repeats, and the rails printed empty. So the cap is 90, Haiku is asked for
// exactly that many, and the list is topped up in code (in pool order) if it
// returns fewer.

export const MAX_ITEMS_FOR_WRITER = 90;

// At least this many of them are web articles (2026-10-26): R002's second paid
// run had Haiku fill nearly all 50 open places with more X posts (the reader's
// interests are Indian startups, which the global feeds rarely cover), so the
// writer had a handful of articles and page 3 printed a lead and nothing else
// (6 web articles in the paper, against 31 the run before). Pages 1, 3 and 4
// need ~35-40.
export const WEB_MIN = 40;

// The reader's own X posts are always kept (user decision, 2026-10-01): on
// the eighteenth run Haiku kept fewer than 4 of 27 substantial posts, so page
// 2 became web stories on a healthy X night. Every X post of this many words
// goes to the writer — up to X_KEEP_MAX, so web items still get most places —
// and Haiku ranks only the rest. (A post this long can be a story; it's also
// the page-2 threshold in index.ts.)
export const X_POST_MIN_WORDS = 12;
const X_KEEP_MAX = 40;
// A week's pool is ~1,000+ items (weekly paper, 2026-10-02); Haiku ranks the
// strongest this many (lib/weekRank.ts: coverage, engagement, interests).
export const TO_RANK_MAX = 300;

/** Splits the pool: X posts kept without asking, and what Haiku ranks for the remaining places. */
export function splitForSelect(candidates: SourceItem[]): { kept: SourceItem[]; toRank: SourceItem[]; places: number } {
  // A week of X can be hundreds of posts: the most liked and reposted are kept.
  const kept = candidates
    .filter((i) => i.source === "x" && wordCount(i.text) >= X_POST_MIN_WORDS)
    .map((i, n) => ({ i, n }))
    .sort((a, b) => engagementScore(b.i) - engagementScore(a.i) || a.n - b.n)
    .slice(0, X_KEEP_MAX)
    .map((x) => x.i);
  const keptIds = new Set(kept.map((i) => i.id));
  return { kept, toRank: candidates.filter((i) => !keptIds.has(i.id)), places: MAX_ITEMS_FOR_WRITER - kept.length };
}

/** The writer's list: the kept X posts, then Haiku's ranking (unknown and repeated
 *  ids dropped), topped up from the pool in order if Haiku returned too few. */
export function mergeSelection(kept: SourceItem[], toRank: SourceItem[], places: number, rankedIds: string[]): { selected: SourceItem[]; ranked: number; toppedUp: number; webAdded: number } {
  const byId = new Map(toRank.map((i) => [i.id, i]));
  const seen = new Set<string>();
  const ranked = rankedIds
    .filter((id) => !seen.has(id) && seen.add(id))
    .map((id) => byId.get(id))
    .filter((i): i is SourceItem => Boolean(i))
    .slice(0, places);
  const topUp = toRank.filter((i) => !seen.has(i.id)).slice(0, places - ranked.length);
  // Enough web articles for pages 1, 3 and 4: Haiku's lowest-ranked extra X
  // posts give way to the best-ranked unpicked articles (never a kept post).
  let picked = [...ranked, ...topUp];
  const webShort = WEB_MIN - [...kept, ...picked].filter((i) => i.source !== "x").length;
  let webAdded = 0;
  if (webShort > 0) {
    const chosen = new Set(picked.map((i) => i.id));
    const moreWeb = toRank.filter((i) => i.source !== "x" && !chosen.has(i.id));
    const extraX = picked.filter((i) => i.source === "x");
    webAdded = Math.min(webShort, moreWeb.length, extraX.length);
    const out = new Set(extraX.slice(extraX.length - webAdded).map((i) => i.id));
    picked = [...picked.filter((i) => !out.has(i.id)), ...moreWeb.slice(0, webAdded)];
  }
  return { selected: [...kept, ...picked], ranked: ranked.length, toppedUp: topUp.length, webAdded };
}

const SELECT_SYSTEM = `You are the selection editor for a personalized WEEKLY print newspaper for people in tech: one edition covers the last seven days. From a pool of candidate items (posts from X accounts the reader follows, and articles from sites they read), pick the week's most important and substantial items for THIS reader, ranked most important first. The week's top stories come first: a story several outlets covered ("covered by N outlets this week") or an X post that was widely liked and reposted usually matters more than a minor item. Keep a healthy mix: include the reader's X posts that carry real news or insight, and web articles. Never pick items about the reader's skip topics. Personal posts aren't news — someone's sleep, exams, degree, birthday, party, holiday or family, a question to followers, a joke — so rank them last. Call the select_items tool with your answer.`;

export function candidatesFor(reader: Reader, items: SourceItem[]): SourceItem[] {
  const skip = keywordsFrom(reader.topicsToSkip);
  return items.filter((i) => !isSponsored(i) && !matchesAny(`${i.title ?? ""} ${i.text}`, skip) && (wordCount(i.text) >= 5 || Boolean(i.title?.trim())));
}

export async function selectItems(reader: Reader, candidates: SourceItem[]): Promise<{ selected: SourceItem[]; usage?: ApiCallUsage }> {
  if (candidates.length <= MAX_ITEMS_FOR_WRITER) return { selected: candidates };
  const split = splitForSelect(candidates);
  const { kept, places } = split;
  const toRank = shortlist(split.toRank, reader, TO_RANK_MAX);

  const userText = [
    `Reader: ${reader.name}`,
    `Interests: ${reader.interests.join(", ")}`,
    `Topics to skip: ${reader.topicsToSkip.join(", ")}`,
    ``,
    `Rank the ${places} most relevant items — return exactly ${places} IDs, most relevant first. The paper needs this many to fill four pages without repeating a story${kept.length ? ` (the reader's ${kept.length} longer X posts are already in; these are the rest)` : ""}:`,
    ``,
    ...toRank.map((i) => {
      const signals = signalsFor(i);
      return `[${i.id}] (${i.source}${i.source === "x" ? ` ${i.author}` : i.publication ? ` · ${i.publication}` : ""}${signals ? ` · ${signals}` : ""}) ${i.title ?? ""}\n${truncateWords(i.text, 60)}`;
    }),
  ].join("\n");

  const response = await client().messages.create({
    model: MODEL_HAIKU,
    max_tokens: 4096, // ~90 IDs
    system: [{ type: "text", text: SELECT_SYSTEM, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: userText }],
    tools: [
      {
        name: "select_items",
        description: "Return the selected item IDs, most relevant first",
        strict: true,
        input_schema: {
          type: "object",
          properties: { selectedItemIds: { type: "array", items: { type: "string" } } },
          required: ["selectedItemIds"],
          additionalProperties: false,
        },
      },
    ],
    tool_choice: { type: "tool", name: "select_items" },
  });
  const usage = usageFrom("select", MODEL_HAIKU, response);
  const input = toolInput<{ selectedItemIds: string[] }>(response, "select", [usage]);

  // Topped up from the rest of the pool, so a short answer can't starve the writer.
  const { selected, ranked, toppedUp, webAdded } = mergeSelection(kept, toRank, places, input.selectedItemIds);
  if (ranked === 0) throw new EditorialStageError("select: no valid item IDs returned", [usage]);
  if (webAdded) console.log(`select: ${webAdded} more web article(s) in place of Haiku's lowest-ranked extra X posts, so the writer has at least ${WEB_MIN}`);
  if (kept.length) console.log(`select: kept all ${kept.length} longer X posts; Haiku ranked the rest`);
  if (toppedUp) console.warn(`select: Haiku returned ${ranked} of ${places} items — topped up with ${toppedUp} from the pool`);
  return { selected, usage };
}
