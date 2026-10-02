import type { SourceItem } from "../../types/index.js";
import type { ApiCallUsage } from "../../lib/usage.js";
import type { XProfile } from "../../ingest/x.js";
import { engagementScore } from "../../lib/weekRank.js";
import { truncateWords } from "../../lib/text.js";
import { client, MODEL_HAIKU, toolInput, usageFrom } from "./shared.js";

// A reader's interests from their X (user decision, 2026-10-02: for a reader
// without set interests, the paper "should depend what their X walls look like
// and what they are consuming"). One Haiku call reads their bio, their own
// recent posts and reposts, who they follow (with bios), and the most-engaged
// posts from those accounts this week, and names the topics that run through
// them. The result steers selection and ranking like typed-in interests; it's
// saved with the run so it can be checked. ~1 cent.

export interface DerivedInterests {
  interests: string[]; // 5-8 short topics, most prominent first
  summary: string; // one sentence on what the account posts and follows
}

const PROFILE_SYSTEM = `You build a reader profile for a personalized weekly tech newspaper from the reader's X account. You see their bio, their own recent posts and reposts, the accounts they follow (with bios), and recent posts from those accounts. Name the 5-8 topics this reader most clearly cares about, most prominent first — concrete enough to choose news by (e.g. "AI startups and funding", "product launches and growth marketing", "Indian consumer tech"), never vague ("technology", "news"). Base every topic on what's in front of you; don't guess from a name or location. Then one plain sentence on what the account posts and follows. Call reader_profile once.`;

const MAX_FEED_POSTS = 80;

export async function deriveInterests(profile: XProfile, feed: SourceItem[]): Promise<{ derived: DerivedInterests; usage: ApiCallUsage }> {
  const topFeed = feed
    .filter((i) => i.source === "x")
    .map((i, n) => ({ i, n }))
    .sort((a, b) => engagementScore(b.i) - engagementScore(a.i) || a.n - b.n)
    .slice(0, MAX_FEED_POSTS)
    .map(({ i }) => `- ${i.author}: ${truncateWords(i.text.split("\n")[0], 40)}`);
  const userText = [
    `Reader: @${profile.handle}${profile.name ? ` (${profile.name})` : ""}`,
    `Bio: ${profile.bio ?? "(none)"}`,
    ``,
    `Their own recent posts and reposts (${profile.ownPosts.length}):`,
    ...(profile.ownPosts.length ? profile.ownPosts.map((p) => `- ${truncateWords(p, 50)}`) : ["(none)"]),
    ``,
    `Accounts they follow (${profile.followed.length}):`,
    ...profile.followed.map((f) => `- @${f.username}${f.name ? ` (${f.name})` : ""}${f.bio ? ` — ${truncateWords(f.bio, 25)}` : ""}`),
    ``,
    `This week's most-engaged posts from those accounts (${topFeed.length}):`,
    ...(topFeed.length ? topFeed : ["(none)"]),
  ].join("\n");

  const response = await client().messages.create({
    model: MODEL_HAIKU,
    max_tokens: 1024,
    system: PROFILE_SYSTEM,
    messages: [{ role: "user", content: userText }],
    tools: [
      {
        name: "reader_profile",
        description: "Report the reader's main interests and a one-sentence summary.",
        strict: true,
        input_schema: {
          type: "object",
          properties: {
            interests: { type: "array", items: { type: "string" }, description: "5-8 concrete topics, most prominent first" },
            summary: { type: "string" },
          },
          required: ["interests", "summary"],
          additionalProperties: false,
        },
      },
    ],
    tool_choice: { type: "tool", name: "reader_profile" },
  });
  const usage = usageFrom("interests-from-x", MODEL_HAIKU, response);
  const input = toolInput<DerivedInterests>(response, "interests-from-x", [usage]);
  const interests = input.interests.map((t) => t.trim()).filter(Boolean).slice(0, 8);
  return { derived: { interests, summary: input.summary.trim() }, usage };
}
