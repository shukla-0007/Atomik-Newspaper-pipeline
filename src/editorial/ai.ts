import Anthropic from "@anthropic-ai/sdk";
import type { Edition, FactCheckStats, Reader, SourceItem, Story } from "../types/index.js";
import { keywordsFrom, matchesAny, truncateWords } from "../lib/text.js";
import { WORD_BUDGETS } from "../lib/wordBudgets.js";

// Stage 1.5 / Step 10: real Claude editorial pipeline, per the brief's
// 3-stage design (Filter is already done upstream at ingestion/Step 3):
//   1. Select (Haiku, cheap classification) — pick the most relevant items.
//   2. Write (Sonnet, real writing) — fill the Edition schema with original
//      prose, word budgets enforced in the prompt.
//   3. Fact-check (Haiku, cheap verification) — compare each written claim
//      against its cited source text; revise anything unsupported.
// The mock stage (index.ts) stays untouched and is still what the Step 8
// fallback uses — if any AI call here throws (rate limit, refusal, bad
// JSON), pipeline.ts's existing try/catch falls back to the deterministic
// mock path, same safety net Step 8 built, now covering AI failures too.

const MODEL_HAIKU = "claude-haiku-4-5-20251001";
const MODEL_SONNET = "claude-sonnet-5";

let _client: Anthropic | undefined;
function client(): Anthropic {
  // Lazy init: ANTHROPIC_API_KEY is loaded from .env at CLI startup (run.ts),
  // which happens after this module's imports are evaluated but before any
  // function in this file actually runs — module-scope instantiation would
  // read the env var too early and fail.
  if (!_client) _client = new Anthropic();
  return _client;
}

function itemSummaryForSelection(item: SourceItem): string {
  return `[${item.id}] (${item.source}, by ${item.author}, ${item.publishedAt.slice(0, 10)}) ${item.title ?? ""}\n${truncateWords(item.text, 150)}`;
}

function itemFullForWriting(item: SourceItem): string {
  return `[${item.id}] source=${item.source} author=${item.author} title="${item.title ?? ""}"\n${item.text}`;
}

const STORY_SCHEMA = {
  type: "object" as const,
  properties: {
    section: { type: "string" },
    headline: { type: "string" },
    dek: { type: "string" },
    body: { type: "string" },
    sourceIds: { type: "array", items: { type: "string" }, minItems: 1 },
  },
  required: ["section", "headline", "body", "sourceIds"],
};

// --- Stage 1: Select ---

async function selectItems(reader: Reader, items: SourceItem[]): Promise<SourceItem[]> {
  const skipKeywords = keywordsFrom(reader.topicsToSkip);
  const candidates = items.filter(
    (item) => !matchesAny(`${item.title ?? ""} ${item.text}`, skipKeywords)
  );

  const system = `You are the selection editor for a personalized print newspaper. Given a reader's profile and a pool of candidate items (emails they forwarded, RSS articles, YouTube videos), pick the items most relevant to THIS reader. Prefer variety across sources. Never pick anything related to the reader's skip topics — those have already been filtered, but double-check. Call the select_items tool with your answer, nothing else.`;

  const userText = [
    `Reader: ${reader.name}`,
    `Interests: ${reader.interests.join(", ")}`,
    `Topics to skip: ${reader.topicsToSkip.join(", ")}`,
    `Tone: ${reader.tone}`,
    ``,
    `Pick 10-16 item IDs from this pool, most relevant first isn't required (any order):`,
    ``,
    ...candidates.map(itemSummaryForSelection),
  ].join("\n");

  const response = await client().messages.create({
    model: MODEL_HAIKU,
    max_tokens: 1024,
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: userText }],
    tools: [
      {
        name: "select_items",
        description: "Return the selected item IDs",
        input_schema: {
          type: "object",
          properties: {
            selectedItemIds: {
              type: "array",
              items: { type: "string" },
              description: "10-16 item IDs from the candidate pool, most relevant to this reader",
            },
          },
          required: ["selectedItemIds"],
        },
      },
    ],
    tool_choice: { type: "tool", name: "select_items" },
  });

  if (response.stop_reason !== "tool_use") {
    throw new Error(`selectItems: unexpected stop_reason "${response.stop_reason}"`);
  }
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") throw new Error("selectItems: no tool_use block in response");

  const input = toolUse.input as { selectedItemIds: string[] };
  const byId = new Map(candidates.map((i) => [i.id, i]));
  const selected = input.selectedItemIds.map((id) => byId.get(id)).filter((i): i is SourceItem => Boolean(i));

  if (selected.length === 0) throw new Error("selectItems: model selected zero valid item IDs");
  return selected;
}

