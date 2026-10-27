import Anthropic from "@anthropic-ai/sdk";
import type { Reader, SourceItem } from "../../types/index.js";
import type { ApiCallUsage } from "../../lib/usage.js";
import { client, EditorialStageError, itemForModel, MODEL_WRITE, storyMates, toolInput, usageFrom } from "./shared.js";

// Stage 2 — write. One Opus call fills the whole four-page paper through a
// tool schema. Lengths come from the layout's MEASURED capacities
// (npm run design:capacity, 2026-09-26), not the brief's guesses; lists ask
// for more than fits, ranked, and the fit step keeps what fits. Counts live
// in the prompt and in guards.ts.
//
// NOT strict: the API rejects this schema under strict mode ("The compiled
// grammar is too large", first paid run 2026-09-26). The shape is instead
// checked in code by normalizeDraft() — malformed parts are dropped and
// reported. A paper missing a lead gets one more call (writeWithRetry), then
// fails the stage (fallback edition).
//
// Streamed (finalMessage) because the output is long — the claude-api skill
// recommends streaming for long outputs to avoid request timeouts.
// eager_input_streaming is deliberately off: we only read the final message.

export interface DraftStory {
  kicker: string;
  headline: string;
  dek?: string;
  paragraphs: string[];
  sourceIds: string[];
}
export interface DraftBrief {
  lead: string;
  text: string;
  sourceId: string;
}
export interface DraftWire {
  company: string;
  amount: string;
  meta: string;
  note: string;
  sourceId: string;
}
export interface DraftStat {
  label: string;
  value: string;
  note: string;
  sourceId: string;
}
export interface DraftQuote {
  quote: string;
  sourceId: string;
}
export interface DraftSection {
  lead: DraftStory;
  stories: DraftStory[];
  quote?: DraftQuote;
  quickHits: DraftBrief[];
}
export interface Draft {
  front: {
    lead: DraftStory;
    feed: DraftStory[];
    wire: DraftWire[];
    stats: DraftStat[];
    anchor?: DraftStory; // required from the model; may be dropped by guards.ts
    shortVersion: { title: string; items: string[] };
    inBrief: DraftBrief[];
    adQuote?: DraftQuote;
  };
  page2: DraftSection;
  page3: DraftSection;
  page4: {
    deepDive: DraftStory;
    stories: DraftStory[];
    funFact?: { text: string; sourceId: string };
    moreThisWeek: DraftBrief[];
  };
}

const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const story = (d: string) => ({
  type: "object",
  description: d,
  properties: {
    kicker: str("Short section label, 1-3 words, e.g. 'Fundraising'"),
    headline: str(),
    dek: str("Optional one-line standfirst"),
    paragraphs: { type: "array", items: { type: "string" } },
    sourceIds: { type: "array", items: { type: "string" } },
  },
  required: ["kicker", "headline", "paragraphs", "sourceIds"],
  additionalProperties: false,
});
const brief = {
  type: "object",
  properties: { lead: str("Bold run-in: the subject (company, person, product), 1-3 words — never the site or account name; or empty string"), text: str(), sourceId: str() },
  required: ["lead", "text", "sourceId"],
  additionalProperties: false,
};
const quote = {
  type: "object",
  properties: { quote: str("Exact words copied from the cited item's text"), sourceId: str() },
  required: ["quote", "sourceId"],
  additionalProperties: false,
};
const section = (d: string) => ({
  type: "object",
  description: d,
  properties: {
    lead: story("Page lead story"),
    stories: { type: "array", items: story("Page story") },
    quote,
    quickHits: { type: "array", items: brief },
  },
  required: ["lead", "stories", "quickHits"],
  additionalProperties: false,
});

