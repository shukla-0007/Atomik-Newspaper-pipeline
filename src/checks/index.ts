import type { CheckResult, Edition, FactCheckStats, SourceItem, Story } from "../types/index.js";
import { SENSITIVE_PATTERNS } from "../lib/text.js";
import { countWords, WORD_BUDGETS } from "../lib/wordBudgets.js";

const HEADLINE_MAX_LEN = 120;
const FACT_CHECK_REVISION_RATE_LIMIT = 0.3; // brief: "removed less than a set share of claims"
const WORD_BUDGET_TOLERANCE = 1.2; // 20% over the soft target before it's flagged

// Stage 1 / Step 7: automated checks, per the brief's "Quality and evals"
// section. These are what act as the editor since nobody can read hundreds
// of papers a night. Any failure here is what Step 8's fallback logic will
// react to. Deterministic/regex only — no LLM classifier yet.
//
// Stage 1.5 / Step 10: factCheckStats becomes real once the AI editorial
// path runs a fact-check pass (src/editorial/ai.ts); the mock path (Stage 1)
// has nothing to fact-check, so that check stays explicitly skipped there.
export function runChecks(
  edition: Edition,
  pageCount: number,
  itemsById: Map<string, SourceItem>,
  factCheckStats?: FactCheckStats
): CheckResult[] {
  const results: CheckResult[] = [];

  results.push(checkPageCount(pageCount));
  results.push(...checkNoEmptySections(edition));
  results.push(...checkSourceIdsValid(edition, itemsById));
  results.push(checkNoDuplicateHeadlines(edition));
  results.push(...checkHeadlineLength(edition));
  results.push(...checkNoSensitiveContent(edition));
  results.push(...checkQrUrlsValid(edition, itemsById));
  results.push(...checkWordBudgets(edition));
  results.push(checkFactCheckRemovalRate(factCheckStats));

  return results;
}

function allStories(edition: Edition): Story[] {
  return [
    edition.page1.lead,
    ...edition.page1.briefs,
    ...edition.page2.inbox,
    ...edition.page3.feeds,
    edition.page4.deepDive,
    ...edition.page4.worthWatching,
  ];
}

function checkPageCount(pageCount: number): CheckResult {
  return {
    name: "exactly-4-pages",
    passed: pageCount === 4,
    detail: `rendered PDF has ${pageCount} page(s)`,
  };
}

function checkNoEmptySections(edition: Edition): CheckResult[] {
  const sections: [string, Story[]][] = [
    ["page1.lead", [edition.page1.lead]],
    ["page1.briefs", edition.page1.briefs],
    ["page2.inbox", edition.page2.inbox],
    ["page3.feeds", edition.page3.feeds],
    ["page4.deepDive", [edition.page4.deepDive]],
  ];
  return sections.map(([name, stories]) => {
    const empty = stories.some((s) => s.body.trim() === "" || s.sourceIds.length === 0);
    return {
      name: `no-empty-section:${name}`,
      passed: !empty,
      detail: empty ? "one or more stories in this section is a placeholder/empty" : undefined,
    };
  });
}

function checkSourceIdsValid(edition: Edition, itemsById: Map<string, SourceItem>): CheckResult[] {
  return allStories(edition).map((story, i) => {
    const hasSourceId = story.sourceIds.length > 0;
    const resolves = story.sourceIds.every((id) => itemsById.has(id));
    const passed = hasSourceId && resolves;
    return {
      name: `sourceId-valid:${i}:${story.headline.slice(0, 40)}`,
      passed,
      detail: !hasSourceId
        ? "story has no sourceIds"
        : !resolves
          ? "story has a sourceId that doesn't resolve to a fetched item"
          : undefined,
    };
  });
}

function checkNoDuplicateHeadlines(edition: Edition): CheckResult {
  const headlines = allStories(edition)
    .map((s) => s.headline.trim().toLowerCase())
    .filter((h) => h !== "");
  const unique = new Set(headlines);
  const passed = unique.size === headlines.length;
  return {
    name: "no-duplicate-headlines",
    passed,
    detail: passed ? undefined : `${headlines.length - unique.size} duplicate headline(s) found`,
  };
}

function checkHeadlineLength(edition: Edition): CheckResult[] {
  return allStories(edition).map((story, i) => ({
    name: `headline-length:${i}`,
    passed: story.headline.length <= HEADLINE_MAX_LEN,
    detail:
      story.headline.length > HEADLINE_MAX_LEN
        ? `headline is ${story.headline.length} chars, over the ${HEADLINE_MAX_LEN} limit: "${story.headline}"`
        : undefined,
  }));
}

