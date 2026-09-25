import Anthropic from "@anthropic-ai/sdk";
import { mkdir, writeFile } from "node:fs/promises";
import type { Edition, FactCheckStats, Reader, SourceItem, Story } from "../types/index.js";
import { keywordsFrom, matchesAny, truncateWords } from "../lib/text.js";
import { countWords, WORD_BUDGETS } from "../lib/wordBudgets.js";
import type { ApiCallUsage } from "../lib/usage.js";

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

// Model IDs verified against the claude-api skill's authoritative pricing
// table (2026-06-24), not assumed: bare current IDs, no date suffix. The
// prior version of this file used "claude-haiku-4-5-20251001" — it worked
// (evidently a valid alias) but isn't the documented current ID.
const MODEL_HAIKU = "claude-haiku-4-5";
// Stage 1.5 test (2026-09-24): temporarily swapped the write stage from
// claude-sonnet-5 to claude-opus-5 to measure the real effect on
// fact-check-removal-rate. ~2.5x the per-token cost of Sonnet 5 (verified
// via claude-api skill pricing table) — a single write call went from
// ~$0.05 to an estimated ~$0.13. Revert to claude-sonnet-5 if the revision
// rate doesn't improve enough to justify the cost.
const MODEL_WRITE = "claude-opus-5";

let _client: Anthropic | undefined;
function client(): Anthropic {
  // Lazy init: ANTHROPIC_API_KEY is loaded from .env at CLI startup (run.ts),
  // which happens after this module's imports are evaluated but before any
  // function in this file actually runs — module-scope instantiation would
  // read the env var too early and fail.
  if (!_client) _client = new Anthropic();
  return _client;
}

function usageFrom(stage: string, model: string, response: Anthropic.Message): ApiCallUsage {
  return {
    stage,
    model,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
    cacheCreationInputTokens: response.usage.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: response.usage.cache_read_input_tokens ?? 0,
  };
}

// A real run confirmed this matters: a story missing sourceIds made
// writeEdition throw during validation, AFTER the Sonnet call had already
// succeeded and been billed — and the usage for that already-paid-for call
// was silently discarded because it was never returned before the throw.
// Every throw point below now captures usage first, then throws this error
// carrying whatever usage was collected so far, so pipeline.ts can still
// report real spend even when the edition itself falls back.
export class EditorialStageError extends Error {
  partialUsage: ApiCallUsage[];
  constructor(message: string, partialUsage: ApiCallUsage[]) {
    super(message);
    this.name = "EditorialStageError";
    this.partialUsage = partialUsage;
  }
}

function itemSummaryForSelection(item: SourceItem): string {
  return `[${item.id}] (${item.source}, by ${item.author}, ${item.publishedAt.slice(0, 10)}) ${item.title ?? ""}\n${truncateWords(item.text, 150)}`;
}

function itemFullForWriting(item: SourceItem): string {
  return `[${item.id}] source=${item.source} author=${item.author} title="${item.title ?? ""}"\n${item.text}`;
}

// Solution #2 (same evidence: the "Print Media's Comeback Story" case,
// twice — a bare email forward with essentially no article body still got
// a fully invented interpretive claim from the write stage). Rather than
// ask the model nicely not to embellish a near-empty source, remove the
// opportunity entirely: detect thin sources in code and build their story
// deterministically, the same way the Stage 1 mock stage does, instead of
// letting the LLM write freely about content that barely exists. Originally
// scoped to source=email only, since that's the concrete case that broke —
// extended to source=x when X ingestion was added, since posts are
// routinely well under this threshold by construction (280 chars is ~45-50
// words at most, often far less), making the exact same fabrication risk
// the norm rather than the exception for this source.
const MIN_WORDS_FOR_LLM_WRITE = 25;

function isThinSource(item: SourceItem): boolean {
  return (item.source === "email" || item.source === "x") && countWords(item.text) < MIN_WORDS_FOR_LLM_WRITE;
}