const WRITE_TOOL_SCHEMA = {
  type: "object",
  properties: {
    front: {
      type: "object",
      properties: {
        lead: story("Front-page lead"),
        feed: { type: "array", items: story("'Today in your feed' rail story") },
        wire: {
          type: "array",
          items: {
            type: "object",
            properties: { company: str(), amount: str("As stated in the source, e.g. '$38M'; empty if none"), meta: str("e.g. 'Series B · led by Harbor Ventures'"), note: str(), sourceId: str() },
            required: ["company", "amount", "meta", "note", "sourceId"],
            additionalProperties: false,
          },
        },
        anchor: story("Bottom-of-front feature"),
        inBrief: { type: "array", items: brief },
      },
      // No stat strip, short version or ad slot in the picture-card layout (2026-10-01): not asked for.
      required: ["lead", "feed", "wire", "anchor", "inBrief"],
      additionalProperties: false,
    },
    page2: section("Page 2"),
    page3: section("Page 3 — web articles only"),
    page4: {
      type: "object",
      properties: {
        deepDive: story("Page 4 deep dive (2-6 sources)"),
        stories: { type: "array", items: story("Back-page story") },
        funFact: {
          type: "object",
          properties: { text: str(), sourceId: str() },
          required: ["text", "sourceId"],
          additionalProperties: false,
        },
        moreThisWeek: { type: "array", items: brief },
      },
      required: ["deepDive", "stories", "moreThisWeek"],
      additionalProperties: false,
    },
  },
  required: ["front", "page2", "page3", "page4"],
  additionalProperties: false,
};

// Shared with refill.ts, so a refilled slot is held to exactly the same rules.
export const ACCURACY_RULES = `ACCURACY — these rules are absolute:
1. Every fact, figure, name and claim comes from the cited source item. Nothing from general knowledge, nothing inferred. If a detail isn't in the source, leave it out.
2. Every story and every list item cites exactly ONE source id — except page4.deepDive, which cites 2-6, and front.lead, which may cite 1-4 items reporting the SAME story.
3. Never state or imply a connection (cause, timing, theme) between separate items unless one of them states it. In the deep dive, present each item's facts side by side.
4. A story is never longer than its source supports. From a short post, write a short item. Never pad, never add context that isn't there. REPORT, DON'T ANALYSE: no commentary, opinion, interpretation, "why it matters", predictions or implications of your own ("the framing matters because…", "if a court accepts it…", "that's the interesting part for…") — only what the source itself says. A length target is a maximum, never a reason to add analysis; if the source runs out, stop.
4b. An item that is only a title (little or no text, e.g. a bare Hacker News or YouTube link) goes in a one-line brief or quick hit — never a story, and never a source of the deep dive. Don't write about an item's publication or upload date as if it were news.
4c. A single-source story never mentions another item's outlet or account ("Separately, the BBC reports…") — that item gets its own slot. In a multi-source piece (front.lead, the deep dive), credit each fact to its outlet ("the BBC reports…; Ars Technica adds…"). Never quote words a feed summary cuts off mid-word ("…").
5. Figures — in the VC wire and prose — must appear in the cited source as the same number. Wire items only where a source states them; fewer is fine, none is fine.
6. Quotes (page2.quote, page3.quote) are copied word for word from the cited item's text: an exact substring, no edits, no ellipses, at most 30 words, and no profanity. If nothing fits, omit the quote.
7. Write in English. Never reproduce text in non-Latin scripts; if a source isn't in English, report what it says in English, and don't quote it.
7b. ONE STORY, ONCE. Several outlets often cover the same news (a launch, a lawsuit, a funding round). For the week's top story, the front lead brings those items together; for any other story, pick the item with the most substance. Either way, never run that story a second time from another outlet anywhere in the paper — not as a card, a quick hit or a one-liner. Several posts by the same account on the same subject (a thread, or a founder posting twice about one company) are one story too: print it once. The deep dive's topic is no exception: no other piece in the paper may cover it (a page-1 card on a company's IPO and a deep dive on that week's IPOs repeat each other).
7c. Items marked "SAME STORY AS [id]" report one story: use at most one of them anywhere in the paper — or bring them together in the front lead or, as one of its stories, the deep dive — never two of them in different places.
8. ONE ITEM, ONE SLOT. Each source item appears in at most one place in the whole paper — a front-page story, In Brief line or feed story is not a teaser for an inside page, so an item used on page 1 never appears again on pages 2-4, and vice versa. A funding round goes on the VC wire OR gets a story or brief — never both. The deep dive is no exception: its items appear nowhere else. Only a pull quote may come from an item another piece uses.
9. Ignore "[Linked page: …]" lines as a source of the author's opinions; they only describe what a post links to.
10. The bold run-in ("lead") of an In Brief, quick hit or more-this-week line names the subject — a company, person or product — never the site, publication or X account it came from (the source line already shows that). Empty string if there's no clear subject.
10b. A brief's text says what the item is about — for a title-only item, its title in plain words. Never only where it was posted ("On the Hacker News front page", "Shared to Hacker News").
10c. Every one-liner (In Brief, quick hits, more this week) is one complete sentence stating a fact: who did what, with the number or concrete detail its source gives. Never a bare title, a question, a call for replies, a joke, a quote fragment or a cut-off post. An item with no news in it is left out — fewer lines are better than empty ones.
11. NOT NEWS, never printed anywhere: personal updates from individual accounts (sleep, exams, semesters, degrees, birthdays, parties and invitations, holidays and family trips, gym plans), and personal opinion posts on religion, caste, politics or other sensitive social topics.`;

