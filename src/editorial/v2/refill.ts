import type { Reader, SourceItem } from "../../types/index.js";
import type { ApiCallUsage } from "../../lib/usage.js";
import type { Draft, DraftBrief, DraftStory } from "./write.js";
import { ACCURACY_RULES, CAPACITY } from "./write.js";
import type { RequiredSlot } from "./guards.js";
import { client, EditorialStageError, itemForModel, MODEL_WRITE, TITLE_ONLY_WORDS, toolInput, usageFrom, wordCount } from "./shared.js";

// Stage 2b — refill (user decision, 2026-09-26). After the first guard pass,
// removals can leave holes: on the first paid run the writer re-used
// front-page items on page 3, the guards rightly dropped them, and page 3
// printed half-empty. This finds the slots that are short of what the layout
// holds, and — only when the gap is worth a call — asks Opus to write just
// those slots from items the paper hasn't used. Its output goes through the
// same guards and fact-check as everything else.
//
// Targets are the layout's measured capacities without lead images
// (npm run design:capacity -- --no-images): a short page lead leaves room for
// ~9 stories, a full one for ~3; quick hits 13 (with a pull quote) or 16;
// back-page stories only fill what a short deep dive leaves.

export const STORY_SLOTS = ["front.lead", "front.feed", "front.anchor", "page2.lead", "page2.stories", "page3.lead", "page3.stories", "page4.deepDive", "page4.stories"] as const;
export const BRIEF_SLOTS = ["front.inBrief", "page2.quickHits", "page3.quickHits", "page4.moreThisWeek"] as const;
export type StorySlot = (typeof STORY_SLOTS)[number];
export type BriefSlot = (typeof BRIEF_SLOTS)[number];

export interface Gap {
  slot: StorySlot | BriefSlot;
  count: number; // how many to write (a little over the shortfall: the guards and fact-check may drop some)
  why: string;
}

type Page = "front" | "page2" | "page3" | "page4";
const pageOf = (slot: string) => slot.split(".")[0] as Page;
const storyWords = (s: DraftStory | undefined) => (s ? wordCount(s.paragraphs.join(" ")) : 0);
const itemWords = (i: SourceItem) => wordCount(`${i.title ?? ""} ${i.text}`);

function allows(page: Page, item: SourceItem, xPage: boolean): boolean {
  if (page === "page2") return xPage ? item.source === "x" : item.source !== "x";
  if (page === "page3") return item.source !== "x";
  return true;
}

/** Source ids already printed in a story, lead, brief or VC-wire slot (a wire
 *  item is never also a story or brief). Stats, quotes, the short version and
 *  the fun fact may reuse items, so they don't count; neither do slots the
 *  lenient guard pass left for refill. */
export function usedSourceIds(d: Draft, missing: RequiredSlot[] = []): Set<string> {
  const used = new Set<string>();
  const add = (ids: string[] | undefined) => ids?.forEach((id) => used.add(id));
  if (!missing.includes("front.lead")) add(d.front.lead.sourceIds);
  d.front.feed.forEach((s) => add(s.sourceIds));
  add(d.front.anchor?.sourceIds);
  d.front.inBrief.forEach((b) => used.add(b.sourceId));
  for (const k of ["page2", "page3"] as const) {
    if (!missing.includes(`${k}.lead`)) add(d[k].lead.sourceIds);
    d[k].stories.forEach((s) => add(s.sourceIds));
    d[k].quickHits.forEach((b) => used.add(b.sourceId));
  }
  if (!missing.includes("page4.deepDive")) add(d.page4.deepDive.sourceIds);
  d.page4.stories.forEach((s) => add(s.sourceIds));
  d.page4.moreThisWeek.forEach((b) => used.add(b.sourceId));
  d.front.wire.forEach((w) => used.add(w.sourceId));
  return used;
}

/** Slots short of what the layout holds, limited to what unused items can
 *  fill. `worthCalling` is false when the shortfall is too small to pay for a call. */