// --- Stage 2: Write ---

async function writeEdition(reader: Reader, selected: SourceItem[], date: string): Promise<Edition> {
  const system = `You are the writer for a personalized print newspaper called "The ${reader.name.split(" ")[0]} Daily". Write in this reader's tone: "${reader.tone}". You will be given selected source items and must fill an exact 4-page schema.

Rules:
- Every fact in every story MUST come from the provided source text. Never invent facts, numbers, quotes, or events not present in the sources. If a source is thin, write a shorter story rather than padding with invented detail.
- Every story's sourceIds must list the item ID(s) it draws from.
- Word budgets (soft targets, stay close): lead ~${WORD_BUDGETS.lead}w, each brief ~${WORD_BUDGETS.brief}w, each inbox item ~${WORD_BUDGETS.inboxItem}w, each feed item ~${WORD_BUDGETS.feedItem}w, deep dive ~${WORD_BUDGETS.deepDive}w.
- Prefer putting items with source=email into page2 (inbox), source=rss/youtube into page3 (feeds), and a source=youtube item into worthWatching if one fits well — but use editorial judgment on final placement and importance, not a rigid rule.
- page2.inbox: up to 5 stories. page3.feeds: up to 6 stories. page4.worthWatching: up to 2 short items.
- funFact: one short interesting line unrelated to the main stories, but it must ALSO be grounded in one of the provided sources (cite it in spirit even though funFact has no sourceIds field) — do not invent it either.
- Write real headlines and original prose, not copied source text verbatim.

Call the write_edition tool with the complete result, nothing else.`;

  const userText = [
    `Reader interests: ${reader.interests.join(", ")}`,
    `Selected source items:`,
    ``,
    ...selected.map(itemFullForWriting),
  ].join("\n\n");

  const response = await client().messages.create({
    model: MODEL_SONNET,
    // A full 4-page edition (~17 stories: headlines, deks, bodies up to
    // brief=450w, plus JSON structure) ran out of room at 4096 on the first
    // real attempt (stop_reason: "max_tokens", response cut off mid-JSON).
    // max_tokens is a ceiling, not a cost — raising it doesn't charge for
    // tokens the model doesn't actually generate.
    max_tokens: 8192,
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: userText }],
    tools: [
      {
        name: "write_edition",
        description: "Return the complete written edition",
        input_schema: {
          type: "object",
          properties: {
            page1: {
              type: "object",
              properties: { lead: STORY_SCHEMA, briefs: { type: "array", items: STORY_SCHEMA, minItems: 2, maxItems: 2 } },
              required: ["lead", "briefs"],
            },
            page2: {
              type: "object",
              properties: { inbox: { type: "array", items: STORY_SCHEMA, maxItems: 5 } },
              required: ["inbox"],
            },
            page3: {
              type: "object",
              properties: { feeds: { type: "array", items: STORY_SCHEMA, maxItems: 6 } },
              required: ["feeds"],
            },
            page4: {
              type: "object",
              properties: {
                deepDive: STORY_SCHEMA,
                worthWatching: { type: "array", items: STORY_SCHEMA, maxItems: 2 },
                funFact: { type: "string" },
              },
              required: ["deepDive", "worthWatching"], // funFact is nice-to-have; validateEdition defaults it if missing
            },
          },
          required: ["page1", "page2", "page3", "page4"],
        },
      },
    ],
    tool_choice: { type: "tool", name: "write_edition" },
  });

  if (response.stop_reason !== "tool_use") {
    throw new Error(`writeEdition: unexpected stop_reason "${response.stop_reason}"`);
  }
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") throw new Error("writeEdition: no tool_use block in response");

  const draft = toolUse.input as Omit<Edition, "readerCode" | "date" | "isFallback">;
  const edition: Edition = { ...draft, readerCode: reader.readerCode, date, isFallback: false };
  return validateEdition(edition); // tool_choice forcing doesn't guarantee 100% schema compliance
}

