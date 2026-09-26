import type { SourceItem } from "../../types/index.js";
import type { ApiCallUsage } from "../../lib/usage.js";
import type { Draft, DraftBrief, DraftStory } from "./write.js";
import { client, itemForModel, mapLimited, MODEL_HAIKU, toolInput, usageFrom } from "./shared.js";

// Stage 3 — fact-check (Haiku). Every story is compared with its cited
// source(s) and revised if anything is unsupported; short list items (wire,
// stats, briefs, quick hits, takeaways, fun fact) are checked in one call per
// module and DROPPED if unsupported — a one-liner isn't worth rewriting.
// Quotes aren't sent: guards.ts already proved them word for word.
// The fact-checker sees exactly the source text the writer saw.

export interface FactCheckEntry {
  path: string;
  kind: "revised" | "dropped" | "check-failed";
  before: string;
  after?: string;
}

const STORY_SYSTEM = `You are a newspaper fact-checker. Compare the story with its cited source text. Every claim in the headline, dek and paragraphs must be supported by the source: facts, figures, names, attributions, and any connection drawn between things. The writer's own commentary is also unsupported — analysis, opinion, interpretation, "why it matters", predictions or implications that the source doesn't itself state: remove those sentences. If everything is supported, return it unchanged. If not, remove or soften ONLY the unsupported parts — never add new facts, never add words not needed to fix the problem. Call the fact_check tool.`;

const LIST_SYSTEM = `You are a newspaper fact-checker. For each numbered item, decide whether EVERYTHING it says is supported by its cited source text (facts, figures, names). Be strict: if any part is not stated in the source, it is unsupported. Call the check_items tool with one result per item.`;

async function checkStory(s: DraftStory, byId: Map<string, SourceItem>, path: string): Promise<{ story: DraftStory; entry?: FactCheckEntry; usage: ApiCallUsage }> {
  const userText = [
    `Headline: ${s.headline}`,
    s.dek ? `Dek: ${s.dek}` : "",
    `Paragraphs:`,
    ...s.paragraphs.map((p, i) => `[${i}] ${p}`),
    ``,
    `Cited source text:`,
    ...s.sourceIds.map((id) => itemForModel(byId.get(id)!)),
  ].filter(Boolean).join("\n");
  const response = await client().messages.create({
    model: MODEL_HAIKU,
    max_tokens: 4096,
    system: [{ type: "text", text: STORY_SYSTEM, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: userText }],
    tools: [
      {
        name: "fact_check",
        description: "Return the checked story",
        strict: true,
        input_schema: {
          type: "object",
          properties: {
            fullySupported: { type: "boolean" },
            headline: { type: "string" },
            dek: { type: "string", description: "Empty string if there was no dek" },
            paragraphs: { type: "array", items: { type: "string" } },
          },
          required: ["fullySupported", "headline", "dek", "paragraphs"],
          additionalProperties: false,
        },
      },
    ],
    tool_choice: { type: "tool", name: "fact_check" },
  });
  const usage = usageFrom(`factcheck:${path}`, MODEL_HAIKU, response);
  const r = toolInput<{ fullySupported: boolean; headline: string; dek: string; paragraphs: string[] }>(response, `factcheck:${path}`, [usage]);
  const paragraphs = r.paragraphs.map((p) => p.trim()).filter(Boolean);
  if (r.fullySupported || !paragraphs.length || !r.headline.trim()) return { story: s, usage };
  const revised: DraftStory = { ...s, headline: r.headline.trim(), dek: r.dek.trim() || undefined, paragraphs };
  const flat = (x: DraftStory) => [x.headline, x.dek, ...x.paragraphs].filter(Boolean).join(" | ");
  return { story: revised, entry: { path, kind: "revised", before: flat(s), after: flat(revised) }, usage };
}

interface ListItem {
  path: string;
  text: string;
  sourceIds: string[];
}

