import type { Reader, SourceItem } from "../../types/index.js";
import type { ApiCallUsage } from "../../lib/usage.js";
import { keywordsFrom, matchesAny, truncateWords } from "../../lib/text.js";
import { client, EditorialStageError, MODEL_HAIKU, toolInput, usageFrom, wordCount } from "./shared.js";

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

const SELECT_SYSTEM = `You are the selection editor for a personalized print newspaper for people in tech. From a pool of candidate items (posts from X accounts the reader follows, and articles from sites they read), pick the items most relevant and substantial for THIS reader, ranked most relevant first. Keep a healthy mix: include the reader's X posts that carry real news or insight, and web articles. Never pick items about the reader's skip topics. Call the select_items tool with your answer.`;

export function candidatesFor(reader: Reader, items: SourceItem[]): SourceItem[] {
  const skip = keywordsFrom(reader.topicsToSkip);
  return items.filter((i) => !matchesAny(`${i.title ?? ""} ${i.text}`, skip) && (wordCount(i.text) >= 5 || Boolean(i.title?.trim())));
}

export async function selectItems(reader: Reader, candidates: SourceItem[]): Promise<{ selected: SourceItem[]; usage?: ApiCallUsage }> {
  if (candidates.length <= MAX_ITEMS_FOR_WRITER) return { selected: candidates };

  const userText = [
    `Reader: ${reader.name}`,
    `Interests: ${reader.interests.join(", ")}`,
    `Topics to skip: ${reader.topicsToSkip.join(", ")}`,
    ``,
    `Rank the ${MAX_ITEMS_FOR_WRITER} most relevant items — return exactly ${MAX_ITEMS_FOR_WRITER} IDs, most relevant first. The paper needs this many to fill four pages without repeating a story:`,
    ``,
    ...candidates.map((i) => `[${i.id}] (${i.source}${i.source === "x" ? ` ${i.author}` : i.publication ? ` · ${i.publication}` : ""}) ${i.title ?? ""}\n${truncateWords(i.text, 60)}`),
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

  const byId = new Map(candidates.map((i) => [i.id, i]));
  const seen = new Set<string>();
  const selected = input.selectedItemIds
    .filter((id) => !seen.has(id) && seen.add(id))
    .map((id) => byId.get(id))
    .filter((i): i is SourceItem => Boolean(i))
    .slice(0, MAX_ITEMS_FOR_WRITER);
  if (selected.length === 0) throw new EditorialStageError("select: no valid item IDs returned", [usage]);
  // Top up to the cap from the rest of the pool, so a short answer can't starve the writer.
  const topUp = candidates.filter((i) => !seen.has(i.id)).slice(0, MAX_ITEMS_FOR_WRITER - selected.length);
  if (topUp.length) console.warn(`select: Haiku returned ${selected.length} of ${MAX_ITEMS_FOR_WRITER} items — topped up with ${topUp.length} from the pool`);
  return { selected: [...selected, ...topUp], usage };
}
