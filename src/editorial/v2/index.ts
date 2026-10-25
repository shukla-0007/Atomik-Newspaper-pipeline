import type { Reader, SourceItem } from "../../types/index.js";
import type { ApiCallUsage } from "../../lib/usage.js";
import type { BriefItem, Paper, StoryBlock } from "../../render/v2/types.js";
import { BRAND, feedbackUrl, masthead, sourceLineFor, sourceLineForItems, windowLabel } from "../../render/v2/brand.js";
import { lookbackHours } from "../../ingest/config.js";
import type { EditorialOptions, EditorialResult } from "../../lib/pipeline.js";
import { candidatesFor, selectItems, X_POST_MIN_WORDS } from "./select.js";
import { rewriteSections, writePaper, writeWithRepair, type Draft, type DraftBrief, type DraftStory } from "./write.js";
import { applyGuards } from "./guards.js";
import { factCheckDraft } from "./factcheck.js";
import { findGaps, mergeRefill, promoteToDeepDive, promoteToFrontLead, refillDraft } from "./refill.js";
import { EditorialStageError, wordCount } from "./shared.js";
import { printedUnits } from "../../checks/paper.js";
import { pictureDesk } from "./pictures.js";
import { timed } from "../../lib/runContext.js";
import { printedStory, storyMatcher, weekScore } from "../../lib/weekRank.js";
import { isSponsored, keywordsFrom } from "../../lib/text.js";

// The AI editorial stage for the Atomik News layout:
//   select (Haiku, skipped for small pools) -> write (Opus 5, whole paper;
//   once more if its output is unusable) ->
//   guards (code, lenient) -> refill (Opus 5, only the slots left short, only
//   when worth a call) -> guards (strict) -> fact-check (Haiku; Sonnet 5 for
//   the front lead, page leads and deep dive) -> guards
//   again -> assemble the Paper.
// Everything the model doesn't need to decide — page labels, source lines,
// quote attributions, masthead, feedback box — is set here in code from the
// source items, so it can't be misattributed. Any failure throws an
// EditorialStageError carrying the usage already billed; the pipeline then
// builds the fallback edition.

const MIN_X_POSTS_FOR_X_PAGE = 4;

function toStory(s: DraftStory, byId: Map<string, SourceItem>): StoryBlock {
  const first = byId.get(s.sourceIds[0])!;
  return { kicker: s.kicker, headline: s.headline, dek: s.dek, paragraphs: s.paragraphs, source: sourceLineFor(first), sourceIds: s.sourceIds };
}

function toBrief(b: DraftBrief, byId: Map<string, SourceItem>): BriefItem {
  const item = byId.get(b.sourceId)!;
  return { lead: b.lead, text: b.text, source: item.source === "x" ? item.author : item.publication ?? item.author, sourceIds: [b.sourceId] };
}

function attribution(item: SourceItem): string {
  return item.source === "x" ? `${item.author}, on X` : [item.author?.trim(), item.publication?.trim()].filter(Boolean).join(", ");
}

