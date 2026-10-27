import Anthropic from "@anthropic-ai/sdk";
import type { SourceItem } from "../../types/index.js";
import type { ApiCallUsage } from "../../lib/usage.js";
import { signalsFor } from "../../lib/weekRank.js";
import { splitSentences } from "../../lib/sentences.js";

// Shared by the AI editorial stage for the Atomik News layout.

// Model IDs verified against the claude-api skill (bare current IDs). Opus 5
// writes (it took the fact-check revision rate from ~43% to ~7% vs Sonnet 5);
// Haiku 4.5 selects and fact-checks.
export const MODEL_HAIKU = "claude-haiku-4-5";
export const MODEL_WRITE = "claude-opus-5";
// Fact-checks the long pieces (front lead, page leads, deep dive). Haiku missed
// a cross-source insertion and a misattribution in them on the third paid run
// (2026-09-26); the user chose Sonnet 5 for these ~4 calls per paper.
export const MODEL_CHECK_LONG = "claude-sonnet-5";

let _client: Anthropic | undefined;
export function client(): Anthropic {
  // Lazy: ANTHROPIC_API_KEY is loaded from .env at CLI startup, after imports.
  // Readers are built in parallel (run.ts), so rate limits (429) and overload
  // (529) are expected now and then: the SDK waits as the API asks (retry-after)
  // and tries again, up to this many times, before a stage fails.
  if (!_client) _client = new Anthropic({ maxRetries: 8 });
  return _client;
}

export function usageFrom(stage: string, model: string, response: Anthropic.Message): ApiCallUsage {
  return {
    stage,
    model,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
    cacheCreationInputTokens: response.usage.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: response.usage.cache_read_input_tokens ?? 0,
    ...(response.usage.server_tool_use?.web_search_requests ? { webSearches: response.usage.server_tool_use.web_search_requests } : {}),
  };
}

// Carries the usage of calls that were already billed when a stage fails,
// so a failed paper still reports its real cost.
// `debug` holds the drafts and guard logs at the point of failure, so a
// failed (already paid-for) paper can be diagnosed without paying again.
export class EditorialStageError extends Error {
  partialUsage: ApiCallUsage[];
  debug?: unknown;
  constructor(message: string, partialUsage: ApiCallUsage[], debug?: unknown) {
    super(message);
    this.name = "EditorialStageError";
    this.partialUsage = partialUsage;
    this.debug = debug;
  }
}

// The one tool_use block of a forced tool call, after checking why the model
// stopped: a refusal can cut a tool call off mid-input, and a max_tokens stop
// can leave a truncated input that still parses (claude-api skill guidance).
export function toolInput<T>(response: Anthropic.Message, stage: string, usage: ApiCallUsage[]): T {
  if (response.stop_reason === "refusal") throw new EditorialStageError(`${stage}: the model refused`, usage);
  if (response.stop_reason === "max_tokens") throw new EditorialStageError(`${stage}: output hit max_tokens (tool input would be truncated)`, usage);
  if (response.stop_reason !== "tool_use") throw new EditorialStageError(`${stage}: unexpected stop_reason "${response.stop_reason}"`, usage);
  const block = response.content.find((b) => b.type === "tool_use");
  if (!block || block.type !== "tool_use") throw new EditorialStageError(`${stage}: no tool_use block`, usage);
  return block.input as T;
}

// How a source item is shown to the models — the writer and the fact-checker
// see exactly the same text (a past bug: fact-check saw less than the writer).
// What the models see of an item's body. A normal article is well under 500
// words; the fourth paid run (2026-09-26) got a 14,179-word podcast transcript
// in The Verge's feed, which tripled the writer's input. Past this cap the text
// is cut at a sentence end and marked, so nothing is quoted from a cut-off.
export const MAX_ITEM_WORDS = 1200;
export function textForModel(item: SourceItem): string {
  const words = item.text.split(/\s+/).filter(Boolean);
  if (words.length <= MAX_ITEM_WORDS) return item.text;
  const head = words.slice(0, MAX_ITEM_WORDS).join(" ");
  const cut = sentences(head);
  const whole = cut.length > 1 ? cut.slice(0, -1).join(" ") : head;
  return `${whole} [text cut here — the full piece is ${words.length.toLocaleString("en-US")} words]`;
}