export function findGaps(d: Draft, missing: RequiredSlot[], items: SourceItem[], opts: { xPage: boolean }): { gaps: Gap[]; worthCalling: boolean } {
  const used = usedSourceIds(d, missing);
  const unused = items.filter((i) => !used.has(i.id));
  const eligible = (page: Page) => unused.filter((i) => allows(page, i, opts.xPage));
  const gaps: Gap[] = [];
  let worthCalling = missing.length > 0;
  const want = (slot: Gap["slot"], have: number, target: number, margin: number, significant: number) => {
    const short = target - have;
    // Stories need an item with body text; a bare title only makes a brief.
    const isStory = (STORY_SLOTS as readonly string[]).includes(slot);
    const available = eligible(pageOf(slot)).filter((i) => !isStory || wordCount(i.text) >= TITLE_ONLY_WORDS).length;
    if (short <= 0 || available === 0) return;
    gaps.push({ slot, count: Math.min(short + margin, available), why: `${have} of ~${target}` });
    if (short >= significant) worthCalling = true;
  };

  // Front page. A short lead (its source couldn't support more — the ninth paid
  // run's was cut to 55 words) is replaced when a substantial unused item could
  // lead instead; the old lead moves to the top of the feed.
  // A lead that can't print at all (the tenth paid run's cited three short
  // items) is simply replaced.
  // One substantial item can make one new lead — never promised to two pages
  // (eleventh paid run: pages 2 and 3 were both promised the one long web item,
  // and page 3 got a 24-word blurb). Front first, then pages 2 and 3.
  const promised = new Set<string>();
  const substantialFor = (page: Page) => eligible(page).find((i) => itemWords(i) >= 150 && !promised.has(i.id));
  const frontMissing = missing.includes("front.lead");
  const frontCandidate = substantialFor("front");
  const newFrontLead = frontMissing
    ? eligible("front").some((i) => wordCount(i.text) >= TITLE_ONLY_WORDS)
    : storyWords(d.front.lead) < 100 && Boolean(frontCandidate);
  if (newFrontLead && frontCandidate) promised.add(frontCandidate.id);
  if (newFrontLead) {
    const why = frontMissing ? "the drafted lead couldn't be printed" : `the lead is only ${storyWords(d.front.lead)} words; the current lead moves to the top of the feed`;
    gaps.push({ slot: "front.lead", count: 1, why });
    worthCalling = true;
  }
  want("front.feed", d.front.feed.length + (newFrontLead && !frontMissing ? 1 : 0), 3, 0, 1);
  if (!d.front.anchor) want("front.anchor", 0, 1, 0, 1);
  want("front.inBrief", d.front.inBrief.length, 4, 1, 2);

  // Pages 2 and 3: a missing lead, or a short one when a substantial unused item could lead instead.
  for (const k of ["page2", "page3"] as const) {
    const p = d[k];
    const leadMissing = missing.includes(`${k}.lead`);
    const candidate = substantialFor(k);
    if (leadMissing) {
      if (eligible(k).length) gaps.push({ slot: `${k}.lead`, count: 1, why: "the drafted lead couldn't be printed" });
      if (candidate) promised.add(candidate.id);
    } else if (storyWords(p.lead) < 100 && candidate) {
      promised.add(candidate.id);
      gaps.push({ slot: `${k}.lead`, count: 1, why: `the lead is only ${storyWords(p.lead)} words; the current lead moves down to the stories` });
      worthCalling = true;
    }
    const newLead = gaps.some((g) => g.slot === `${k}.lead`);
    // After a new lead, the old one becomes a story.
    const leadWords = newLead ? 250 : storyWords(p.lead);
    const stories = p.stories.length + (newLead && !leadMissing ? 1 : 0);
    const target = leadWords >= 200 ? 3 : leadWords >= 100 ? 6 : 9;
    want(`${k}.stories`, stories, target, 1, 2);
    want(`${k}.quickHits`, p.quickHits.length, p.quote ? 13 : 16, 2, 4);
  }

  // Back page.
  const deepMissing = missing.includes("page4.deepDive");
  if (deepMissing) gaps.push({ slot: "page4.deepDive", count: 1, why: "the drafted deep dive couldn't be printed" });
  const deepWords = deepMissing ? 440 : storyWords(d.page4.deepDive);
  want("page4.stories", d.page4.stories.length, deepWords >= 400 ? 0 : deepWords >= 300 ? 3 : 6, 1, 2);
  want("page4.moreThisWeek", d.page4.moreThisWeek.length, 13, 2, 4);

  return { gaps, worthCalling };
}