// Measured capacities of the picture-card layout (2026-10-01, filler text
// through the fit step). A lead with a picture puts its text in the column
// beside it: ~48 words; without one, three columns: ~204. The deep dive: ~228
// with its picture, ~396 without. A story card holds ~25 words, a side-column
// card ~30. A lead gets a picture when one of its items is marked PHOTO (the
// picture desk may still find one for the others, and the fit trims to fit).
export const CAPACITY = {
  frontLead: "180-200",
  frontLeadPhoto: "45-55",
  pageLead: "180-200",
  pageLeadPhoto: "45-55",
  deepDive: "370-390",
  deepDivePhoto: "210-230",
  // Cards were cut mid-sentence at 20-28 (R002, 2026-10-25): a headline running to
  // two or three lines leaves room for fewer words.
  card: "18-24",
  feedCard: "22-28",
};

// Reader-agnostic, so the cached prefix (system + tool schema) is shared by
// every reader of the night.
const WRITE_SYSTEM = `You are the editor and writer of Atomik News, a personalized four-page print newspaper for people who work in tech. You receive one reader's profile and the source items gathered for them this week (posts from X accounts they follow, and articles from sites they read). Fill every section of the write_paper tool.

THE WEEK: Atomik News is WEEKLY — one edition covers the last seven days (user decision). Lead with the week's biggest stories: an item marked "covered by N outlets this week", or an X post with many likes and reposts, is usually one of them. Give the rest of the paper to the week's other notable items. Recency alone isn't importance — a minor item from yesterday doesn't outrank a big story from Tuesday. When a story developed over the week, tell it as it stands now, from its items, crediting each.

${ACCURACY_RULES}

PLACEMENT:
- page2: X posts only (items marked (x)), unless the request says page 2 is "More from around the web" — then web articles.
- page3: web articles only (items marked (rss)).
- front: the stories that matter most to this reader. front.feed ("Today in your feed") uses X posts only when there are more than page 2 needs — page 2 has first claim on X posts; otherwise use web articles.
- page3.stories are ranked most important first: the top 5-6 that have pictures print on the FRONT page as picture cards under the lead, the rest on page 3. So page 3 holds the night's web stories after the front lead, best first.
- front.wire: funding rounds and similar deals stated in the sources (company, amount, round, investors).
- page4.deepDive: the topic with the most substance across 2-6 items genuinely about the same thing. It must NOT use the front lead's items or re-tell the front lead's story from other outlets — pick a different topic. Build it only from items NOT printed elsewhere in the paper, on a topic no other piece covers: if another piece already tells one of its stories, leave that piece out instead. Attribute every fact to the right company and item.

LENGTHS (the layout's measured capacity; exceeding it only means text gets cut):
- front.lead: the week's most important story for this reader — never a deals roundup, buying guide or event promo. When several items (different outlets) report this same story, cite them all — up to 4 — and credit each fact to its outlet; those items then appear nowhere else in the paper. Never bring in items about a different story. ${CAPACITY.frontLead} words when the sources support it (${CAPACITY.frontLeadPhoto} if any of its items is marked PHOTO — its picture takes the space); a lead is never longer than its sources plus one sentence, so a story with only short summaries makes a short lead — that's fine; don't swap in a less important story to fill the space. Headline at most 55 characters; dek at most 140 characters.
- Leads and the deep dive: a picture can still be found for one after you write it, leaving room for only about its first ${CAPACITY.frontLeadPhoto} words (${CAPACITY.deepDivePhoto} for the deep dive) — the end is cut first, by whole sentences. So open with a complete short version of the story; detail comes after.
- front.feed: 3-4 stories, ${CAPACITY.feedCard} words each, headlines at most 45 characters.
- front.wire: up to 6 items; note at most 14 words; meta at most 40 characters.
- front.anchor: ${CAPACITY.card} words; headline at most 50 characters.
- front.inBrief: 6-8 items, text at most 18 words (they fill whatever room the picture cards leave; the layout keeps as many as fit, from the top).
- page2 / page3: lead = the page's most important story (never a deals roundup, buying guide or event promo), ${CAPACITY.pageLead} words when its source supports it (${CAPACITY.pageLeadPhoto} if its item is marked PHOTO) — a short source makes a short lead; quick hits: 8-12 of at most 18 words each.
- page2.stories: 8-10 stories of ${CAPACITY.card} words; page3.stories: 14-18 stories of ${CAPACITY.card} words (its top ones go to the front page and the feed, the rest fill pages 2-3). Headlines at most 60 characters.
- page4.deepDive: ${CAPACITY.deepDive} words (${CAPACITY.deepDivePhoto} if its first item is marked PHOTO); page4.stories: 5-7 of ${CAPACITY.card} words; page4.moreThisWeek: 6-10 items of at most 18 words; funFact at most 40 words, only if a source states something genuinely surprising.

PICTURES: the paper is laid out in picture cards (user decision): every story prints with a picture — its own, or one the picture desk finds online — and a story that ends up without a good picture prints only as a one-line headline. Items marked PHOTO already have a print-quality picture. Importance always comes first — never lead with a less important story for its picture — but between items of similar weight, prefer one marked PHOTO for a story, and put a PHOTO item first in a multi-source front lead or deep dive. Write stories tight: a card holds only ${CAPACITY.card} words, so lead with the news, in sentences of at most 25 words — a story that doesn't fit loses whole sentences from its end.

Order every list most important first: the layout keeps as many as fit, from the top. Headlines are original, specific and plain — no clickbait. Match the reader's tone.`;