async function checkList(module: string, items: ListItem[], byId: Map<string, SourceItem>): Promise<{ supported: boolean[]; usage: ApiCallUsage }> {
  const userText = items
    .map((it, i) => `#${i}: ${it.text}\nCited source:\n${it.sourceIds.map((id) => itemForModel(byId.get(id)!)).join("\n")}`)
    .join("\n\n---\n\n");
  const response = await client().messages.create({
    model: MODEL_HAIKU,
    max_tokens: 2048,
    system: [{ type: "text", text: LIST_SYSTEM, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: userText }],
    tools: [
      {
        name: "check_items",
        description: "One result per numbered item",
        strict: true,
        input_schema: {
          type: "object",
          properties: {
            results: {
              type: "array",
              items: { type: "object", properties: { index: { type: "integer" }, supported: { type: "boolean" } }, required: ["index", "supported"], additionalProperties: false },
            },
          },
          required: ["results"],
          additionalProperties: false,
        },
      },
    ],
    tool_choice: { type: "tool", name: "check_items" },
  });
  const usage = usageFrom(`factcheck:${module}`, MODEL_HAIKU, response);
  const r = toolInput<{ results: { index: number; supported: boolean }[] }>(response, `factcheck:${module}`, [usage]);
  // An item the checker didn't return a verdict for counts as unsupported.
  const supported = items.map((_, i) => r.results.find((x) => x.index === i)?.supported === true);
  return { supported, usage };
}