/** Last resort for the deep dive, used only when neither the writer nor refill
 *  produced one that passes the guards: the longest written story on pages
 *  2-4 moves into the deep-dive slot (never one from the front lead's source).
 *  Those stories have already passed the guards and still go through the
 *  fact-check. (An earlier version printed an item's raw opening text instead —
 *  on the seventh paid run that was a podcast transcript's intro, subscription
 *  pitch included.) Returns undefined if there's no story to promote. */
export function promoteToDeepDive(d: Draft): Draft | undefined {
  const front = new Set(d.front.lead.sourceIds);
  const lists = [d.page4.stories, d.page3.stories, d.page2.stories];
  let best: { list: DraftStory[]; i: number; words: number } | undefined;
  lists.forEach((list) =>
    list.forEach((st, i) => {
      if (st.sourceIds.some((id) => front.has(id))) return;
      const words = wordCount(st.paragraphs.join(" "));
      if (!best || words > best.words) best = { list, i, words };
    })
  );
  if (!best) return undefined;
  const out: Draft = structuredClone(d);
  const at = lists.indexOf(best.list);
  const list = [out.page4.stories, out.page3.stories, out.page2.stories][at];
  const [story] = list.splice(best.i, 1);
  out.page4.deepDive = { ...story, kicker: "Deep dive" };
  return out;
}

/** Last resort for the front lead, used only when neither the writer nor
 *  refill produced one that passes the guards: the longer of the page 2 and
 *  page 3 leads moves to the front (never one whose source is in the deep
 *  dive), and that page's first story becomes its lead. The short version,
 *  written for the lead that couldn't print, is cleared. Returns undefined if
 *  no page lead can move. */
export function promoteToFrontLead(d: Draft): Draft | undefined {
  const deep = new Set(d.page4.deepDive.sourceIds);
  const pick = (["page2", "page3"] as const)
    .filter((k) => d[k].stories.length > 0 && !d[k].lead.sourceIds.some((id) => deep.has(id)))
    .sort((a, b) => storyWords(d[b].lead) - storyWords(d[a].lead))[0];
  if (!pick) return undefined;
  const out: Draft = structuredClone(d);
  out.front.lead = { ...out[pick].lead, kicker: out[pick].lead.kicker };
  out[pick].lead = out[pick].stories.shift()!;
  out.front.shortVersion = { title: "", items: [] };
  return out;
}

export interface RefillOutput {
  stories: (DraftStory & { slot: StorySlot })[];
  briefs: (DraftBrief & { slot: BriefSlot })[];
  frontTakeaways?: string[]; // the short version for a new front lead
}

const str = { type: "string" };
const FILL_TOOL_SCHEMA = {
  type: "object",
  properties: {
    stories: {
      type: "array",
      items: {
        type: "object",
        properties: {
          slot: { type: "string", enum: [...STORY_SLOTS] },
          kicker: { type: "string", description: "Short section label, 1-3 words" },
          headline: str,
          dek: { type: "string", description: "One-line standfirst, or empty string" },
          paragraphs: { type: "array", items: str },
          sourceIds: { type: "array", items: str },
        },
        required: ["slot", "kicker", "headline", "dek", "paragraphs", "sourceIds"],
        additionalProperties: false,
      },
    },
    briefs: {
      type: "array",
      items: {
        type: "object",
        properties: {
          slot: { type: "string", enum: [...BRIEF_SLOTS] },
          lead: { type: "string", description: "Bold run-in: the subject, 1-3 words — never the site or account name; or empty string" },
          text: str,
          sourceId: str,
        },
        required: ["slot", "lead", "text", "sourceId"],
        additionalProperties: false,
      },
    },
    frontTakeaways: { type: "array", items: str, description: "Only with a new front.lead: 4-8 short takeaways drawn only from its item. Otherwise empty." },
  },
  required: ["stories", "briefs", "frontTakeaways"],
  additionalProperties: false,
};