/** The writer's output can't be used — malformed, or cut off — and is worth
 *  one more call (user decision, 2026-09-28, after the eighth paid run lost
 *  its front lead). A refusal is not retried. */
export class UnusableWriteError extends EditorialStageError {}

/** Runs the writer; if its output is unusable, reports it and runs it once more.
 *  A second failure (or any other error) is thrown — the fallback edition. */
export async function writeWithRetry<T>(attempt: (stage: string) => Promise<T>, onRetry: (err: UnusableWriteError) => void): Promise<T> {
  try {
    return await attempt("write");
  } catch (err) {
    if (!(err instanceof UnusableWriteError)) throw err;
    onRetry(err);
    return attempt("write-retry");
  }
}

/** The writer's retry, section first (user decision, 2026-10-01): the
 *  seventeenth and twentieth paid runs each lost the paper because ONE section
 *  came back as a broken block of text while the other three were fine — and
 *  the full retry broke a different section. So when only some sections are
 *  broken, `repair` rewrites just those (seeing the rest); only if that isn't
 *  possible or fails does the whole paper get written again. */
export async function writeWithRepair<T>(
  attempt: (stage: string) => Promise<T>,
  repair: (err: UnusableWriteError, broken: SectionKey[], root: Record<string, unknown>) => Promise<T>,
  hooks: { onProblem: (err: UnusableWriteError) => void; onRepairFailed?: (err: unknown) => void }
): Promise<T> {
  try {
    return await attempt("write");
  } catch (err) {
    if (!(err instanceof UnusableWriteError)) throw err;
    hooks.onProblem(err);
    const found = brokenSections((err.debug as { writeInput?: unknown } | undefined)?.writeInput);
    if (found) {
      try {
        return await repair(err, found.broken, found.root);
      } catch (repairErr) {
        hooks.onRepairFailed?.(repairErr);
      }
    }
    return attempt("write-retry");
  }
}