// Claude's tool-use output isn't hard-guaranteed to satisfy every "required"
// field in the schema (this surfaced for real, twice: a story missing a
// content field crashed rendering three stages later, uncaught; then a
// missing funFact threw away an otherwise-complete, already-paid-for
// edition over a decorative one-liner). Validate immediately so a
// STRUCTURALLY broken response (missing story, empty headline/body,
// missing sourceIds, wrong briefs count) fails fast into pipeline.ts's
// fallback — but patch a missing/empty funFact with a safe default rather
// than discarding real, working content over a low-stakes field.
function validateStory(story: Story | undefined, path: string): void {
  if (!story) throw new Error(`writeEdition: missing story at ${path}`);
  if (!story.headline || story.headline.trim() === "") throw new Error(`writeEdition: empty/missing headline at ${path}`);
  if (!story.body || story.body.trim() === "") throw new Error(`writeEdition: empty/missing body at ${path}`);
  if (!Array.isArray(story.sourceIds) || story.sourceIds.length === 0) throw new Error(`writeEdition: missing sourceIds at ${path}`);
}

function validateEdition(edition: Edition): Edition {
  validateStory(edition.page1?.lead, "page1.lead");
  if (!Array.isArray(edition.page1?.briefs) || edition.page1.briefs.length !== 2) {
    throw new Error(`writeEdition: page1.briefs must have exactly 2 items, got ${edition.page1?.briefs?.length}`);
  }
  edition.page1.briefs.forEach((s, i) => validateStory(s, `page1.briefs.${i}`));
  if (!Array.isArray(edition.page2?.inbox)) throw new Error("writeEdition: page2.inbox missing");
  edition.page2.inbox.forEach((s, i) => validateStory(s, `page2.inbox.${i}`));
  if (!Array.isArray(edition.page3?.feeds)) throw new Error("writeEdition: page3.feeds missing");
  edition.page3.feeds.forEach((s, i) => validateStory(s, `page3.feeds.${i}`));
  validateStory(edition.page4?.deepDive, "page4.deepDive");
  if (!Array.isArray(edition.page4?.worthWatching)) throw new Error("writeEdition: page4.worthWatching missing");
  edition.page4.worthWatching.forEach((s, i) => validateStory(s, `page4.worthWatching.${i}`));

  const funFact =
    edition.page4?.funFact && edition.page4.funFact.trim() !== ""
      ? edition.page4.funFact
      : "(no fun fact today)";
  return { ...edition, page4: { ...edition.page4, funFact } };
}

// --- Stage 3: Fact-check ---

export interface FactCheckRevision {
  path: string;
  headline: string;
  before: string;
  after: string;
}

