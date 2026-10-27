// Tests for story ids (src/lib/stories.ts, editorial/v2/stories.ts), the story
// matcher's exact check (lib/weekRank.ts) and the sentence splitter
// (lib/sentences.ts). Free — the model's grouping answer is hand-built.
// Run: npm run test:stories
import type { SourceItem } from "../src/types/index.js";
import { articleUrls, canonicalUrl, cleanGroups, groupByCode, itemForGrouping, joinStories, storyGroups, withStoryIds, type GroupingCall } from "../src/lib/stories.js";
import { groupStories } from "../src/editorial/v2/stories.js";
import { printedStory, storyMatcher } from "../src/lib/weekRank.js";
import { itemForModel, storyMates } from "../src/editorial/v2/shared.js";
import { endsUnfinished, splitSentences } from "../src/lib/sentences.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const web = (id: string, title: string, url: string, text = "Body text of the article, long enough to be a story in the paper."): SourceItem => ({ id, source: "rss", readerId: "R001", url, author: "Desk", publication: "Example News", publishedAt: "2026-10-24T00:00:00Z", title, text });
const post = (id: string, text: string, author = "@yuhasbeentaken"): SourceItem => ({ id, source: "x", readerId: "R001", url: `https://x.com/u/status/${id}`, author, publication: "X", publishedAt: "2026-10-24T00:00:00Z", text });

// ---- addresses ----
expect(canonicalUrl("https://www.theverge.com/2026/10/24/claude-duet/?utm_source=rss#top") === "theverge.com/2026/10/24/claude-duet", "canonicalUrl: drops www, tracking parameters, the fragment and a trailing slash");
expect(canonicalUrl("https://news.ycombinator.com/item?id=123&utm_medium=x") === "news.ycombinator.com/item?id=123", "canonicalUrl: keeps a query that names the page");
expect(canonicalUrl("https://x.com/u/status/1") === undefined && canonicalUrl("not a url") === undefined, "canonicalUrl: X addresses and junk aren't articles");
const sharing = post("x1", "This is the cleanest write-up of the launch https://www.theverge.com/2026/10/24/claude-duet?utm_campaign=a\n[Linked page: Anthropic launches Claude Duet — the agent (https://www.theverge.com/2026/10/24/claude-duet)]");
expect(articleUrls(sharing).includes("theverge.com/2026/10/24/claude-duet"), "articleUrls: an X post's linked article");

// ---- code grouping ----
const verge = web("w1", "Anthropic launches Claude Duet", "https://www.theverge.com/2026/10/24/claude-duet");
const hn = web("w2", "Claude Duet", "https://theverge.com/2026/10/24/claude-duet/");
const copy = web("w3", "OpenAI pulls the plug on training-time internet", "https://example.com/a");
const copy2 = web("w4", "OpenAI pulls the plug on training-time internet", "https://other.example/b");
const other = web("w5", "Walmart opens its site to AI shopping agents", "https://example.com/walmart");
const linkTitle = post("x2", "Worth reading.\n[Linked page: Walmart opens its site to AI shopping agents — The Verge]", "@retailguy");
const kimiX = post("x3", "Kimi K3.1 Pro: strong scores, cheaper tokens. $2/M input and $10/M output.");
const kimiWeb = web("w6", "Moonshot unveils Kimi K3.1 Pro, a 3T-class open-weight model with a 1M-token context window", "https://techmeme.com/kimi");
const items = [verge, hn, copy, copy2, other, sharing, linkTitle, kimiX, kimiWeb];
const g = groupByCode(items);
expect(g.get("w1") === g.get("w2") && g.get("w1") === g.get("x1"), "groupByCode: the same article address joins items, an X post sharing it included");
expect(g.get("w3") === g.get("w4"), "groupByCode: the same title word for word joins items");
expect(g.get("w5") === g.get("x2"), "groupByCode: an X post whose linked page has an article's title joins it");
expect(g.get("w1") !== g.get("w5") && g.get("x3") !== g.get("w6"), "groupByCode: different stories stay apart (and code alone can't join the Kimi post to the article)");
expect(items.every((i) => g.get(i.id)?.startsWith("s:")), "groupByCode: every item gets a story id");

const copies = withStoryIds(items, g);
expect(copies.every((c, n) => c !== items[n] && c.storyId === g.get(c.id)) && items.every((i) => i.storyId === undefined), "withStoryIds: the reader's own copies are marked; the shared items aren't touched");
expect(storyGroups(copies).size === 3, "storyGroups: three stories told by more than one item");