const REFILL_SYSTEM = `You are the editor of Atomik News, a personalized four-page print newspaper for people who work in tech. Tonight's paper is already written, but some slots came up short after fact-checking. Write ONLY the slots the request lists, using ONLY the items listed as AVAILABLE (for the deep dive, also the items listed as ALREADY IN THE PAPER). Call the fill_slots tool.

${ACCURACY_RULES}

SLOTS:
- page2: X posts only (items marked (x)) — unless the request says page 2 is "More from around the web"; then web articles only.
- page3: web articles only (items marked (rss) or (youtube)).
- front and page4: any item.
- Each AVAILABLE item may be used once across everything you write. Don't cover a topic, company or person the paper already covers — the request lists everything already printed: stories, the VC wire, stats and one-line briefs.
- If an item isn't worth printing for this reader, or is on a topic to skip, leave it out — writing fewer than asked is fine.
- front.lead (only when requested): ${CAPACITY.frontLead} words from the most important AVAILABLE item with 150+ words (each item's header shows its length) — never a deals roundup, buying guide or event promo — not on the deep dive's topic; headline at most 55 characters. Also fill frontTakeaways with 4-8 short takeaways drawn only from that item; otherwise leave frontTakeaways empty.
- Lengths: stories 25-40 words (front.feed 30-40, front.anchor 35-45); a page lead ${CAPACITY.pageLead} words when its source supports it — choose the most important available item with enough text for a lead (150+ words), never a deals roundup, buying guide or event promo; the deep dive ${CAPACITY.deepDive} words from 2-6 items genuinely about the same thing, never the front lead's item or topic; briefs at most 14 words.
- Headlines are original, specific and plain. Order each slot most important first.`;

/** The refill request: the slots to fill, everything already printed, and
 *  the items it may use. */
export function refillPrompt(reader: Reader, d: Draft, missing: RequiredSlot[], gaps: Gap[], items: SourceItem[], opts: { xPage: boolean }): string {
  const used = usedSourceIds(d, missing);
  const available = items.filter((i) => !used.has(i.id));
  const deepDiveGap = gaps.some((g) => g.slot === "page4.deepDive");
  const frontLeadIds = new Set(d.front.lead.sourceIds);
  const alreadyIn = deepDiveGap ? items.filter((i) => used.has(i.id) && !frontLeadIds.has(i.id)) : [];

  const frontMissing = missing.includes("front.lead");
  const headlines = [
    frontMissing ? undefined : d.front.lead.headline,
    ...d.front.feed.map((s) => s.headline),
    d.front.anchor?.headline,
    ...(["page2", "page3"] as const).flatMap((k) => [missing.includes(`${k}.lead`) ? undefined : d[k].lead.headline, ...d[k].stories.map((s) => s.headline)]),
    missing.includes("page4.deepDive") ? undefined : d.page4.deepDive.headline,
    ...d.page4.stories.map((s) => s.headline),
  ].filter(Boolean);
  // Not just the headlines: on the ninth paid run refill added quick hits for
  // three companies already on the VC wire.
  const alsoPrinted = [
    ...d.front.wire.map((w) => `VC wire: ${w.company}${w.amount ? ` — ${w.amount}` : ""}`),
    ...d.front.stats.map((st) => `Stat: ${st.label} — ${st.value}`),
    ...[...d.front.inBrief, ...d.page2.quickHits, ...d.page3.quickHits, ...d.page4.moreThisWeek].map((b) => `Brief: ${[b.lead, b.text].filter(Boolean).join(" ")}`),
    ...(d.page4.funFact ? [`Fun fact: ${d.page4.funFact.text}`] : []),
  ];

  return [
    `Reader: ${reader.name}`,
    `Tone: ${reader.tone}`,
    `Interests: ${reader.interests.join(", ")}`,
    `Topics to skip: ${reader.topicsToSkip.join(", ")}`,
    opts.xPage ? `Page 2 is "From your X feed": X posts only.` : `Page 2 is "More from around the web" tonight: web articles only.`,
    ``,
    `FILL THESE SLOTS (at most this many each):`,
    ...gaps.map((g) => `- ${g.slot}: ${g.count} (${g.why})`),
    ``,
    `ALREADY IN TONIGHT'S PAPER — don't repeat these topics, companies or people:`,
    ...headlines.map((h) => `- ${h}`),
    ...alsoPrinted.map((h) => `- ${h}`),
    frontMissing ? `The drafted front lead couldn't be printed — write a new one.` : `The front lead is "${d.front.lead.headline}" [${d.front.lead.sourceIds.join(", ")}] — the deep dive must not use its item or topic.`,
    ...(missing.includes("page4.deepDive") ? [] : [`The deep dive is "${d.page4.deepDive.headline}".`]),
    ``,
    `=== AVAILABLE ITEMS (${available.length}) ===`,
    ...available.map(itemForModel),
    ...(alreadyIn.length ? [``, `=== ALREADY IN THE PAPER — for the deep dive only (${alreadyIn.length}) ===`, ...alreadyIn.map(itemForModel)] : []),
  ].join("\n\n");
}