export async function factCheckDraft(
  draft: Draft,
  byId: Map<string, SourceItem>
): Promise<{ draft: Draft; entries: FactCheckEntry[]; checkedUnits: number; changedUnits: number; usage: ApiCallUsage[] }> {
  const d: Draft = structuredClone(draft);
  const entries: FactCheckEntry[] = [];
  const usage: ApiCallUsage[] = [];

  // Stories: [path, getter, setter].
  const stories: [string, DraftStory, (s: DraftStory) => void][] = [
    ["front.lead", d.front.lead, (s) => (d.front.lead = s)],
    ...d.front.feed.map((s, i) => [`front.feed[${i}]`, s, (x: DraftStory) => (d.front.feed[i] = x)] as [string, DraftStory, (s: DraftStory) => void]),
    ...(d.front.anchor ? [["front.anchor", d.front.anchor, (s: DraftStory) => (d.front.anchor = s)] as [string, DraftStory, (s: DraftStory) => void]] : []),
    ...(["page2", "page3"] as const).flatMap((k) => [
      [`${k}.lead`, d[k].lead, (s: DraftStory) => (d[k].lead = s)] as [string, DraftStory, (s: DraftStory) => void],
      ...d[k].stories.map((s, i) => [`${k}.stories[${i}]`, s, (x: DraftStory) => (d[k].stories[i] = x)] as [string, DraftStory, (s: DraftStory) => void]),
    ]),
    ["page4.deepDive", d.page4.deepDive, (s) => (d.page4.deepDive = s)],
    ...d.page4.stories.map((s, i) => [`page4.stories[${i}]`, s, (x: DraftStory) => (d.page4.stories[i] = x)] as [string, DraftStory, (s: DraftStory) => void]),
  ];

  const briefs = (path: string, list: DraftBrief[]): ListItem[] => list.map((b, i) => ({ path: `${path}[${i}]`, text: `${b.lead} ${b.text}`.trim(), sourceIds: [b.sourceId] }));
  type ListJob = { module: string; items: ListItem[]; apply: (keep: boolean[]) => void };
  const allLists: ListJob[] = [
    { module: "front.wire", items: d.front.wire.map((w, i) => ({ path: `front.wire[${i}]`, text: `${w.company} ${w.amount} — ${w.meta}. ${w.note}`, sourceIds: [w.sourceId] })), apply: (k) => (d.front.wire = d.front.wire.filter((_, i) => k[i])) },
    { module: "front.stats", items: d.front.stats.map((s, i) => ({ path: `front.stats[${i}]`, text: `${s.label}: ${s.value} (${s.note})`, sourceIds: [s.sourceId] })), apply: (k) => (d.front.stats = d.front.stats.filter((_, i) => k[i])) },
    { module: "front.inBrief", items: briefs("front.inBrief", d.front.inBrief), apply: (k) => (d.front.inBrief = d.front.inBrief.filter((_, i) => k[i])) },
    { module: "front.shortVersion", items: d.front.shortVersion.items.map((t, i) => ({ path: `front.shortVersion[${i}]`, text: t, sourceIds: d.front.lead.sourceIds })), apply: (k) => (d.front.shortVersion.items = d.front.shortVersion.items.filter((_, i) => k[i])) },
    { module: "page2.quickHits", items: briefs("page2.quickHits", d.page2.quickHits), apply: (k) => (d.page2.quickHits = d.page2.quickHits.filter((_, i) => k[i])) },
    { module: "page3.quickHits", items: briefs("page3.quickHits", d.page3.quickHits), apply: (k) => (d.page3.quickHits = d.page3.quickHits.filter((_, i) => k[i])) },
    { module: "page4.moreThisWeek", items: briefs("page4.moreThisWeek", d.page4.moreThisWeek), apply: (k) => (d.page4.moreThisWeek = d.page4.moreThisWeek.filter((_, i) => k[i])) },
    { module: "page4.funFact", items: d.page4.funFact ? [{ path: "page4.funFact", text: d.page4.funFact.text, sourceIds: [d.page4.funFact.sourceId] }] : [], apply: (k) => (d.page4.funFact = k[0] ? d.page4.funFact : undefined) },
  ];
  const lists = allLists.filter((l) => l.items.length > 0);

  type Job = { kind: "story"; idx: number } | { kind: "list"; idx: number };
  const jobs: Job[] = [...stories.map((_, idx) => ({ kind: "story" as const, idx })), ...lists.map((_, idx) => ({ kind: "list" as const, idx }))];
  // At most 8 Haiku calls in flight — stays well inside rate limits.
  const settled = await mapLimited(jobs, 8, async (job) =>
    job.kind === "story" ? { job, r: await checkStory(stories[job.idx][1], byId, stories[job.idx][0]) } : { job, r: await checkList(lists[job.idx].module, lists[job.idx].items, byId) }
  );

  let changedUnits = 0;
  settled.forEach((s, i) => {
    const job = jobs[i];
    if (s.status === "rejected") {
      // A failed check keeps the (already guard-checked) text, and says so in the audit.
      const partial = (s.reason as { partialUsage?: ApiCallUsage[] }).partialUsage;
      if (partial) usage.push(...partial);
      const path = job.kind === "story" ? stories[job.idx][0] : lists[job.idx].module;
      entries.push({ path, kind: "check-failed", before: String(s.reason) });
      console.warn(`factcheck: ${path} could not be checked (${String(s.reason)}) — kept as written`);
      return;
    }
    if (s.value.job.kind === "story") {
      const r = s.value.r as Awaited<ReturnType<typeof checkStory>>;
      usage.push(r.usage);
      if (r.entry) {
        stories[job.idx][2](r.story);
        entries.push(r.entry);
        changedUnits++;
      }
    } else {
      const r = s.value.r as Awaited<ReturnType<typeof checkList>>;
      usage.push(r.usage);
      const list = lists[job.idx];
      list.items.forEach((it, k) => {
        if (!r.supported[k]) {
          entries.push({ path: it.path, kind: "dropped", before: it.text });
          changedUnits++;
        }
      });
      list.apply(r.supported);
    }
  });

  const checkedUnits = stories.length + lists.reduce((n, l) => n + l.items.length, 0);
  return { draft: d, entries, checkedUnits, changedUnits, usage };
}