function assemble(d: Draft, byId: Map<string, SourceItem>, reader: Reader, opts: { date: string; issueNumber?: number; xPage: boolean }): Paper {
  const quote = (q: { quote: string; sourceId: string } | undefined) => {
    if (!q) return undefined;
    const item = byId.get(q.sourceId)!;
    return { quote: q.quote, attribution: attribution(item), url: item.url, sourceIds: [q.sourceId] };
  };
  const leadSource = d.front.lead.sourceIds;
  // One entry per outlet/account: two posts from the same account list it once.
  const deepSources = d.page4.deepDive.sourceIds.map((id) => sourceLineFor(byId.get(id)!)).filter((s, i, all) => all.findIndex((x) => x.label === s.label) === i);
  const p2 = quote(d.page2.quote);
  const p3 = quote(d.page3.quote);
  const ad = quote(d.front.adQuote);
  return {
    front: {
      variant: "classic", // the fit step picks the variant
      masthead: masthead({ readerName: reader.name, date: opts.date, issueNumber: opts.issueNumber, sourceCount: 0 }), // recounted after fitting
      stats: d.front.stats.map((s) => ({ label: s.label, value: s.value, note: s.note, sourceIds: [s.sourceId] })),
      // A multi-source front lead lists every outlet it draws on (the deep dive has its own sources line).
      lead: { ...toStory(d.front.lead, byId), source: sourceLineForItems(d.front.lead.sourceIds.map((id) => byId.get(id)!)) },
      feed: d.front.feed.map((s) => toStory(s, byId)),
      // Each wire line names its outlet, like a brief (it used to show none).
      wire: d.front.wire.map((w) => ({ company: w.company, amount: w.amount || undefined, meta: w.meta, note: w.note, source: toBrief({ lead: "", text: "", sourceId: w.sourceId }, byId).source, sourceIds: [w.sourceId] })),
      anchor: d.front.anchor ? toStory(d.front.anchor, byId) : undefined,
      shortVersion: d.front.shortVersion.items.length >= 3 ? { title: d.front.shortVersion.title || "The short version", items: d.front.shortVersion.items, sourceIds: leadSource } : undefined,
      inBrief: d.front.inBrief.map((b) => toBrief(b, byId)),
      adSlot: ad ? { kind: "quote", ...ad } : undefined,
      footer: { left: BRAND.footer },
    },
    page2: {
      label: opts.xPage ? "From your X feed" : "More from around the web",
      intro: opts.xPage ? `Posts from the accounts you follow · ${windowLabel(lookbackHours("x"))}` : "Not enough from your X feed this week — more from the sites you read instead",
      lead: toStory(d.page2.lead, byId),
      stories: d.page2.stories.map((s) => toStory(s, byId)),
      quote: p2,
      quickHits: d.page2.quickHits.map((b) => toBrief(b, byId)),
    },
    page3: {
      label: "Around the web",
      intro: `From the sites you read · ${windowLabel(Math.max(lookbackHours("rss"), lookbackHours("youtube")))}`,
      lead: toStory(d.page3.lead, byId),
      stories: d.page3.stories.map((s) => toStory(s, byId)),
      quote: p3,
      quickHits: d.page3.quickHits.map((b) => toBrief(b, byId)),
    },
    page4: {
      deepDive: { ...toStory(d.page4.deepDive, byId), kicker: d.page4.deepDive.kicker || "Deep dive" },
      deepDiveSources: deepSources.length > 1 ? deepSources : undefined,
      worthWatching: [],
      stories: d.page4.stories.map((s) => toStory(s, byId)),
      funFact: d.page4.funFact ? { text: d.page4.funFact.text, source: sourceLineFor(byId.get(d.page4.funFact.sourceId)!), sourceIds: [d.page4.funFact.sourceId] } : undefined,
      moreThisWeek: d.page4.moreThisWeek.map((b) => toBrief(b, byId)),
      feedback: {
        headline: "Tell us what you think",
        text: feedbackUrl() ? "Scan to tell us what you liked, what you didn't, and what you'd add." : "Your feedback shapes next week's edition.",
        url: feedbackUrl(),
      },
      colophon: BRAND.colophon,
    },
  };
}

