import type { CheckResult, FactCheckStats, SourceItem } from "../types/index.js";
import { pictureCoverage, PICTURE_COVERAGE_TARGET } from "../lib/images.js";
import type { Paper } from "../render/v2/types.js";
import { SENSITIVE_PATTERNS } from "../lib/text.js";
import { itemStories, printedStory, storyMatcher } from "../lib/weekRank.js";

// Per-paper automated checks for the Atomik News layout (the brief's
// "Quality and evals": automated checks act as the editor, since nobody can
// read every paper). Any failure is recorded with the issue; the critical
// ones (page count, unfitted modules, non-bundled fonts, missing lead) make
// pipeline.ts rebuild the paper as the fallback edition.

const HEADLINE_MAX_LEN = 120;
const FACT_CHECK_REVISION_RATE_LIMIT = 0.3; // brief: "removed less than a set share of claims"
// A module with more empty space than this at the bottom reads as a hole in
// the page (40mm is ~6 lines of body text in a column). Not critical: the
// paper still prints, but the operator should see it.
export const UNDERFILL_LIMIT_MM = 40;

export interface RenderFacts {
  pageCount: number;
  unresolvedModules: string[]; // "page2:stories" — still overflowing after the fit step
  foreignFonts: string[]; // fonts in the PDF that aren't the bundled design fonts
  moduleSpace: { module: string; spareMm: number }[]; // "page3:stories" — empty space left after the fit step
}

interface Unit {
  path: string;
  headline?: string;
  text: string;
  sourceIds: string[];
  verbatim?: boolean; // a pull quote: must appear word for word in its source
}

// Every printed unit of the paper, with where it sits.
export function printedUnits(p: Paper): Unit[] {
  const units: Unit[] = [];
  const story = (path: string, s: { headline: string; dek?: string; paragraphs: string[]; sourceIds?: string[] } | undefined) => {
    if (s && (s.paragraphs.length || s.sourceIds?.length)) units.push({ path, headline: s.headline, text: [s.dek, ...s.paragraphs].filter(Boolean).join(" "), sourceIds: s.sourceIds ?? [] });
  };
  const briefs = (path: string, list: { lead: string; text: string; sourceIds?: string[] }[]) =>
    list.forEach((b, i) => units.push({ path: `${path}[${i}]`, text: `${b.lead} ${b.text}`.trim(), sourceIds: b.sourceIds ?? [] }));

  story("front.lead", p.front.lead);
  p.front.feed.forEach((s, i) => story(`front.feed[${i}]`, s));
  story("front.anchor", p.front.anchor);
  p.front.stories?.forEach((s, i) => story(`front.stories[${i}]`, s));
  p.front.stats.forEach((s, i) => units.push({ path: `front.stats[${i}]`, text: `${s.label} ${s.value} ${s.note}`, sourceIds: s.sourceIds ?? [] }));
  p.front.wire.forEach((w, i) => units.push({ path: `front.wire[${i}]`, text: `${w.company} ${w.amount ?? ""} ${w.meta} ${w.note}`, sourceIds: w.sourceIds ?? [] }));
  briefs("front.inBrief", p.front.inBrief);
  if (p.front.shortVersion) units.push({ path: "front.shortVersion", text: p.front.shortVersion.items.join(" "), sourceIds: p.front.shortVersion.sourceIds ?? [] });
  // A house ad is our own copy, not reporting; a pull quote in the ad slot is sourced and verbatim like any quote.
  if (p.front.adSlot?.kind === "quote") units.push({ path: "front.adSlot", text: p.front.adSlot.quote, sourceIds: p.front.adSlot.sourceIds ?? [], verbatim: true });
  for (const [key, page] of [["page2", p.page2], ["page3", p.page3]] as const) {
    story(`${key}.lead`, page.lead);
    page.stories.forEach((s, i) => story(`${key}.stories[${i}]`, s));
    page.rail?.forEach((s, i) => story(`${key}.rail[${i}]`, s));
    if (page.quote) units.push({ path: `${key}.quote`, text: page.quote.quote, sourceIds: page.quote.sourceIds ?? [], verbatim: true });
    briefs(`${key}.quickHits`, page.quickHits);
  }
  story("page4.deepDive", p.page4.deepDive);
  p.page4.stories?.forEach((s, i) => story(`page4.stories[${i}]`, s));
  p.page4.worthWatching.forEach((s, i) => story(`page4.worthWatching[${i}]`, s));
  if (p.page4.funFact) units.push({ path: "page4.funFact", text: p.page4.funFact.text, sourceIds: p.page4.funFact.sourceIds ?? [] });
  briefs("page4.moreThisWeek", p.page4.moreThisWeek);
  return units;
}