// Below this many words of body text, an item is effectively just a title
// (Hacker News and YouTube feeds carry no article text).
export const TITLE_ONLY_WORDS = 12;

/** For each item in a list the model sees, the other items in it that report
 *  the same story (lib/stories.ts story ids). */
export function storyMates(items: SourceItem[]): (item: SourceItem) => string[] {
  const byStory = new Map<string, string[]>();
  for (const i of items) if (i.storyId) byStory.set(i.storyId, [...(byStory.get(i.storyId) ?? []), i.id]);
  return (item) => (item.storyId ? (byStory.get(item.storyId) ?? []).filter((id) => id !== item.id) : []);
}

export function itemForModel(item: SourceItem, sameStory: readonly string[] = []): string {
  const where = [item.source === "x" ? "X" : item.publication ?? "web", item.author, item.publishedAt.slice(0, 10)].filter(Boolean).join(" · ");
  // Said outright: on the seventh paid run both Opus calls built the deep dive
  // on a bare Hacker News title despite the rule in the prompt.
  const words = wordCount(item.text);
  const titleOnly = words < TITLE_ONLY_WORDS ? " [TITLE ONLY — one-line brief or quick hit only; never a story or a deep-dive source]" : "";
  // Its length, so a lead can be chosen from an item that can fill it (the
  // ninth paid run led the front page with a 44-word item).
  // A print-quality picture was found for it (lib/images.ts, step 2e).
  const photo = item.photo ? " · PHOTO" : "";
  // The week's signals (weekly paper, 2026-10-02): how widely it ran, how widely it was shared.
  const signals = signalsFor(item);
  // The other items reporting the same story (lib/stories.ts), said outright:
  // rules alone didn't stop the writer printing one story twice.
  const mates = sameStory.length ? ` · SAME STORY AS ${sameStory.map((id) => `[${id}]`).join(", ")}` : "";
  return `[${item.id}] (${item.source}) ${where} · ${words} words${photo}${signals ? ` · ${signals}` : ""}${mates}${titleOnly}${item.title ? `\nTitle: ${item.title}` : ""}\n${textForModel(item)}`;
}

// One splitter for the writer's checks and the layout (lib/sentences.ts).
export const sentences = (t: string): string[] => splitSentences(t);
export const wordCount = (t: string): number => t.trim().split(/\s+/).filter(Boolean).length;

// Numbers as written, normalised: "1,200" -> "1200", "$5.4bn" -> "5.4". Used to
// require that every figure printed also appears in the cited source.
export function numbersIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\d+(?:[.,]\d+)*/g)) {
    const raw = m[0];
    // "1,200" is a thousands separator; "5.4" a decimal point.
    const n = /^\d{1,3}(,\d{3})+$/.test(raw) ? raw.replace(/,/g, "") : raw.replace(/,/g, ".");
    out.add(n.replace(/\.0+$/, ""));
  }
  return out;
}

export function unsupportedFigures(written: string, sourceText: string): string[] {
  const available = numbersIn(sourceText);
  return [...numbersIn(written)].filter((n) => !available.has(n));
}

// Text in a script the bundled fonts can't print (anything outside Latin +
// common punctuation/symbols) — e.g. Devanagari in a quoted post. Emoji are
// "Common" script and are stripped separately by the renderer.
export function hasUnprintableScript(text: string): boolean {
  return /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(text);
}

const normQuote = (s: string) =>
  s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[–—]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();

export function isVerbatim(quote: string, sourceText: string): boolean {
  const q = normQuote(quote);
  return q.length > 0 && normQuote(sourceText).includes(q);
}

// Runs async jobs with at most `limit` in flight (Haiku fact-check calls).
export async function mapLimited<T, R>(items: T[], limit: number, fn: (x: T, i: number) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { status: "fulfilled", value: await fn(items[i], i) };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