// Unused headlines fill short lists: page 4's rail printed 65mm short on the
// nineteenth run (user decision, 2026-10-01) and page 3 ~190mm short on the
// twenty-fifth, where the one-story-once guard can also shorten its quick
// hits (user decision, 2026-10-03: fill it). Page 3's quick hits, then page
// 4's "More this week", are topped up with unused web items' own headlines,
// verbatim — nothing is written, so nothing needs checking — skipping any that
// repeat a story already printed (lib/weekRank.ts: storyMatcher, plus a
// stricter shared-words test) or a VC Wire company. Page 3 is "Around the
// web", so never an X post; never an advert, a job thread or a deals post
// either (the first test, 2026-10-03, added "Ask HN: Who is hiring?"). The fit
// step trims each list from the end when it overflows.
// Since 2026-10-25 (user: page 3's one-liners were bare headlines with nothing
// for this reader — celebrity news, French riots): the items chosen for this
// reader come first, then the other candidates ranked by relevance to the
// reader (not in feed order), and the lists stop at 10 and 8, since pages 2-3
// now have picture cards in their rails. (Selected items alone, tried first,
// left R002's second paid run with an almost empty page 3.)
const PAGE3_QUICK_HITS_MAX = 10;
const NOT_NEWS = /^(ask|tell) hn\b|who is hiring|who wants to be hired|^roundtables?:|promo codes?|coupons?|\b\d+% off\b|\bdeals? (of|on|for)\b|buying guide|best .{0,40} deals/i;
const MORE_THIS_WEEK_MAX = 8;
const STOP = new Set(["that", "this", "with", "from", "have", "will", "their", "about", "after", "into", "your", "what", "when", "they", "says", "said", "more", "than", "over", "just", "been", "were", "which"]);
const keyWords = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\p{N}$]+/gu) ?? []).filter((w) => w.length >= 4 && !STOP.has(w)));
export function topUpHeadlines(p: Paper, pool: SourceItem[], byId: Map<string, SourceItem>): { page3: number; page4: number } {
  const units = printedUnits(p);
  const used = new Set(units.flatMap((u) => u.sourceIds));
  const printed = [...units.map((u) => u.headline ?? ""), ...[...used].map((id) => byId.get(id)?.title ?? "")].filter(Boolean).map(keyWords);
  const sameStoryAs = storyMatcher([...byId.values()]);
  const told = units.filter((u) => !u.verbatim).map((u) => printedStory(u.headline ?? u.text, u.sourceIds.map((id) => byId.get(id))));
  const companies = p.front.wire.map((w) => w.company.toLowerCase()).filter((c) => c.length >= 3);
  const latin = /^[\p{Script=Latin}\p{N}\p{P}\p{S}\s]+$/u;
  const fill = (list: BriefItem[], max: number) => {
    let added = 0;
    for (const i of pool) {
      if (list.length >= max) break;
      const title = i.title?.trim() ?? "";
      if (used.has(i.id) || i.source === "x" || title.length < 20 || title.length > 140 || !latin.test(title) || NOT_NEWS.test(title) || isSponsored(i)) continue;
      const words = keyWords(title);
      const repeats = printed.some((w) => [...words].filter((x) => w.has(x)).length >= Math.max(2, Math.ceil(Math.min(words.size, w.size) * 0.4)));
      const story = printedStory(title, [i]);
      if (repeats || told.some((t) => sameStoryAs(t, story)) || companies.some((c) => title.toLowerCase().includes(c))) continue;
      list.push({ lead: "", text: title, source: i.publication ?? i.author, sourceIds: [i.id] });
      used.add(i.id);
      printed.push(words);
      told.push(story);
      added++;
    }
    return added;
  };
  return { page3: fill(p.page3.quickHits, PAGE3_QUICK_HITS_MAX), page4: fill(p.page4.moreThisWeek, MORE_THIS_WEEK_MAX) };
}

