import type { Reader, SourceItem } from "../../types/index.js";
import type { ApiCallUsage } from "../../lib/usage.js";
import { keywordsFrom, matchesAny, truncateWords } from "../../lib/text.js";
import { client, EditorialStageError, MODEL_HAIKU, toolInput, usageFrom, wordCount } from "./shared.js";

// Stage 1 — select. Cheap (Haiku) narrowing of the night's pool to the items
// most relevant to this reader, ranked. Skip topics and contentless items are
// removed in code first. When the pool is already small enough for the
// writer, the call is skipped entirely (no cost, one less failure point).

export const MAX_ITEMS_FOR_WRITER = 70;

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
    `Pick up to ${MAX_ITEMS_FOR_WRITER} item IDs, most relevant first:`,
    ``,
    ...candidates.map((i) => `[${i.id}] (${i.source}${i.source === "x" ? ` ${i.author}` : i.publication ? ` · ${i.publication}` : ""}) ${i.title ?? ""}\n${truncateWords(i.text, 60)}`),
  ].join("\n");

  const response = await client().messages.create({
    model: MODEL_HAIKU,
    max_tokens: 2048,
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
  return { selected, usage };
}