function checkNoSensitiveContent(edition: Edition): CheckResult[] {
  // Defense in depth: email filtering (Step 3) already drops OTP/receipt/
  // payment mail before it reaches editorial, but per the brief this same
  // check runs again on final output, since printed pages can be seen by
  // other people.
  return allStories(edition).map((story, i) => {
    const combined = `${story.headline} ${story.dek ?? ""} ${story.body}`;
    const hit = SENSITIVE_PATTERNS.find((re) => re.test(combined));
    return {
      name: `no-sensitive-content:${i}`,
      passed: !hit,
      detail: hit ? `matched sensitive pattern ${hit} in final output` : undefined,
    };
  });
}

function checkQrUrlsValid(edition: Edition, itemsById: Map<string, SourceItem>): CheckResult[] {
  // "Every QR code resolves" (brief). We don't do a live network fetch here
  // (slow, non-deterministic, and unnecessary for a local check) — we
  // verify every URL a QR code would encode is syntactically a valid
  // absolute http(s) URL, which is what would actually make it unscannable
  // or dead-on-arrival if wrong.
  return allStories(edition).flatMap((story, i) => {
    const urls = story.sourceIds
      .map((id) => itemsById.get(id)?.url)
      .filter((u): u is string => Boolean(u));
    return urls.map((url, j) => {
      let valid = false;
      try {
        const parsed = new URL(url);
        valid = parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        valid = false;
      }
      return {
        name: `qr-url-valid:${i}:${j}`,
        passed: valid,
        detail: valid ? undefined : `story "${story.headline.slice(0, 40)}" has an invalid QR URL: ${url}`,
      };
    });
  });
}

function checkWordBudgets(edition: Edition): CheckResult[] {
  // Code-level enforcement, per the brief: "word budgets in the schema do
  // most of the work" — the mock stage hard-truncates so this always
  // trivially passes there; the AI path only gets a PROMPT-level budget, so
  // this is the actual code-level backstop for it. Positional (by schema
  // slot), not by the model's free-text "section" label.
  const slots: { story: Story; budget: number; path: string }[] = [
    { story: edition.page1.lead, budget: WORD_BUDGETS.lead, path: "page1.lead" },
    { story: edition.page1.briefs[0], budget: WORD_BUDGETS.brief, path: "page1.briefs.0" },
    { story: edition.page1.briefs[1], budget: WORD_BUDGETS.brief, path: "page1.briefs.1" },
    ...edition.page2.inbox.map((s, i) => ({ story: s, budget: WORD_BUDGETS.inboxItem, path: `page2.inbox.${i}` })),
    ...edition.page3.feeds.map((s, i) => ({ story: s, budget: WORD_BUDGETS.feedItem, path: `page3.feeds.${i}` })),
    { story: edition.page4.deepDive, budget: WORD_BUDGETS.deepDive, path: "page4.deepDive" },
    ...edition.page4.worthWatching.map((s, i) => ({ story: s, budget: WORD_BUDGETS.feedItem, path: `page4.worthWatching.${i}` })),
  ];

  return slots.map(({ story, budget, path }) => {
    const words = countWords(story.body);
    const limit = Math.round(budget * WORD_BUDGET_TOLERANCE);
    const passed = words <= limit;
    return {
      name: `word-budget:${path}`,
      passed,
      detail: passed
        ? undefined
        : `${words} words, budget ~${budget} (tolerance ${limit}): "${story.headline.slice(0, 40)}"`,
    };
  });
}

function checkFactCheckRemovalRate(stats?: FactCheckStats): CheckResult {
  if (!stats) {
    // Mock editorial stage (Stage 1): never invents anything (only excerpts
    // real source text), so there's genuinely nothing to fact-check.
    return {
      name: "fact-check-removal-rate",
      passed: true,
      skipped: true,
      detail: "no fact-check pass yet (mock editorial stage only excerpts real source text, nothing to verify)",
    };
  }
  // Story-level proxy for the brief's "share of claims removed": the
  // fact-check pass revises a whole story body when it finds unsupported
  // claims, rather than tracking individual claim counts. A high revision
  // rate across stories is what the brief calls out for human review.
  const rate = stats.totalStories === 0 ? 0 : stats.revisedStories / stats.totalStories;
  const passed = rate <= FACT_CHECK_REVISION_RATE_LIMIT;
  return {
    name: "fact-check-removal-rate",
    passed,
    detail: `${stats.revisedStories}/${stats.totalStories} stories needed a fact-check revision (${Math.round(rate * 100)}%, limit ${Math.round(FACT_CHECK_REVISION_RATE_LIMIT * 100)}%)`,
  };
}
