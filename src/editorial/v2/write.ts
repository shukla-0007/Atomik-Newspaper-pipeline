import type { Reader, SourceItem } from "../../types/index.js";
import type { ApiCallUsage } from "../../lib/usage.js";
import { client, EditorialStageError, itemForModel, MODEL_WRITE, toolInput, usageFrom } from "./shared.js";

// Stage 2 — write. One Opus call fills the whole four-page paper through a
// strict tool schema. Lengths come from the layout's MEASURED capacities
// (npm run design:capacity, 2026-09-26), not the brief's guesses; lists ask
// for more than fits, ranked, and the fit step keeps what fits. Anthropic's
// strict mode can't express array lengths (minItems/maxItems are rejected),
// so counts live in the prompt and in guards.ts.
//
// Streamed (finalMessage) because the output is long — the claude-api skill
// recommends streaming for long outputs to avoid request timeouts.
// eager_input_streaming is deliberately off: we only read the final message
// and want the API's buffered validation of the strict tool input.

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
  properties: { lead: str("Bold run-in (a name, 1-3 words) or empty string"), text: str(), sourceId: str() },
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
        stats: {
          type: "array",
          items: {
            type: "object",
            properties: { label: str(), value: str("A figure copied from the source, e.g. '$38M' or '8%'"), note: str(), sourceId: str() },
            required: ["label", "value", "note", "sourceId"],
            additionalProperties: false,
          },
        },
        anchor: story("Bottom-of-front feature"),
        shortVersion: {
          type: "object",
          properties: { title: str(), items: { type: "array", items: { type: "string" } } },
          required: ["title", "items"],
          additionalProperties: false,
        },
        inBrief: { type: "array", items: brief },
        adQuote: quote,
      },
      required: ["lead", "feed", "wire", "stats", "anchor", "shortVersion", "inBrief"],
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

// Reader-agnostic, so the cached prefix (system + tool schema) is shared by
// every reader of the night.
const WRITE_SYSTEM = `You are the editor and writer of Atomik News, a personalized four-page print newspaper for people who work in tech. You receive one reader's profile and the source items gathered for them tonight (posts from X accounts they follow, and articles from sites they read). Fill every section of the write_paper tool.

ACCURACY — these rules are absolute:
1. Every fact, figure, name and claim comes from the cited source item. Nothing from general knowledge, nothing inferred. If a detail isn't in the source, leave it out.
2. Every story and every list item cites exactly ONE source id — except page4.deepDive, which cites 2-6.
3. Never state or imply a connection (cause, timing, theme) between separate items unless one of them states it. In the deep dive, present each item's facts side by side.
4. A story is never longer than its source supports. From a short post, write a short item. Never pad, never add context that isn't there.
5. Figures — in stats, the VC wire and prose — must appear in the cited source as the same number. Stats and wire items only where a source states them; fewer is fine, none is fine.
6. Quotes (page2.quote, page3.quote, front.adQuote) are copied word for word from the cited item's text: an exact substring, no edits, no ellipses, at most 30 words. If nothing fits, omit the quote.
7. Write in English. Never reproduce text in non-Latin scripts; if a source isn't in English, report what it says in English, and don't quote it.
8. Use each source item at most once across the paper. The deep dive may also draw on items used elsewhere.
9. Ignore "[Linked page: …]" lines as a source of the author's opinions; they only describe what a post links to.

PLACEMENT:
- page2: X posts only (items marked (x)), unless the request says page 2 is "More from around the web" — then web articles.
- page3: web articles only (items marked (rss)).
- front: the stories that matter most to this reader. front.feed ("Today in your feed") uses X posts when there are any.
- front.shortVersion: 4-8 short takeaways drawn only from the front lead's source.
- front.wire: funding rounds and similar deals stated in the sources (company, amount, round, investors).
- front.stats: striking numbers stated in the sources.
- page4.deepDive: the topic with the most substance across 2-6 items genuinely about the same thing.

LENGTHS (the layout's measured capacity; exceeding it only means text gets cut):
- front.lead: 80-95 words; headline at most 55 characters; dek at most 140 characters.
- front.feed: 3 stories, 30-40 words each, headlines at most 45 characters.
- front.wire: up to 8 items; note at most 14 words; meta at most 40 characters.
- front.stats: up to 4; value at most 8 characters; label at most 24; note at most 32.
- front.anchor: 35-45 words; headline at most 50 characters.
- front.inBrief: 4-6 items, text at most 18 words.
- page2 / page3: lead 180-250 words (when the source supports it); 6-10 stories of 25-40 words; 12-16 quick hits of at most 14 words each.
- page4.deepDive: 380-430 words; page4.stories: 2-4 of 30-40 words; page4.moreThisWeek: 8-13 items of at most 14 words; funFact at most 40 words, only if a source states something genuinely surprising.

Order every list most important first: the layout keeps as many as fit, from the top. Headlines are original, specific and plain — no clickbait. Match the reader's tone.`;

export async function writePaper(
  reader: Reader,
  items: SourceItem[],
  opts: { xPage: boolean }
): Promise<{ draft: Draft; usage: ApiCallUsage }> {
  const xItems = items.filter((i) => i.source === "x");
  const webItems = items.filter((i) => i.source !== "x");
  const userText = [
    `Reader: ${reader.name}`,
    `Tone: ${reader.tone}`,
    `Interests: ${reader.interests.join(", ")}`,
    `Topics to skip: ${reader.topicsToSkip.join(", ")}`,
    opts.xPage
      ? `Page 2 is "From your X feed": X posts only.`
      : `There are too few X posts tonight: page 2 is "More from around the web" — use web articles there, and X posts (if any) elsewhere.`,
    ``,
    `=== X POSTS (${xItems.length}) ===`,
    ...xItems.map(itemForModel),
    ``,
    `=== WEB ARTICLES (${webItems.length}) ===`,
    ...webItems.map(itemForModel),
  ].join("\n\n");

  const stream = client().messages.stream({
    model: MODEL_WRITE,
    // Ceiling, not cost: ~3,000 words of JSON output plus Opus 5's adaptive
    // thinking, which counts against the same limit (Opus 5 max output: 128K).
    max_tokens: 32000,
    system: [{ type: "text", text: WRITE_SYSTEM, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: userText }],
    tools: [{ name: "write_paper", description: "Return the complete written paper", strict: true, input_schema: WRITE_TOOL_SCHEMA as never }],
    tool_choice: { type: "tool", name: "write_paper" },
  });
  const message = await stream.finalMessage();
  const usage = usageFrom("write", MODEL_WRITE, message);
  const draft = toolInput<Draft>(message, "write", [usage]);
  if (!draft?.front?.lead || !draft.page2?.lead || !draft.page3?.lead || !draft.page4?.deepDive) {
    throw new EditorialStageError("write: the paper is missing a required section", [usage]);
  }
  return { draft, usage };
}