function buildThinItemStory(item: SourceItem): Story {
  const note = item.text.trim();
  if (item.source === "x") {
    return {
      section: "From X",
      headline: item.title && item.title.trim() !== "" ? item.title : `${item.author}: recent post`,
      dek: undefined,
      body:
        note.length > 0
          ? `${item.author} posted: "${note}" No further detail was available from the source.`
          : `${item.author} posted, but no further detail was available from the source.`,
      sourceIds: [item.id],
    };
  }
  return {
    section: "From Your Inbox",
    headline: item.title && item.title.trim() !== "" ? item.title : `${item.author}: forwarded note`,
    dek: undefined,
    body:
      note.length > 0
        ? `You forwarded this along: "${note}" No further detail was available from the source.`
        : `You forwarded this — no further detail was available from the source.`,
    sourceIds: [item.id],
  };
}

// Solution #1 (fixing the 38%->42%->45% revision-rate trend structurally,
// not just with more prose instructions): every slot except deepDive can
// now only ever cite ONE source. This makes "invent a connection between
// two separate source items" — the failure mode the audit trail showed
// repeatedly, most visibly in the lead story's "together, these stories
// capture..." — impossible for those slots, not just discouraged. There is
// nothing to connect if there's only one source. Prose instructions alone
// (the previous attempt) didn't move the measured rate; this constrains
// the schema itself instead.
// minItems/maxItems removed from every array below (2026-09-24): Anthropic's
// strict mode (tools[].strict) rejects them outright — "For 'array' type,
// property 'maxItems' is not supported" — a real 400 hit on the first strict
// run. Strict mode's real guarantee is required-key presence + no unexpected
// properties + correct types, NOT array length bounds. The single-source-
// per-story rule (the fix that took revision rate 43%->7%) and the exact-2-
// briefs / max-N-per-section rules now live in validateEdition below instead
// — code-level enforcement, same as before strict mode existed, just for a
// different reason (the API can't express these constraints under strict).
const SINGLE_SOURCE_STORY_SCHEMA = {
  type: "object" as const,
  properties: {
    section: { type: "string" },
    headline: { type: "string" },
    dek: { type: "string" },
    body: { type: "string" },
    sourceIds: { type: "array", items: { type: "string" } },
  },
  required: ["section", "headline", "body", "sourceIds"],
  additionalProperties: false,
};

// deepDive is the one place synthesis across multiple sources is the
// actual point — allowed up to 6, enforced in validateEdition (see note above).
const MULTI_SOURCE_STORY_SCHEMA = {
  type: "object" as const,
  properties: {
    section: { type: "string" },
    headline: { type: "string" },
    dek: { type: "string" },
    body: { type: "string" },
    sourceIds: { type: "array", items: { type: "string" } },
  },
  required: ["section", "headline", "body", "sourceIds"],
  additionalProperties: false,
};

// --- Stage 1: Select ---
// System prompt here is already fully generic (no reader-specific text),
// so it's a stable, shareable cache prefix across every reader — correct
// as-is, unlike writeEdition below (fixed in this pass).

const SELECT_SYSTEM = `You are the selection editor for a personalized print newspaper. Given a reader's profile and a pool of candidate items (emails they forwarded, RSS articles, YouTube videos), pick the items most relevant to THIS reader. Prefer variety across sources. Never pick anything related to the reader's skip topics — those have already been filtered, but double-check. Call the select_items tool with your answer, nothing else.`;