// ---- AI grouping (a stand-in for the model) ----
const answer = { groups: [{ fact: "Moonshot released Kimi K3.1 Pro", ids: ["x3", "w6", "nope"] }, { fact: "Both cover a launch this week", ids: ["w6", "w5"] }, { fact: "A lonely group of one", ids: ["w3"] }, { fact: "", ids: ["w1", "w5"] }] };
const cleaned = cleanGroups(answer, new Set(copies.map((c) => c.id)));
expect(cleaned.length === 1 && cleaned[0].ids.join() === "x3,w6" && cleaned[0].fact === "Moonshot released Kimi K3.1 Pro", "cleanGroups: unknown ids out, each id in one group only, single-item groups dropped, the shared fact kept");
expect(cleanGroups({ groups: [{ fact: "same", ids: ["w1", "w5"] }] }, new Set(["w1", "w5"])).length === 0, "cleanGroups: a group without a stated shared fact (under 3 words) isn't kept");
let asked = "";
const stub: GroupingCall = async (system, userText) => {
  asked = `${system}\n${userText}`;
  return { answer, usage: { stage: "stories", model: "claude-haiku-4-5", inputTokens: 100, outputTokens: 10, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 } };
};
const ai = await groupStories(copies.filter((c) => c.id !== "w1"), copies, stub);
expect(asked.includes("[x3] (X @yuhasbeentaken) Kimi K3.1 Pro") && asked.includes("SAME NEW FACT"), "the grouping request lists each item with its source and opening words");
expect(["is NOT enough", "opinion pieces about the same newly released product are ONE story", "same X account about the same company or person in the same week are ONE story", "If you can't state one, don't make the group"].every((rule) => asked.includes(rule)), "the grouping instructions carry the tightened rules (2026-10-27)");
expect(ai.merged === 1 && copies.find((c) => c.id === "x3")!.storyId === copies.find((c) => c.id === "w6")!.storyId, "groupStories: Haiku's group joins the two stories");
const failing: GroupingCall = async () => {
  throw new Error("overloaded");
};
const before = copies.map((c) => c.storyId).join();
const failed = await groupStories(copies, copies, failing);
expect(failed.groups.length === 0 && copies.map((c) => c.storyId).join() === before, "groupStories: a failed call changes nothing and doesn't throw");
expect(itemForGrouping(linkTitle).includes("[links to: Walmart opens"), "itemForGrouping: an X post shows what it links to");

// joinStories spreads to every item of the joined stories, not just the ones Haiku saw.
const spread = withStoryIds([verge, hn, copy], groupByCode([verge, hn, copy]));
joinStories(spread, [["w2", "w3"]]);
expect(new Set(spread.map((i) => i.storyId)).size === 1, "joinStories: an item outside the grouping list follows its story");

// ---- the matcher's exact check ----
const pool = copies;
const byId = new Map(copies.map((c) => [c.id, c]));
const match = storyMatcher(pool);
const card = printedStory("Kimi K3.1 Pro: strong scores, cheaper tokens", [byId.get("x3")]);
const hit = printedStory("Kimi K3.1 Pro Moonshot's 3T-class model has a 1M-token context window.", [byId.get("w6")]);
expect(Boolean(match(card, hit)?.[0]?.startsWith("story ")), "storyMatcher: two pieces whose items share a story id are one story (R001's Kimi repeat)");
const unmarked = storyMatcher([kimiX, kimiWeb]);
expect(unmarked(printedStory(card.texts[0], [kimiX]), printedStory(hit.texts[0], [kimiWeb])) === undefined, "…which the word test alone misses");
expect(match(printedStory("Walmart lets agents shop", [byId.get("w5")]), printedStory("Claude Duet ships", [byId.get("w1")])) === undefined, "storyMatcher: different story ids and no shared words — not one story");

// ---- the writer sees it ----
const mates = storyMates(copies);
const shown = itemForModel(byId.get("w1")!, mates(byId.get("w1")!));
expect(shown.split("\n")[0].includes("SAME STORY AS [w2], [x1]"), "itemForModel: the writer is told which items are the same story");
expect(!itemForModel(byId.get("w5")!).includes("SAME STORY"), "itemForModel: no mark without mates");

// ---- sentences ----
expect(splitSentences("The administrator visited NASA Glenn with Sen. Bernie Moreno. He spoke.").length === 2, "splitSentences: \"Sen.\" doesn't end a sentence");
expect(splitSentences("Dr. Smith met Mr. Jones on Friday. Then they left.").join("|") === "Dr. Smith met Mr. Jones on Friday.|Then they left.", "splitSentences: \"Dr.\" and \"Mr.\" don't either");
expect(splitSentences("Weights are due by Nov. 4, it said. More soon.").length === 2, "splitSentences: unchanged where the segmenter was right");
expect(endsUnfinished("…visited NASA Glenn with Sen.") && endsUnfinished("It was cut…") && !endsUnfinished("A whole sentence."), "endsUnfinished: a title with no name after it, or \"…\"");

console.log(failures ? `\n${failures} story test(s) FAILED` : "\nall story tests passed");
if (failures) process.exitCode = 1;
