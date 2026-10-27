import type { SourceItem } from "../../types/index.js";
import type { ApiCallUsage } from "../../lib/usage.js";
import { groupStoriesWithAI, joinStories, type GroupingCall, type StoryGroup, type StoryGroupAnswer } from "../../lib/stories.js";
import type Anthropic from "@anthropic-ai/sdk";
import { isPriced } from "../../lib/usage.js";
import { client, EditorialStageError } from "./shared.js";

// Stage 1b — story groups (2026-10-26, Status item 68; lib/stories.ts). One
// model call per AI paper, right after selection: which of the items the
// paper can print report the same news. It never stops a paper: without it,
// the code's groups (same link, same title) and the word matcher still apply.
// STORY_GROUPING=off skips it.
//
// Sonnet 5.5 (user, 2026-10-27, Status item 69): Haiku 4.5 made 3, then 5,
// clear wrong joins on the four 26 Oct papers (a shared word or company taken
// for the same news), however the instructions were worded.
export const MODEL_GROUP = "claude-sonnet-5-5";

// The items it looks at: the writer's list, plus this many of the next
// candidates. In an AI paper the headline top-up and the release gate add
// one-liners only from these, so everything printed has been grouped (a
// Techmeme line and a TechCrunch line on one acquisition share no link and
// too few words for the word test: the free edition of 2026-10-27).
export const GROUP_EXTRA = 120;

const GROUP_TOOL: Anthropic.Tool = {
  name: "story_groups",
  description: "Return the groups of items that report the same new fact, each with that fact",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      groups: {
        type: "array",
        items: {
          type: "object",
          properties: { fact: { type: "string" }, ids: { type: "array", items: { type: "string" } } },
          required: ["fact", "ids"],
          additionalProperties: false,
        },
      },
    },
    required: ["groups"],
    additionalProperties: false,
  },
};

export const modelGrouping: GroupingCall = async (system, userText) => {
  const response = await client().beta.messages.create({
    model: MODEL_GROUP,
    max_tokens: 16000,
    // A declined request is re-run server-side on Anthropic's recommended
    // fallback model instead of failing (as the picture editor does).
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    // Adaptive thinking (on by default, billed as output); medium depth, as the picture editor.
    output_config: { effort: "medium" },
    system,
    messages: [{ role: "user", content: userText }],
    tools: [GROUP_TOOL],
    // Sonnet 5.5 doesn't accept a forced tool choice: the instructions name the tool, strict keeps its input valid.
    tool_choice: { type: "auto", disable_parallel_tool_use: true },
  });
  const usage: ApiCallUsage = {
    stage: "stories",
    model: isPriced(response.model) ? response.model : MODEL_GROUP,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
    cacheCreationInputTokens: response.usage.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: response.usage.cache_read_input_tokens ?? 0,
  };
  if (response.stop_reason === "refusal") throw new EditorialStageError("stories: the model declined", [usage]);
  if (response.stop_reason === "max_tokens") throw new EditorialStageError("stories: output hit max_tokens", [usage]);
  const call = response.content.find((b) => b.type === "tool_use" && b.name === GROUP_TOOL.name);
  if (!call || call.type !== "tool_use") throw new EditorialStageError(`stories: no story_groups call (stop: ${response.stop_reason})`, [usage]);
  return { answer: call.input as StoryGroupAnswer, usage };
};

export function storyGroupingEnabled(): boolean {
  return process.env.STORY_GROUPING?.trim().toLowerCase() !== "off";
}

/** Groups `toGroup` by the news it reports and joins those stories across all
 *  of the reader's `items` (their own copies). Best effort: a failure is logged
 *  and the paper goes on with the code's groups. */
export async function groupStories(toGroup: SourceItem[], items: SourceItem[], call: GroupingCall = modelGrouping): Promise<{ usage?: ApiCallUsage; groups: StoryGroup[]; merged: number }> {
  try {
    const { groups, usage } = await groupStoriesWithAI(toGroup, call);
    const merged = joinStories(items, groups.map((g) => g.ids));
    return { usage, groups, merged };
  } catch (err) {
    console.warn(`stories: grouping unavailable (${String(err)}) — going on with the code's groups`);
    const partial = err instanceof EditorialStageError ? err.partialUsage[0] : undefined;
    return { usage: partial, groups: [], merged: 0 };
  }
}