async function selectItems(
  reader: Reader,
  items: SourceItem[]
): Promise<{ selected: SourceItem[]; usage: ApiCallUsage }> {
  const skipKeywords = keywordsFrom(reader.topicsToSkip);
  const candidates = items.filter(
    (item) => !matchesAny(`${item.title ?? ""} ${item.text}`, skipKeywords)
  );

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
    system: [{ type: "text", text: SELECT_SYSTEM, cache_control: { type: "ephemeral" } }],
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

  // Capture usage as soon as we have a response — before anything that
  // could throw — so a real, already-billed call is never silently lost.
  const usage = usageFrom("select", MODEL_HAIKU, response);

  if (response.stop_reason !== "tool_use") {
    throw new EditorialStageError(`selectItems: unexpected stop_reason "${response.stop_reason}"`, [usage]);
  }
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") throw new EditorialStageError("selectItems: no tool_use block in response", [usage]);

  const input = toolUse.input as { selectedItemIds: string[] };
  const byId = new Map(candidates.map((i) => [i.id, i]));
  const selected = input.selectedItemIds.map((id) => byId.get(id)).filter((i): i is SourceItem => Boolean(i));

  if (selected.length === 0) throw new EditorialStageError("selectItems: model selected zero valid item IDs", [usage]);
  return { selected, usage };
}

// --- Stage 2: Write ---
//
// System prompt is now reader-agnostic (name/tone moved to the per-request
// user message) so the cached prefix is identical across every reader,
// matching the brief's caching design ("Editor's Brief... identical for all
// readers... reader's items after it"). The prior version embedded
// reader.name/reader.tone directly in the cached system text, which meant
// every reader would have gotten a DIFFERENT cache entry — no cross-reader
// cache sharing at all. Only matters once there's more than one reader
// (Stage 2), but it was a real latent bug, not just a style nit.
//
// Rules 4 and 5 below were added after reading two runs' worth of
// fact-check audit trails (data/output/*-factcheck-audit.json): the model
// reliably (a) implied connections between separate source items that no
// single source stated, and (b) invented substantive content when a source
// was thin (e.g. a bare email forward with no article body). Both were
// concrete, repeated, named failure modes — not a guess at what might help.

const WRITE_SYSTEM = `You are the writer for a personalized print newspaper. You will be given a reader's name and tone, plus selected source items, and must fill an exact 4-page schema.

Rules:
1. Every fact in every story MUST come from the provided source text. Never invent facts, numbers, quotes, or events not present in the sources. If a source is thin, write a shorter story rather than padding with invented detail.
2. Every story except the deep dive cites EXACTLY ONE source item — the schema enforces this (sourceIds has exactly 1 entry for every slot except deepDive). Do not try to combine multiple source items into one story anywhere except the deep dive.
3. Word budgets (soft targets, stay close): lead ~${WORD_BUDGETS.lead}w, each brief ~${WORD_BUDGETS.brief}w, each inbox item ~${WORD_BUDGETS.inboxItem}w, each feed item ~${WORD_BUDGETS.feedItem}w, deep dive ~${WORD_BUDGETS.deepDive}w.
4. The deep dive is the ONLY story that may cite and synthesize multiple source items. Even there: present each item's own content together, but do NOT state or imply a causal, temporal, or thematic connection between two of them (e.g. "just as X happens, Y also happens", "this comes right as Z") unless a SINGLE one of those source items explicitly states that connection itself. Treat each source item as independent unless its own text says otherwise.
5. If a source item's text is short, vague, or has little real content (for example: a forwarded email with no article body, just a one-line note), write a SHORT, HONEST item that states only what is literally known. Do not invent interpretive claims, "trend" framing, or narrative substance beyond what the text actually contains. A two-sentence honest item is correct; a padded paragraph of invented insight is not.
6. Prefer putting items with source=email into page2 (inbox), source=rss/youtube/x into page3 (feeds), and a source=youtube item into worthWatching if one fits well — but use editorial judgment on final placement and importance, not a rigid rule.
7. page1.briefs: EXACTLY 2 stories, no more and no fewer. page2.inbox: up to 5 stories. page3.feeds: up to 6 stories. page4.worthWatching: up to 2 short items.
8. funFact: one short interesting line unrelated to the main stories, but it must ALSO be grounded in one of the provided sources — do not invent it either.
9. Write real headlines and original prose, not copied source text verbatim.

Call the write_edition tool with the complete result, nothing else.`;