const norm = (s: string) =>
  s
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

export function runPaperChecks(p: Paper, render: RenderFacts, itemsById: Map<string, SourceItem>, factCheck?: FactCheckStats): CheckResult[] {
  const units = printedUnits(p);
  const results: CheckResult[] = [];

  results.push({ name: "exactly-4-pages", passed: render.pageCount === 4, detail: `rendered PDF has ${render.pageCount} page(s)` });
  results.push({
    name: "everything-fits",
    passed: render.unresolvedModules.length === 0,
    detail: render.unresolvedModules.length ? `still overflowing after the fit step: ${render.unresolvedModules.join(", ")}` : undefined,
  });
  results.push({
    name: "bundled-fonts-only",
    passed: render.foreignFonts.length === 0,
    detail: render.foreignFonts.length ? `non-bundled fonts embedded (some text used a system font): ${render.foreignFonts.join(", ")}` : undefined,
  });

  const holes = render.moduleSpace.filter((m) => m.spareMm > UNDERFILL_LIMIT_MM);
  results.push({
    name: "pages-filled",
    passed: holes.length === 0,
    detail: holes.length ? `modules with over ${UNDERFILL_LIMIT_MM}mm empty (summed over empty columns): ${holes.map((m) => `${m.module} ${Math.round(m.spareMm)}mm`).join(", ")}` : undefined,
  });

  // User decision, 2026-10-01: "if there are 20 stories, at least 15 should have a picture". Reported, never blocks a paper.
  const cover = pictureCoverage(p);
  results.push({
    name: "picture-coverage",
    passed: cover.share >= PICTURE_COVERAGE_TARGET,
    detail: `${cover.withPicture} of ${cover.stories} printed stories have a picture (${Math.round(cover.share * 100)}%; target ${Math.round(PICTURE_COVERAGE_TARGET * 100)}%)`,
  });

  for (const [path, lead] of [["front.lead", p.front.lead], ["page2.lead", p.page2.lead], ["page3.lead", p.page3.lead], ["page4.deepDive", p.page4.deepDive]] as const) {
    const empty = lead.paragraphs.join("").trim() === "" || !(lead.sourceIds?.length);
    results.push({ name: `has-content:${path}`, passed: !empty, detail: empty ? "empty or unsourced" : undefined });
  }

  for (const u of units) {
    const missing = u.sourceIds.filter((id) => !itemsById.has(id));
    const passed = u.sourceIds.length > 0 && missing.length === 0;
    if (!passed) results.push({ name: `sourced:${u.path}`, passed, detail: u.sourceIds.length === 0 ? "no sourceIds" : `sourceIds not in the fetched items: ${missing.join(", ")}` });
  }
  results.push({ name: "all-items-sourced", passed: !results.some((r) => r.name.startsWith("sourced:")), detail: `${units.length} printed units checked` });

  for (const u of units.filter((x) => x.verbatim)) {
    const found = u.sourceIds.some((id) => norm(itemsById.get(id)?.text ?? "").includes(norm(u.text)));
    results.push({ name: `quote-verbatim:${u.path}`, passed: found, detail: found ? undefined : `quote not found word for word in its source: "${u.text.slice(0, 60)}"` });
  }

  const headlines = units.map((u) => u.headline?.trim().toLowerCase()).filter((h): h is string => Boolean(h));
  const dupes = headlines.length - new Set(headlines).size;
  results.push({ name: "no-duplicate-headlines", passed: dupes === 0, detail: dupes ? `${dupes} duplicate headline(s)` : undefined });

  // One story, once (lib/weekRank.ts): the guards drop a piece retelling a
  // story a bigger slot tells; this reports any that still print. Quotes and
  // the deep dive may bring related items together. Reported, never blocks a paper.
  const sameStoryAs = storyMatcher([...itemsById.values()]);
  const pieces = units
    .filter((u) => !u.verbatim && !/^(front\.(stats|wire|shortVersion)|page4\.(deepDive|funFact))/.test(u.path))
    .map((u) => ({ path: u.path, story: printedStory(u.headline ?? u.text, u.sourceIds.map((id) => itemsById.get(id))) }));
  // The deep dive brings related items together, but a smaller piece retelling one of its items' stories is a repeat.
  const deepDive = itemStories((p.page4.deepDive.sourceIds ?? []).map((id) => itemsById.get(id)));
  const retold = pieces.flatMap((piece, j) => {
    const first = pieces.slice(0, j).find((q) => sameStoryAs(q.story, piece.story));
    if (first) return [`${piece.path} retells ${first.path}`];
    return deepDive.some((d) => sameStoryAs(d, piece.story)) ? [`${piece.path} retells page4.deepDive`] : [];
  });
  results.push({ name: "one-story-once", passed: retold.length === 0, detail: retold.length ? retold.join("; ") : undefined });

  const long = units.filter((u) => (u.headline?.length ?? 0) > HEADLINE_MAX_LEN);
  results.push({ name: "headline-length", passed: long.length === 0, detail: long.length ? long.map((u) => `${u.path} (${u.headline!.length} chars)`).join(", ") : undefined });

  // Printed pages can be seen by other people: the sensitive-content filter
  // that runs on email before any LLM runs again on the final text (brief).
  const sensitive = units.flatMap((u) => {
    const hit = SENSITIVE_PATTERNS.find((re) => re.test(`${u.headline ?? ""} ${u.text}`));
    return hit ? [`${u.path} matched ${hit}`] : [];
  });
  results.push({ name: "no-sensitive-content", passed: sensitive.length === 0, detail: sensitive.length ? sensitive.join("; ") : undefined });

  const badUrls = units.flatMap((u) =>
    u.sourceIds.flatMap((id) => {
      const url = itemsById.get(id)?.url;
      if (!url) return [];
      try {
        const parsed = new URL(url);
        return parsed.protocol === "http:" || parsed.protocol === "https:" ? [] : [url];
      } catch {
        return [url];
      }
    })
  );
  results.push({ name: "qr-urls-valid", passed: badUrls.length === 0, detail: badUrls.length ? `invalid: ${badUrls.join(", ")}` : undefined });

  if (!factCheck) {
    results.push({ name: "fact-check-removal-rate", passed: true, skipped: true, detail: "no AI writing in this paper (source text only) — nothing to fact-check" });
  } else {
    const rate = factCheck.totalStories === 0 ? 0 : factCheck.revisedStories / factCheck.totalStories;
    results.push({
      name: "fact-check-removal-rate",
      passed: rate <= FACT_CHECK_REVISION_RATE_LIMIT,
      detail: `${factCheck.revisedStories}/${factCheck.totalStories} units needed a fact-check change (${Math.round(rate * 100)}%, limit ${Math.round(FACT_CHECK_REVISION_RATE_LIMIT * 100)}%)`,
    });
  }
  return results;
}

// Failures that mean the paper must not print as-is: pipeline.ts rebuilds it as the fallback edition.
export function criticalFailure(results: CheckResult[]): string | undefined {
  const critical = results.find((r) => !r.passed && !r.skipped && /^(exactly-4-pages|everything-fits|bundled-fonts-only|has-content:front\.lead)/.test(r.name));
  return critical ? `${critical.name}: ${critical.detail ?? "failed"}` : undefined;
}
