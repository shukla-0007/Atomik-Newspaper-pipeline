import type { ApiCallUsage } from "../../lib/usage.js";
import { client, MODEL_HAIKU, numbersIn, sentences, toolInput, usageFrom, wordCount } from "./shared.js";

// A sentence too long for its box (user, 2026-10-25: text ending "…" mid-
// sentence read as half-written). The fit step keeps whole sentences; when a
// story's FIRST sentence alone doesn't fit, it can only cut it at a word. In an
// AI paper, Haiku rewrites just those sentences to the length that fits, using
// only what the sentence already says, and the paper is fitted again. Every
// rewrite is checked in code (no new figure or name, one complete sentence,
// short enough); one that fails keeps the word cut. Well under a cent a paper.

export interface ShortenRequest {
  key: string; // the trimmed block, e.g. "page3.stories.0"
  headline: string;
  sentence: string; // the story's first sentence, as fact-checked
  maxWords: number; // what fitted, cut at a word
  context?: string; // the story's headline and text: names there may be used (R000/R001, 2026-10-26: "Indiana" and "September" were in the headline, not the sentence)
}

const SYSTEM = `You shorten sentences for a printed newspaper. Each sentence below is too long for its space. Rewrite each as ONE complete sentence of at most the given number of words that keeps its main fact. Use only what the original sentence says: drop details rather than add, change or guess anything — no new names, figures, opinions or context, and never end with "…". Call shortened once, with every sentence.`;

/** Why a rewrite can't be printed, or undefined if it can. */
export function rejectShortened(original: string, rewritten: string, maxWords: number, context = ""): string | undefined {
  const t = rewritten.trim();
  if (!t) return "empty";
  if (/…|\.\.\./.test(t)) return "ends in an ellipsis";
  const n = wordCount(t);
  if (n > maxWords) return `${n} words, more than ${maxWords}`;
  if (n < Math.min(4, maxWords)) return "too short to say anything";
  if (sentences(t).length !== 1) return "more than one sentence";
  if (!/[.!?]["”’)]?$/.test(t)) return "not a complete sentence";
  const had = numbersIn(original);
  const newFigures = [...numbersIn(t)].filter((x) => !had.has(x));
  if (newFigures.length) return `figure(s) not in the original: ${newFigures.join(", ")}`;
  // Names and handles: any capitalised word after the first, or an @handle, must already be in the original.
  const words = t.match(/@?[\p{L}\p{N}][\p{L}\p{N}'’.&-]*/gu) ?? [];
  const newNames = words.slice(1).filter((w) => (w.startsWith("@") || /^\p{Lu}/u.test(w)) && !original.includes(w.replace(/[.'’]+$/, "")) && !context.includes(w.replace(/[.'’]+$/, "")));
  if (newNames.length) return `name(s) not in the original: ${newNames.join(", ")}`;
  return undefined;
}

/** The length asked for: a few words under what fits, so a rewrite that runs
 *  a little long still fits (R002's re-run, 2026-10-26: 4 of 13 rewrites came
 *  back 1-4 words over and kept their cut). Up to `maxWords` is accepted. */
export function askedWords(maxWords: number): number {
  return maxWords >= 12 ? maxWords - 3 : Math.max(4, maxWords - 1);
}

export async function shortenSentences(requests: ShortenRequest[]): Promise<{ shortened: Map<string, string>; rejected: { key: string; why: string }[]; usage: ApiCallUsage }> {
  const userText = requests.map((r, i) => `${i + 1}. [at most ${askedWords(r.maxWords)} words] (headline: ${r.headline})\n${r.sentence}`).join("\n\n");
  const response = await client().messages.create({
    model: MODEL_HAIKU,
    max_tokens: 2048,
    system: SYSTEM,
    messages: [{ role: "user", content: userText }],
    tools: [
      {
        name: "shortened",
        description: "Report each shortened sentence, by its number.",
        strict: true,
        input_schema: {
          type: "object",
          properties: {
            sentences: {
              type: "array",
              items: { type: "object", properties: { n: { type: "integer" }, sentence: { type: "string" } }, required: ["n", "sentence"], additionalProperties: false },
            },
          },
          required: ["sentences"],
          additionalProperties: false,
        },
      },
    ],
    tool_choice: { type: "tool", name: "shortened" },
  });
  const usage = usageFrom("shorten", MODEL_HAIKU, response);
  const input = toolInput<{ sentences: { n: number; sentence: string }[] }>(response, "shorten", [usage]);
  const shortened = new Map<string, string>();
  const rejected: { key: string; why: string }[] = [];
  for (const [i, r] of requests.entries()) {
    const answer = input.sentences.find((s) => s.n === i + 1)?.sentence.trim() ?? "";
    const why = rejectShortened(r.sentence, answer, r.maxWords, r.context);
    if (why) rejected.push({ key: r.key, why });
    else shortened.set(r.key, answer);
  }
  return { shortened, rejected, usage };
}