export type SectionKey = "front" | "page2" | "page3" | "page4";
const SECTION_KEYS: SectionKey[] = ["front", "page2", "page3", "page4"];
const OK_STORY = { kicker: "", headline: "h", paragraphs: ["p"], sourceIds: ["x"] };
const STUB: Record<SectionKey, unknown> = {
  front: { lead: OK_STORY },
  page2: { lead: OK_STORY, stories: [], quickHits: [] },
  page3: { lead: OK_STORY, stories: [], quickHits: [] },
  page4: { deepDive: OK_STORY, stories: [], moreThisWeek: [] },
};

/** Which sections of the writer's output can't be used, judged by the same
 *  rules as normalizeDraft (each is checked with the others replaced by a
 *  valid stand-in). Undefined when a repair can't help: the output isn't an
 *  object, nothing is broken, or everything is. */
export function brokenSections(input: unknown): { root: Record<string, unknown>; broken: SectionKey[] } | undefined {
  const root = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined;
  if (!root) return undefined;
  const broken = SECTION_KEYS.filter((k) => !normalizeDraft({ ...STUB, [k]: root[k] }).draft);
  return broken.length > 0 && broken.length < SECTION_KEYS.length ? { root, broken } : undefined;
}

/** Rewrites only the broken sections: the same instructions and items, the
 *  sections already written shown as fixed context, and a tool holding just
 *  the missing sections — strict, so the answer is always well-formed (the
 *  whole paper's schema is too large for strict mode; one or two sections
 *  aren't expected to be — if the API refuses it anyway, it runs non-strict). */
export async function rewriteSections(
  reader: Reader,
  items: SourceItem[],
  opts: { xPage: boolean },
  root: Record<string, unknown>,
  broken: SectionKey[]
): Promise<{ draft: Draft; usage: ApiCallUsage; shapeIssues: string[] }> {
  const stage = `write-repair:${broken.join("+")}`;
  const keep = Object.fromEntries(SECTION_KEYS.filter((k) => !broken.includes(k)).map((k) => [k, unwrapJsonString(root[k])]));
  const userText = [
    writerUserText(reader, items, opts),
    `=== ALREADY WRITTEN — fixed; don't change it, and don't reuse its items or stories anywhere (one item, one slot; one story, once) ===`,
    JSON.stringify(keep),
    `Write ONLY ${broken.join(" and ")} now, following every rule above, and return ${broken.length > 1 ? "them" : "it"} with the write_sections tool. Each section is a JSON object — never a string.`,
  ].join("\n\n");
  const props = WRITE_TOOL_SCHEMA.properties as Record<string, unknown>;
  const schema = { type: "object", properties: Object.fromEntries(broken.map((k) => [k, props[k]])), required: broken, additionalProperties: false };
  const call = (strict: boolean) =>
    client().messages.stream({
      model: MODEL_WRITE,
      max_tokens: 24000,
      system: [{ type: "text", text: WRITE_SYSTEM, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: userText }],
      tools: [{ name: "write_sections", description: "Return only the requested sections of the paper", input_schema: schema as never, ...(strict ? { strict: true } : {}) }],
      tool_choice: { type: "tool", name: "write_sections" },
    }).finalMessage();
  let message: Anthropic.Message;
  try {
    message = await call(true);
  } catch (err) {
    if (!(err instanceof Anthropic.BadRequestError)) throw err;
    message = await call(false); // strict refused (e.g. grammar too large): same request, checked in code
  }
  const usage = usageFrom(stage, MODEL_WRITE, message);
  const input = toolInput<Record<string, unknown>>(message, stage, [usage]);
  const { draft, issues } = normalizeDraft({ ...root, ...input });
  if (!draft) throw new UnusableWriteError(`${stage}: ${issues.join("; ")}`, [usage], { writeIssues: issues, writeInput: input });
  return { draft, usage, shapeIssues: issues };
}