export async function buildAIPaper(reader: Reader, items: SourceItem[], opts: EditorialOptions): Promise<EditorialResult> {
  const usage: ApiCallUsage[] = [];
  // What each stage produced, kept for the failure report if the stage fails.
  const debug: Record<string, unknown> = {};
  try {
    const candidates = candidatesFor(reader, items);
    const { selected, usage: selectUsage } = await timed("select", () => selectItems(reader, candidates));
    if (selectUsage) usage.push(selectUsage);
    const byId = new Map(selected.map((i) => [i.id, i]));

    // A thin X night: page 2 becomes honestly-labelled web stories (user decision, 2026-09-26).
    const xPage = selected.filter((i) => i.source === "x" && wordCount(i.text) >= X_POST_MIN_WORDS).length >= MIN_X_POSTS_FOR_X_PAGE;

    // An unusable output (malformed or cut off): only its broken sections are
    // rewritten when the rest is fine; otherwise (or if that fails) the whole
    // paper gets one more call. Raw outputs are kept for diagnosis.
    const retries: Record<string, unknown>[] = [];
    const { draft, usage: writeUsage, shapeIssues } = await timed("write", () => writeWithRepair(
      (stage) => writePaper(reader, selected, { xPage, stage }),
      async (_err, broken, root) => {
        console.warn(`write: ${broken.join(" and ")} unusable — rewriting only ${broken.length > 1 ? "those sections" : "that section"}`);
        retries.push({ stage: "write-repair", sections: broken });
        return rewriteSections(reader, selected, { xPage }, root, broken);
      },
      {
        onProblem: (err) => {
          usage.push(...err.partialUsage);
          retries.push({ stage: "write-problem", error: err.message });
          debug.firstWriteFailure = { error: err.message, ...(err.debug as object | undefined) };
          console.warn(`write: output unusable (${err.message})`);
        },
        onRepairFailed: (err) => {
          if (err instanceof EditorialStageError) usage.push(...err.partialUsage);
          retries.push({ stage: "write-repair-failed", error: String(err) });
          debug.repairFailure = { error: String(err), ...((err as { debug?: object }).debug ?? {}) };
          console.warn(`write: section rewrite failed (${String(err)}) — writing the whole paper once more`);
        },
      }
    ));
    usage.push(writeUsage);
    debug.draft = draft;
    debug.shapeIssues = shapeIssues;
    for (const issue of shapeIssues) console.warn(`write: dropped malformed part — ${issue}`);

    // Lenient: a page lead or deep dive that can't print is left for refill
    // rather than failing the paper; the strict pass below enforces it.
    const lenient = applyGuards(draft, byId, { xPage, lenient: true, pool: items }, usage);
    debug.guards = lenient.actions;
    debug.missing = lenient.missing;
    const refillAudit: Record<string, unknown>[] = [];
    debug.refill = refillAudit;
    let refilled = lenient.draft;
    const { gaps, worthCalling } = findGaps(lenient.draft, lenient.missing, selected, { xPage });
    if (gaps.length) refillAudit.push({ stage: "refill-gaps", called: worthCalling, gaps });
    if (worthCalling) {
      try {
        const r = await timed("refill", () => refillDraft(reader, lenient.draft, lenient.missing, gaps, selected, { xPage }));
        usage.push(r.usage);
        debug.refillOutput = r.output;
        const merged = mergeRefill(lenient.draft, lenient.missing, gaps, r.output, selected);
        refilled = merged.draft;
        refillAudit.push(...merged.notes.map((n) => ({ stage: "refill", ...n })));
      } catch (err) {
        // Best effort: without it the paper prints with its gaps — unless a
        // required slot is missing, in which case the strict pass fails the stage.
        if (err instanceof EditorialStageError) for (const u of err.partialUsage) if (!usage.includes(u)) usage.push(u);
        refillAudit.push({ stage: "refill", action: "failed", detail: String(err) });
        console.warn(`refill failed (${String(err)}) — printing with the gaps`);
      }
    }
    // Still no printable front lead or deep dive after refill: promote a
    // written story rather than lose the whole paper to the fallback edition —
    // a page 2/3 lead to the front, the longest story to the deep dive.
    const recheck = applyGuards(refilled, byId, { xPage, lenient: true, pool: items }, usage);
    debug.guardsAfterRefill = recheck.actions;
    let promoted: Draft | undefined;
    if (recheck.missing.includes("front.lead")) {
      promoted = promoteToFrontLead(recheck.draft);
      if (promoted) {
        refillAudit.push({ stage: "front-lead-promoted", headline: promoted.front.lead.headline, sourceIds: promoted.front.lead.sourceIds });
        console.warn(`front lead: none printable after refill — promoted "${promoted.front.lead.headline}"`);
      }
    }
    if (recheck.missing.includes("page4.deepDive")) {
      const next = promoteToDeepDive(promoted ?? recheck.draft);
      if (next) {
        promoted = next;
        refillAudit.push({ stage: "deep-dive-promoted", headline: next.page4.deepDive.headline, sourceIds: next.page4.deepDive.sourceIds });
        console.warn(`deep dive: none printable after refill — promoted "${next.page4.deepDive.headline}"`);
      }
    }
    if (promoted) refilled = promoted;
    const first = applyGuards(refilled, byId, { xPage, pool: items }, usage);
    const checked = await timed("fact-check", () => factCheckDraft(first.draft, byId));
    usage.push(...checked.usage);
    // Again after fact-check: its revisions must meet the same exact rules.
    const second = applyGuards(checked.draft, byId, { xPage, pool: items }, usage);

    const paper = assemble(second.draft, byId, reader, { ...opts, xPage });
    // The reader's selected items first, then other candidates, most relevant to this reader first.
    const chosen = new Set(selected.map((i) => i.id));
    const interests = keywordsFrom(reader.interests);
    const rest = candidates
      .filter((i) => !chosen.has(i.id))
      .map((i, n) => ({ i, n, s: weekScore(i, interests) }))
      .sort((a, b) => b.s - a.s || a.n - b.n)
      .map((x) => x.i);
    const toppedUp = topUpHeadlines(paper, [...selected, ...rest], new Map(items.map((i) => [i.id, i])));
    if (toppedUp.page3 || toppedUp.page4) console.log(`  unused headlines added (the fit keeps what fits): page 3 quick hits ${toppedUp.page3}, more this week ${toppedUp.page4}`);

    // The picture desk (user decision, 2026-10-01): best relevant picture per
    // slot, from the stories' own sources or found online, approved by Claude.
    // Never fails the paper: without it, the pipeline places own pictures.
    const pictureAudit: Record<string, unknown>[] = [];
    let picturesPlaced = false;
    if (opts.images && opts.engine && process.env.PICTURE_DESK?.trim().toLowerCase() !== "off") {
      try {
        const desk = await timed("picture desk", () => pictureDesk(paper, byId, opts.images!, opts.engine!));
        usage.push(...desk.usage);
        pictureAudit.push(...desk.audit);
        picturesPlaced = true;
        console.log(`  picture desk: ${desk.placed.length} picture(s) — ${desk.placed.join(" · ")}`);
      } catch (err) {
        pictureAudit.push({ stage: "picture-desk", action: "failed", detail: String(err) });
        console.warn(`picture desk failed (${String(err)}) — using the stories' own pictures`);
      }
    }
    return {
      picturesPlaced,
      paper,
      factCheck: { totalStories: checked.checkedUnits, revisedStories: checked.changedUnits },
      factCheckAudit: [
        ...retries,
        ...shapeIssues.map((issue) => ({ stage: "shape-check", issue })),
        ...lenient.actions.map((a) => ({ stage: "guards", ...a })),
        ...refillAudit,
        ...first.actions.map((a) => ({ stage: "guards-after-refill", ...a })),
        ...checked.entries.map((e) => ({ stage: "fact-check", ...e })),
        ...second.actions.map((a) => ({ stage: "guards-after-fact-check", ...a })),
        ...pictureAudit,
      ],
      usage,
      debug,
    };
  } catch (err) {
    if (err instanceof EditorialStageError) {
      // Merge the failed call's usage with what earlier stages already billed.
      for (const u of err.partialUsage) if (!usage.includes(u)) usage.push(u);
      // Keep what the failing stage saved too (e.g. the writer's raw output).
      throw new EditorialStageError(err.message, usage, { ...debug, ...(err.debug as object | undefined) });
    }
    throw new EditorialStageError(err instanceof Error ? err.message : String(err), usage, debug);
  }
}