async function factCheckStory(
  story: Story,
  itemsById: Map<string, SourceItem>
): Promise<{ story: Story; revised: boolean; before?: string }> {
  const sources = story.sourceIds.map((id) => itemsById.get(id)).filter((i): i is SourceItem => Boolean(i));
  if (sources.length === 0) return { story, revised: false }; // nothing to check against

  const system = `You are a fact-checker. Given a written story and its cited source text, verify every claim in the story is supported by the source. If everything is supported, return the body unchanged. If anything is unsupported (invented facts, numbers, quotes not in the source), return a revised body with those parts removed or softened to only what's supported. Call the fact_check tool, nothing else.`;

  const userText = [
    `Story headline: ${story.headline}`,
    `Story body: ${story.body}`,
    ``,
    `Cited source text:`,
    ...sources.map((s) => s.text),
  ].join("\n");

  const response = await client().messages.create({
    model: MODEL_HAIKU,
    max_tokens: 1024,
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: userText }],
    tools: [
      {
        name: "fact_check",
        description: "Return the fact-check result",
        input_schema: {
          type: "object",
          properties: {
            fullySupported: { type: "boolean" },
            revisedBody: { type: "string", description: "identical to original body if fullySupported is true" },
          },
          required: ["fullySupported", "revisedBody"],
        },
      },
    ],
    tool_choice: { type: "tool", name: "fact_check" },
  });

  if (response.stop_reason !== "tool_use") {
    throw new Error(`factCheckStory: unexpected stop_reason "${response.stop_reason}"`);
  }
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") throw new Error("factCheckStory: no tool_use block in response");

  const result = toolUse.input as { fullySupported: boolean; revisedBody: string };
  if (result.fullySupported) return { story, revised: false };
  return { story: { ...story, body: result.revisedBody }, revised: true, before: story.body };
}

async function factCheckEdition(
  edition: Edition,
  itemsById: Map<string, SourceItem>
): Promise<{ edition: Edition; stats: FactCheckStats; revisions: FactCheckRevision[] }> {
  const allStories: { path: string; story: Story }[] = [
    { path: "page1.lead", story: edition.page1.lead },
    { path: "page1.briefs.0", story: edition.page1.briefs[0] },
    { path: "page1.briefs.1", story: edition.page1.briefs[1] },
    ...edition.page2.inbox.map((s, i) => ({ path: `page2.inbox.${i}`, story: s })),
    ...edition.page3.feeds.map((s, i) => ({ path: `page3.feeds.${i}`, story: s })),
    { path: "page4.deepDive", story: edition.page4.deepDive },
    ...edition.page4.worthWatching.map((s, i) => ({ path: `page4.worthWatching.${i}`, story: s })),
  ];

  const results = await Promise.all(allStories.map((s) => factCheckStory(s.story, itemsById)));

  // Audit trail: WHAT changed, not just how many — so a high revision rate
  // can actually be inspected instead of just trusted as a number.
  const revisions: FactCheckRevision[] = [];
  results.forEach((r, i) => {
    if (r.revised && r.before !== undefined) {
      revisions.push({ path: allStories[i].path, headline: allStories[i].story.headline, before: r.before, after: r.story.body });
    }
  });

  const byPath = new Map(allStories.map((s, i) => [s.path, results[i].story]));
  const revised: Edition = {
    ...edition,
    page1: { lead: byPath.get("page1.lead")!, briefs: [byPath.get("page1.briefs.0")!, byPath.get("page1.briefs.1")!] },
    page2: { inbox: edition.page2.inbox.map((_, i) => byPath.get(`page2.inbox.${i}`)!) },
    page3: { feeds: edition.page3.feeds.map((_, i) => byPath.get(`page3.feeds.${i}`)!) },
    page4: {
      deepDive: byPath.get("page4.deepDive")!,
      worthWatching: edition.page4.worthWatching.map((_, i) => byPath.get(`page4.worthWatching.${i}`)!),
      funFact: edition.page4.funFact,
    },
  };

  return { edition: revised, stats: { totalStories: allStories.length, revisedStories: revisions.length }, revisions };
}

// --- Orchestrator ---

export async function buildAIEdition(
  reader: Reader,
  items: SourceItem[],
  date?: string
): Promise<{ edition: Edition; factCheckStats: FactCheckStats; factCheckRevisions: FactCheckRevision[] }> {
  const resolvedDate = date ?? new Date().toISOString().slice(0, 10);
  const selected = await selectItems(reader, items);
  const written = await writeEdition(reader, selected, resolvedDate);
  const itemsById = new Map(items.map((i) => [i.id, i]));
  const { edition, stats, revisions } = await factCheckEdition(written, itemsById);
  return { edition, factCheckStats: stats, factCheckRevisions: revisions };
}