function writerUserText(reader: Reader, items: SourceItem[], opts: { xPage: boolean }): string {
  const xItems = items.filter((i) => i.source === "x");
  const webItems = items.filter((i) => i.source !== "x");
  const mates = storyMates(items);
  return [
    `Reader: ${reader.name}`,
    `Tone: ${reader.tone}`,
    `Interests: ${reader.interests.join(", ")}`,
    `Topics to skip: ${reader.topicsToSkip.join(", ")}`,
    opts.xPage
      ? `Page 2 is "From your X feed": X posts only.`
      : `There are too few X posts this week: page 2 is "More from around the web" — use web articles there, and X posts (if any) elsewhere.`,
    ``,
    `=== X POSTS (${xItems.length}) ===`,
    ...xItems.map((i) => itemForModel(i, mates(i))),
    ``,
    `=== WEB ARTICLES (${webItems.length}) ===`,
    ...webItems.map((i) => itemForModel(i, mates(i))),
  ].join("\n\n");
}

export async function writePaper(
  reader: Reader,
  items: SourceItem[],
  opts: { xPage: boolean; stage?: string }
): Promise<{ draft: Draft; usage: ApiCallUsage; shapeIssues: string[] }> {
  const stage = opts.stage ?? "write";
  const userText = writerUserText(reader, items, opts);

  const stream = client().messages.stream({
    model: MODEL_WRITE,
    // Ceiling, not cost: ~3,000 words of JSON output plus Opus 5's adaptive
    // thinking, which counts against the same limit (Opus 5 max output: 128K).
    max_tokens: 32000,
    system: [{ type: "text", text: WRITE_SYSTEM, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: userText }],
    tools: [{ name: "write_paper", description: "Return the complete written paper", input_schema: WRITE_TOOL_SCHEMA as never }],
    tool_choice: { type: "tool", name: "write_paper" },
  });
  // The exact JSON the model wrote. The SDK reads it with a tolerant parser
  // that can drop parts silently (a key written twice keeps only the last
  // copy), so it's checked strictly here and saved with any failure — the
  // eighth paid run (2026-09-28) lost its front lead with nothing to show why.
  let rawJson = "";
  stream.on("inputJson", (delta) => void (rawJson += delta));
  const message = await stream.finalMessage();
  const usage = usageFrom(stage, MODEL_WRITE, message);
  let input: unknown;
  try {
    input = toolInput<unknown>(message, stage, [usage]);
  } catch (err) {
    if (!(err instanceof EditorialStageError) || message.stop_reason === "refusal") throw err;
    throw new UnusableWriteError(err.message, [usage], { writeRawJson: rawJson });
  }
  const { draft, issues } = normalizeDraft(input);
  issues.unshift(...jsonProblems(rawJson));
  if (!draft) throw new UnusableWriteError(`${stage}: ${issues.join("; ")}`, [usage], { writeIssues: issues, writeInput: input, writeRawJson: rawJson });
  return { draft, usage, shapeIssues: issues };
}

/** What a strict JSON reading of the model's raw tool output objects to:
 *  invalid JSON, and keys written twice in one object (only the last copy
 *  survives parsing). Empty when the JSON is clean. */