export async function refillDraft(
  reader: Reader,
  d: Draft,
  missing: RequiredSlot[],
  gaps: Gap[],
  items: SourceItem[],
  opts: { xPage: boolean }
): Promise<{ output: RefillOutput; usage: ApiCallUsage }> {
  const userText = refillPrompt(reader, d, missing, gaps, items, opts);

  const stream = client().messages.stream({
    model: MODEL_WRITE,
    // Ceiling: a few hundred words of output plus Opus 5's adaptive thinking.
    max_tokens: 16000,
    system: REFILL_SYSTEM,
    messages: [{ role: "user", content: userText }],
    tools: [{ name: "fill_slots", description: "Return the stories and briefs written for the requested slots", strict: true, input_schema: FILL_TOOL_SCHEMA as never }],
    tool_choice: { type: "tool", name: "fill_slots" },
  });
  const message = await stream.finalMessage();
  const usage = usageFrom("refill", MODEL_WRITE, message);
  const raw = toolInput<RefillOutput>(message, "refill", [usage]);
  if (!raw || !Array.isArray(raw.stories) || !Array.isArray(raw.briefs)) throw new EditorialStageError("refill: tool input has the wrong shape", [usage]);
  return { output: raw, usage };
}

export interface RefillNote {
  slot: string;
  action: "added" | "ignored";
  detail: string;
}

/** Merges refill output into the draft. Only requested slots, only items that
 *  were available (the deep dive may also use items already in the paper,
 *  except the front lead's), at most the requested count per slot. A new page
 *  lead pushes the current one down to the top of that page's stories; a new
 *  front lead pushes the old one to the top of the feed. */