async function writeEdition(
  reader: Reader,
  selected: SourceItem[],
  date: string
): Promise<{ edition: Edition; usage: ApiCallUsage }> {
  const userText = [
    `Reader name: ${reader.name}`,
    `Newspaper title: "The ${reader.name.split(" ")[0]} Daily"`,
    `Reader tone: ${reader.tone}`,
    `Reader interests: ${reader.interests.join(", ")}`,
    `Selected source items:`,
    ``,
    ...selected.map(itemFullForWriting),
  ].join("\n\n");

  const response = await client().messages.create({
    model: MODEL_WRITE,
    // A full 4-page edition (~17 stories: headlines, deks, bodies up to
    // brief=450w, plus JSON structure) ran out of room at 4096 on the first
    // real attempt (stop_reason: "max_tokens", response cut off mid-JSON).
    // max_tokens is a ceiling, not a cost — raising it doesn't charge for
    // tokens the model doesn't actually generate. Raised further (8192 ->
    // 16000) for the 2026-09-24 Opus 5 test: Opus 5 runs extended thinking
    // on by default (unlike Sonnet 5's lighter default), and thinking
    // tokens count against this same ceiling — 8192 risked repeating the
    // exact truncation bug this comment already documents.
    max_tokens: 16000,
    system: [{ type: "text", text: WRITE_SYSTEM, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: userText }],
    tools: [
      {
        name: "write_edition",
        description: "Return the complete written edition",
        // strict: true (2026-09-24, after a real R002 run): forced tool_choice
        // guarantees a tool call happens but NOT that nested constraints are
        // honored — a real run returned page1.lead with an empty sourceIds
        // array, caught by validateStory and correctly sent to fallback, but
        // ideally shouldn't happen at all. strict mode makes the API enforce
        // required keys + exact properties (additionalProperties:false at
        // every object level below) — array-length bounds (exactly 2 briefs,
        // max 5 inbox, etc.) aren't expressible under strict (see the
        // schema-definition comment above) and are checked in validateEdition
        // instead, same as they effectively were via minItems/maxItems before.
        strict: true,
        input_schema: {
          type: "object",
          properties: {
            page1: {
              type: "object",
              properties: {
                lead: SINGLE_SOURCE_STORY_SCHEMA,
                briefs: { type: "array", items: SINGLE_SOURCE_STORY_SCHEMA },
              },
              required: ["lead", "briefs"],
              additionalProperties: false,
            },
            page2: {
              type: "object",
              properties: { inbox: { type: "array", items: SINGLE_SOURCE_STORY_SCHEMA } },
              required: ["inbox"],
              additionalProperties: false,
            },
            page3: {
              type: "object",
              properties: { feeds: { type: "array", items: SINGLE_SOURCE_STORY_SCHEMA } },
              required: ["feeds"],
              additionalProperties: false,
            },
            page4: {
              type: "object",
              properties: {
                deepDive: MULTI_SOURCE_STORY_SCHEMA,
                worthWatching: { type: "array", items: SINGLE_SOURCE_STORY_SCHEMA },
                funFact: { type: "string" },
              },
              required: ["deepDive", "worthWatching"], // funFact is nice-to-have; validateEdition defaults it if missing
              additionalProperties: false,
            },
          },
          required: ["page1", "page2", "page3", "page4"],
          additionalProperties: false,
        },
      },
    ],
    tool_choice: { type: "tool", name: "write_edition" },
  });

  // Same fix as selectItems: capture usage before anything that could throw.
  // This is the exact case a real run hit — validateEdition threw on a
  // missing sourceIds field, and this already-billed Sonnet call's usage
  // was silently lost because it was computed inline in the old return
  // statement, after validateEdition (which never got to run).
  const usage = usageFrom("write", MODEL_WRITE, response);

  if (response.stop_reason !== "tool_use") {
    throw new EditorialStageError(`writeEdition: unexpected stop_reason "${response.stop_reason}"`, [usage]);
  }
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") throw new EditorialStageError("writeEdition: no tool_use block in response", [usage]);

  const draft = toolUse.input as Omit<Edition, "readerCode" | "date" | "isFallback">;
  const edition: Edition = { ...draft, readerCode: reader.readerCode, date, isFallback: false };
  try {
    return { edition: validateEdition(edition), usage };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Diagnostic-only (2026-09-24, after R002 hit the exact same violation
    // twice in a row): validateEdition's error message says WHAT was wrong
    // ("3 briefs, got 3") but the invalid draft itself was otherwise
    // discarded, so there was no way to see WHY. Persist it so a repeat
    // failure is actually inspectable instead of just re-guessed at.
    try {
      await mkdir("data/output", { recursive: true });
      await writeFile(
        `data/output/${date}-${reader.readerCode}-DEBUG-invalid-write.json`,
        JSON.stringify({ validationError: message, draft }, null, 2),
        "utf-8"
      );
    } catch {
      // best-effort only — never let debug capture itself break the fallback path
    }
    throw new EditorialStageError(message, [usage]);
  }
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
// sourceCountRange defaults to exactly-1 (every slot except deepDive).
// This used to be enforced by the tool schema's minItems/maxItems on
// sourceIds; strict mode (2026-09-24) doesn't support those keywords on
// arrays, so the exact-count check — including the single-source-per-story
// rule that took revision rate from 43% to 7% — now lives here instead.
function validateStory(story: Story | undefined, path: string, sourceCountRange: [number, number] = [1, 1]): void {
  if (!story) throw new Error(`writeEdition: missing story at ${path}`);
  if (!story.headline || story.headline.trim() === "") throw new Error(`writeEdition: empty/missing headline at ${path}`);
  if (!story.body || story.body.trim() === "") throw new Error(`writeEdition: empty/missing body at ${path}`);
  const [min, max] = sourceCountRange;
  const count = Array.isArray(story.sourceIds) ? story.sourceIds.length : 0;
  if (count < min || count > max) {
    const expected = min === max ? `exactly ${min}` : `${min}-${max}`;
    throw new Error(`writeEdition: sourceIds at ${path} must have ${expected} item(s), got ${count}`);
  }
}

// Array-length caps (inbox<=5, feeds<=6, worthWatching<=2, briefs===2) were
// also previously schema-enforced (maxItems) and are now checked here for
// the same strict-mode reason as validateStory's sourceCountRange above.
function validateEdition(edition: Edition): Edition {
  validateStory(edition.page1?.lead, "page1.lead");
  if (!Array.isArray(edition.page1?.briefs) || edition.page1.briefs.length !== 2) {
    throw new Error(`writeEdition: page1.briefs must have exactly 2 items, got ${edition.page1?.briefs?.length}`);
  }
  edition.page1.briefs.forEach((s, i) => validateStory(s, `page1.briefs.${i}`));
  if (!Array.isArray(edition.page2?.inbox)) throw new Error("writeEdition: page2.inbox missing");
  if (edition.page2.inbox.length > 5) throw new Error(`writeEdition: page2.inbox has ${edition.page2.inbox.length} items, max 5`);
  edition.page2.inbox.forEach((s, i) => validateStory(s, `page2.inbox.${i}`));
  if (!Array.isArray(edition.page3?.feeds)) throw new Error("writeEdition: page3.feeds missing");
  if (edition.page3.feeds.length > 6) throw new Error(`writeEdition: page3.feeds has ${edition.page3.feeds.length} items, max 6`);
  edition.page3.feeds.forEach((s, i) => validateStory(s, `page3.feeds.${i}`));
  validateStory(edition.page4?.deepDive, "page4.deepDive", [1, 6]);
  if (!Array.isArray(edition.page4?.worthWatching)) throw new Error("writeEdition: page4.worthWatching missing");
  if (edition.page4.worthWatching.length > 2) throw new Error(`writeEdition: page4.worthWatching has ${edition.page4.worthWatching.length} items, max 2`);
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

const FACTCHECK_SYSTEM = `You are a fact-checker. Given a written story and its cited source text, verify every claim in the story is supported by the source. If everything is supported, return the body unchanged. If anything is unsupported (invented facts, numbers, quotes not in the source), return a revised body with those parts removed or softened to only what's supported. Call the fact_check tool, nothing else.`;

async function factCheckStory(
  story: Story,
  itemsById: Map<string, SourceItem>
): Promise<{ story: Story; revised: boolean; before?: string; usage?: ApiCallUsage }> {
  const sources = story.sourceIds.map((id) => itemsById.get(id)).filter((i): i is SourceItem => Boolean(i));
  if (sources.length === 0) return { story, revised: false }; // nothing to check against, no API call made

  // Stress-test finding (2026-09-24, reader R001): this used to pass only
  // s.text, while writeEdition's itemFullForWriting() gives the writer
  // title+author+text. BBC World News RSS items in particular pack real,
  // sourced facts into the title with a terse one-line body (e.g. a title
  // literally "...unveils $2.45bn Gaza recovery plan" next to a body that
  // never repeats the figure) — fact-check, blind to the title, flagged and
  // stripped facts the writer had correctly and accurately used. Reusing
  // itemFullForWriting here guarantees fact-check sees exactly what the
  // writer saw, closing that information gap structurally.
  const userText = [
    `Story headline: ${story.headline}`,
    `Story body: ${story.body}`,
    ``,
    `Cited source text:`,
    ...sources.map((s) => itemFullForWriting(s)),
  ].join("\n");

  const response = await client().messages.create({
    model: MODEL_HAIKU,
    max_tokens: 1024,
    system: [{ type: "text", text: FACTCHECK_SYSTEM, cache_control: { type: "ephemeral" } }],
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

  const usage = usageFrom("factcheck", MODEL_HAIKU, response); // capture before any throw, same fix as select/write

  if (response.stop_reason !== "tool_use") {
    throw new EditorialStageError(`factCheckStory: unexpected stop_reason "${response.stop_reason}"`, [usage]);
  }
  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") throw new EditorialStageError("factCheckStory: no tool_use block in response", [usage]);

  const result = toolUse.input as { fullySupported: boolean; revisedBody: string };
  if (result.fullySupported) return { story, revised: false, usage };
  return { story: { ...story, body: result.revisedBody }, revised: true, before: story.body, usage };
}

async function factCheckEdition(
  edition: Edition,
  itemsById: Map<string, SourceItem>
): Promise<{ edition: Edition; stats: FactCheckStats; revisions: FactCheckRevision[]; usage: ApiCallUsage[] }> {
  const allStories: { path: string; story: Story }[] = [
    { path: "page1.lead", story: edition.page1.lead },
    { path: "page1.briefs.0", story: edition.page1.briefs[0] },
    { path: "page1.briefs.1", story: edition.page1.briefs[1] },
    ...edition.page2.inbox.map((s, i) => ({ path: `page2.inbox.${i}`, story: s })),
    ...edition.page3.feeds.map((s, i) => ({ path: `page3.feeds.${i}`, story: s })),
    { path: "page4.deepDive", story: edition.page4.deepDive },
    ...edition.page4.worthWatching.map((s, i) => ({ path: `page4.worthWatching.${i}`, story: s })),
  ];

  // allSettled (not all): one story's fact-check call failing must not
  // discard the whole edition (and the write stage's real, already-billed
  // cost with it) — fall back to that single story's unrevised original
  // instead, same "no reader skipped" philosophy applied at sub-stage level.
  const settled = await Promise.allSettled(allStories.map((s) => factCheckStory(s.story, itemsById)));

  // Audit trail: WHAT changed, not just how many — so a high revision rate
  // can actually be inspected instead of just trusted as a number.
  const revisions: FactCheckRevision[] = [];
  const usage: ApiCallUsage[] = [];
  const resultStories: Story[] = settled.map((s, i) => {
    if (s.status === "rejected") {
      const err = s.reason;
      if (err instanceof EditorialStageError) usage.push(...err.partialUsage.map((u) => ({ ...u, stage: `factcheck:${allStories[i].path}` })));
      console.warn(`factCheckEdition: fact-check failed for ${allStories[i].path} (${String(err)}) — keeping the unrevised original`);
      return allStories[i].story;
    }
    const r = s.value;
    if (r.usage) usage.push({ ...r.usage, stage: `factcheck:${allStories[i].path}` });
    if (r.revised && r.before !== undefined) {
      revisions.push({ path: allStories[i].path, headline: allStories[i].story.headline, before: r.before, after: r.story.body });
    }
    return r.story;
  });
  const byPath = new Map(allStories.map((s, i) => [s.path, resultStories[i]]));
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

  return { edition: revised, stats: { totalStories: allStories.length, revisedStories: revisions.length }, revisions, usage };
}

// --- Orchestrator ---

export async function buildAIEdition(
  reader: Reader,
  items: SourceItem[],
  date?: string
): Promise<{
  edition: Edition;
  factCheckStats: FactCheckStats;
  factCheckRevisions: FactCheckRevision[];
  usage: ApiCallUsage[];
}> {
  const resolvedDate = date ?? new Date().toISOString().slice(0, 10);
  const usageAcc: ApiCallUsage[] = [];
  try {
    const { selected, usage: selectUsage } = await selectItems(reader, items);
    usageAcc.push(selectUsage);

    // Solution #2: pull thin email/X items out before the LLM ever sees them
    // as writing material — it can't invent content for something it never
    // gets asked to write about.
    const thinItems = selected.filter(isThinSource);
    const richItems = selected.filter((i) => !thinItems.includes(i));

    const { edition: llmWritten, usage: writeUsage } = await writeEdition(reader, richItems, resolvedDate);
    usageAcc.push(writeUsage);

    // Merge the deterministic thin-item stories in, ahead of the LLM-written
    // ones (guaranteed-accurate content takes priority over the slot caps),
    // before fact-check runs on the combined edition. Email forwards go to
    // page2.inbox (personal), X posts to page3.feeds (matches WRITE_SYSTEM
    // rule 6's placement for rich X items too — kept consistent so a thin
    // X post doesn't land in a visually different section than a rich one).
    const thinEmailStories = thinItems.filter((i) => i.source === "email").map(buildThinItemStory);
    const thinXStories = thinItems.filter((i) => i.source === "x").map(buildThinItemStory);
    const written: Edition = {
      ...llmWritten,
      page2: { inbox: [...thinEmailStories, ...llmWritten.page2.inbox].slice(0, 5) },
      page3: { feeds: [...thinXStories, ...llmWritten.page3.feeds].slice(0, 6) },
    };

    const itemsById = new Map(items.map((i) => [i.id, i]));
    // factCheckEdition never throws (Promise.allSettled internally) — its
    // usage is already complete regardless of individual story failures.
    const { edition, stats, revisions, usage: factCheckUsage } = await factCheckEdition(written, itemsById);
    usageAcc.push(...factCheckUsage);
    return { edition, factCheckStats: stats, factCheckRevisions: revisions, usage: usageAcc };
  } catch (err) {
    // selectItems/writeEdition throw EditorialStageError carrying the usage
    // from their OWN (failed) call — merge it with whatever earlier stages
    // already succeeded and billed, so nothing gets silently lost.
    if (err instanceof EditorialStageError) usageAcc.push(...err.partialUsage);
    const message = err instanceof Error ? err.message : String(err);
    throw new EditorialStageError(message, usageAcc);
  }
}