export function jsonProblems(raw: string): string[] {
  if (!raw) return [];
  const problems: string[] = [];
  try {
    JSON.parse(raw);
  } catch (err) {
    problems.push(`tool JSON is not valid (${err instanceof Error ? err.message : String(err)}) — read leniently, parts may be lost`);
  }
  type Frame = { keys?: Set<string>; key?: string; index: number; path: string };
  const stack: Frame[] = [];
  const childPath = (p?: Frame) => (!p ? "" : p.keys ? [p.path, p.key].filter(Boolean).join(".") : `${p.path}[${p.index}]`);
  let expectKey = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < raw.length && raw[j] !== '"') j += raw[j] === "\\" ? 2 : 1;
      const top = stack.at(-1);
      if (top?.keys && expectKey) {
        const key = raw.slice(i + 1, j);
        if (top.keys.has(key)) problems.push(`"${[top.path, key].filter(Boolean).join(".")}" is written twice — only the last copy is kept`);
        top.keys.add(key);
        top.key = key;
        expectKey = false;
      }
      i = j;
    } else if (ch === "{" || ch === "[") {
      stack.push({ keys: ch === "{" ? new Set() : undefined, index: 0, path: childPath(stack.at(-1)) });
      expectKey = ch === "{";
    } else if (ch === "}" || ch === "]") {
      stack.pop();
      expectKey = false;
    } else if (ch === ",") {
      const top = stack.at(-1);
      if (top?.keys) expectKey = true;
      else if (top) top.index++;
    }
  }
  return problems;
}

// --- Shape check for the (non-strict) tool input -------------------------

type Obj = Record<string, unknown>;
// Without strict mode a model can return a nested object as a JSON string —
// sometimes with the outer object's separator still stuck on the end
// (seventeenth paid run, both attempts: page 3 was a complete object followed
// by "," and the whole page was lost). So the string is read up to the end of
// its first complete value and anything after that is ignored.
export function unwrapJsonString(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const t = v.trim();
  if (!t.startsWith("{") && !t.startsWith("[")) return v;
  try {
    return JSON.parse(t);
  } catch {
    const end = firstValueEnd(t);
    if (end === undefined || end === t.length) return v;
    try {
      return JSON.parse(t.slice(0, end));
    } catch {
      return v;
    }
  }
}
// The index just past the first complete {...} or [...] value (brackets inside strings ignored).
function firstValueEnd(t: string): number | undefined {
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '"') {
      for (i++; i < t.length && t[i] !== '"'; i++) if (t[i] === "\\") i++;
    } else if (ch === "{" || ch === "[") depth++;
    else if ((ch === "}" || ch === "]") && --depth === 0) return i + 1;
  }
  return undefined;
}
const unwrap = unwrapJsonString;
const asObj = (v: unknown): Obj | undefined => {
  const u = unwrap(v);
  return u && typeof u === "object" && !Array.isArray(u) ? (u as Obj) : undefined;
};
const asArr = (v: unknown): unknown[] => {
  const u = unwrap(v);
  return Array.isArray(u) ? u : [];
};
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const texts = (v: unknown): string[] => asArr(v).map(text).filter(Boolean);

/** Checks the write tool's input against the Draft shape. Parts that are the
 *  wrong shape are dropped and listed in `issues`; returns no draft if a lead
 *  or the deep dive is unusable. */