export function mergeRefill(d0: Draft, missing: RequiredSlot[], gaps: Gap[], out: RefillOutput, items: SourceItem[]): { draft: Draft; notes: RefillNote[] } {
  const d: Draft = structuredClone(d0);
  const notes: RefillNote[] = [];
  const used = usedSourceIds(d0, missing);
  const ids = new Set(items.map((i) => i.id));
  const byId = new Map(items.map((i) => [i.id, i]));
  const frontLead = new Set(d0.front.lead.sourceIds);
  const titleOnly = new Set(items.filter((i) => wordCount(i.text) < TITLE_ONLY_WORDS).map((i) => i.id));
  const left = new Map(gaps.map((g) => [g.slot, g.count]));
  const take = (slot: string, detail: string, sourceIds: string[]): boolean => {
    const n = left.get(slot as Gap["slot"]) ?? 0;
    const deep = slot === "page4.deepDive";
    const bad = sourceIds.find((id) => !ids.has(id) || (deep ? frontLead.has(id) : used.has(id)));
    let why: string | undefined;
    if (n <= 0) why = "slot not requested, or already filled";
    else if (!sourceIds.length || bad !== undefined) why = `source ${bad ?? "(none)"} wasn't available for this slot`;
    if (why) {
      notes.push({ slot, action: "ignored", detail: `${detail} — ${why}` });
      return false;
    }
    left.set(slot as Gap["slot"], n - 1);
    if (!deep) sourceIds.forEach((id) => used.add(id));
    notes.push({ slot, action: "added", detail });
    return true;
  };

  for (const s of out.stories) {
    const story: DraftStory = {
      kicker: (s.kicker ?? "").trim(),
      headline: (s.headline ?? "").trim(),
      dek: (s.dek ?? "").trim() || undefined,
      paragraphs: (s.paragraphs ?? []).map((p) => p.trim()).filter(Boolean),
      // A deep dive's title-only sources are taken out, as the guards do; the rest stands.
      sourceIds: [...new Set(s.sourceIds ?? [])].filter((id) => s.slot !== "page4.deepDive" || !titleOnly.has(id)),
    };
    if (!story.headline || !story.paragraphs.length) {
      notes.push({ slot: s.slot, action: "ignored", detail: `${story.headline || "(no headline)"} — empty` });
      continue;
    }
    // A replacement lead must be longer than the one it replaces — judged by
    // what its source can support (the guards cap a lead at its source + 15
    // words). Eleventh paid run: a 39-word page lead gave way to a 24-word one.
    const leadSlot = s.slot === "front.lead" || s.slot === "page2.lead" || s.slot === "page3.lead";
    if (leadSlot && !missing.includes(s.slot as RequiredSlot) && story.sourceIds.every((id) => ids.has(id))) {
      const current = s.slot === "front.lead" ? d.front.lead : d[pageOf(s.slot) as "page2" | "page3"].lead;
      const supported = Math.min(storyWords(story), story.sourceIds.reduce((n, id) => n + itemWords(byId.get(id)!), 0) + 15);
      if (supported <= storyWords(current)) {
        notes.push({ slot: s.slot, action: "ignored", detail: `${story.headline} — not longer than the lead it would replace (${supported} vs ${storyWords(current)} words)` });
        continue;
      }
    }
    if (!take(s.slot, story.headline, story.sourceIds)) continue;
    switch (s.slot) {
      case "front.lead": {
        // A short old lead becomes the top feed story (one that couldn't print
        // is dropped); the short version is rewritten for the new lead (it may
        // only draw on the lead's item).
        if (!missing.includes("front.lead")) d.front.feed.unshift(d.front.lead);
        d.front.lead = story;
        d.front.shortVersion = { title: "", items: (out.frontTakeaways ?? []).map((t) => t.trim()).filter(Boolean) };
        break;
      }
      case "front.feed":
        d.front.feed.push(story);
        break;
      case "front.anchor":
        d.front.anchor = story;
        break;
      case "page2.lead":
      case "page3.lead": {
        const p = d[pageOf(s.slot) as "page2" | "page3"];
        if (!missing.includes(s.slot)) p.stories.unshift(p.lead);
        p.lead = story;
        break;
      }
      case "page2.stories":
      case "page3.stories":
      case "page4.stories":
        d[pageOf(s.slot) as "page2" | "page3" | "page4"].stories.push(story);
        break;
      case "page4.deepDive":
        d.page4.deepDive = story;
        break;
    }
  }
  for (const b of out.briefs) {
    const brief: DraftBrief = { lead: (b.lead ?? "").trim(), text: (b.text ?? "").trim(), sourceId: (b.sourceId ?? "").trim() };
    if (!brief.text) continue;
    if (!take(b.slot, brief.text, [brief.sourceId])) continue;
    if (b.slot === "front.inBrief") d.front.inBrief.push(brief);
    else if (b.slot === "page4.moreThisWeek") d.page4.moreThisWeek.push(brief);
    else d[pageOf(b.slot) as "page2" | "page3"].quickHits.push(brief);
  }
  return { draft: d, notes };
}