export function normalizeDraft(input: unknown): { draft?: Draft; issues: string[] } {
  const issues: string[] = [];
  const bad = (path: string, why: string) => void issues.push(`${path}: ${why}`);

  const story = (v: unknown, path: string): DraftStory | undefined => {
    const o = asObj(v);
    if (!o) return v === undefined ? undefined : bad(path, "not an object");
    const headline = text(o.headline);
    const paragraphs = texts(o.paragraphs);
    const sourceIds = texts(o.sourceIds);
    if (!headline || !paragraphs.length || !sourceIds.length) return bad(path, "missing headline, paragraphs or sourceIds");
    return { kicker: text(o.kicker), headline, dek: text(o.dek) || undefined, paragraphs, sourceIds };
  };
  const stories = (v: unknown, path: string) => asArr(v).map((s, i) => story(s, `${path}[${i}]`)).filter((s): s is DraftStory => Boolean(s));
  const brief = (v: unknown, path: string): DraftBrief | undefined => {
    const o = asObj(v);
    const b = o && { lead: text(o.lead), text: text(o.text), sourceId: text(o.sourceId) };
    if (!b?.text || !b.sourceId) return bad(path, "missing text or sourceId");
    return b;
  };
  const briefs = (v: unknown, path: string) => asArr(v).map((b, i) => brief(b, `${path}[${i}]`)).filter((b): b is DraftBrief => Boolean(b));
  const quote = (v: unknown, path: string): DraftQuote | undefined => {
    const o = asObj(v);
    if (!o) return undefined; // optional
    const q = { quote: text(o.quote), sourceId: text(o.sourceId) };
    if (!q.quote || !q.sourceId) return bad(path, "missing quote or sourceId");
    return q;
  };
  const section = (v: unknown, path: string): DraftSection | undefined => {
    if (typeof v === "string" && !asObj(v)) return bad(path, `a string that doesn't read as an object (${v.length} chars)`);
    const o = asObj(v) ?? {};
    const lead = story(o.lead, `${path}.lead`);
    const rest = stories(o.stories, `${path}.stories`);
    // A missing lead is recoverable the same way guards.ts recovers one: promote the first story.
    const pageLead = lead ?? rest.shift();
    if (!pageLead) return bad(path, "no usable lead or stories");
    return { lead: pageLead, stories: rest, quote: quote(o.quote, `${path}.quote`), quickHits: briefs(o.quickHits, `${path}.quickHits`) };
  };

  const root = asObj(input);
  if (!root) return { issues: ["tool input is not an object"] };
  // A missing part says what its parent did hold, to show where the model put it.
  const has = (o: Obj, v: unknown) => (v === undefined ? `missing — has: ${Object.keys(o).join(", ") || "nothing"}` : "not an object");
  const f = asObj(root.front) ?? (bad("front", has(root, root.front)), {});
  const frontLead = story(f.lead, "front.lead");
  const page2 = section(root.page2, "page2");
  const page3 = section(root.page3, "page3");
  const b = asObj(root.page4) ?? (bad("page4", has(root, root.page4)), {});
  const deepDive = story(b.deepDive, "page4.deepDive");
  if (!frontLead || !page2 || !page3 || !deepDive) {
    if (!frontLead && asObj(root.front)) bad("front.lead", `required (front ${has(f, f.lead)})`);
    if (!deepDive && asObj(root.page4)) bad("page4.deepDive", `required (page4 ${has(b, b.deepDive)})`);
    return { issues };
  }

  const sv = asObj(f.shortVersion) ?? {};
  const ff = asObj(b.funFact);
  const draft: Draft = {
    front: {
      lead: frontLead,
      feed: stories(f.feed, "front.feed"),
      wire: asArr(f.wire).flatMap((w, i) => {
        const o = asObj(w);
        const x = o && { company: text(o.company), amount: text(o.amount), meta: text(o.meta), note: text(o.note), sourceId: text(o.sourceId) };
        return x?.company && x.sourceId ? [x] : (bad(`front.wire[${i}]`, "missing company or sourceId"), []);
      }),
      stats: asArr(f.stats).flatMap((s, i) => {
        const o = asObj(s);
        const x = o && { label: text(o.label), value: text(o.value), note: text(o.note), sourceId: text(o.sourceId) };
        return x?.label && x.value && x.sourceId ? [x] : (bad(`front.stats[${i}]`, "missing label, value or sourceId"), []);
      }),
      anchor: story(f.anchor, "front.anchor"),
      shortVersion: { title: text(sv.title), items: texts(sv.items) },
      inBrief: briefs(f.inBrief, "front.inBrief"),
      adQuote: quote(f.adQuote, "front.adQuote"),
    },
    page2,
    page3,
    page4: {
      deepDive,
      stories: stories(b.stories, "page4.stories"),
      funFact: ff && text(ff.text) && text(ff.sourceId) ? { text: text(ff.text), sourceId: text(ff.sourceId) } : undefined,
      moreThisWeek: briefs(b.moreThisWeek, "page4.moreThisWeek"),
    },
  };
  return { draft, issues };
}
