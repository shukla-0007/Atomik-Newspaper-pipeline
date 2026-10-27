import type { BriefItem, Paper, SectionPage, StoryBlock } from "../render/v2/types.js";
import type { Reader, SourceItem } from "../types/index.js";
import { itemStories, printedStory, storyMatcher, type PrintedStory } from "./weekRank.js";
import { endsUnfinished } from "./sentences.js";
import { asBrief } from "./arrange.js";
import { topUpLists, type TopUpList } from "./topUp.js";
import { UNDERFILL_LIMIT_MM } from "../checks/paper.js";
import { webPage2Intro, windowLabel } from "../render/v2/brand.js";
import { lookbackHours } from "../ingest/config.js";

// The release gate (2026-10-26, Status item 68: "we need to do this perfectly
// so that in production people don't face these problems"). It runs on the
// paper AS PRINTED — after arranging, the fit and shortening, where every
// earlier stage has had its say — checks the rules code can check, repairs
// what it finds, and the pipeline fits the paper again (lib/pipeline.ts).
// Every earlier check either ran before the content last moved, or only
// reported. Rules:
//
//   repeat      one story, once (hard): a piece telling a story an earlier,
//               bigger piece tells — the same item, the same story id
//               (lib/stories.ts), or the same story by the word test. The
//               later one goes; a page lead is replaced by its page's first card.
//   unfinished  no text stops mid-sentence (hard): "…", or a title with no name
//               after it ("with Sen."). A card becomes a one-liner from its
//               first whole sentence (or its headline); a one-liner is dropped.
//   question    a one-liner is a statement, never a question (hard): dropped.
//   page2-label page 2's line under the running head is true for this reader
//               (hard): no "Not enough from your X feed" without an X account.
//   hole        a column with more than UNDERFILL_LIMIT_MM empty (soft): the
//               page's one-liner list is topped up with unused headlines.
//
// A hard rule still broken after the repairs holds the paper: it's saved, but
// the reader isn't emailed and the operator is told (lib/pipeline.ts, alerts).
// Only removes, moves and adds verbatim headlines — never writes anything.

export type GateRule = "repeat" | "unfinished" | "question" | "page2-label" | "hole";

export interface GateFinding {
  rule: GateRule;
  path: string; // where it prints, e.g. "page3.stories[1]" or "page4:rail"
  detail: string;
  hard: boolean;
  key?: string; // the piece's headline or one-liner text, to find it again before the fit
}

export interface GateContext {
  itemsById: Map<string, SourceItem>;
  reader: Reader;
  /** Unprinted items for topping up lists, most relevant first. */
  pool?: SourceItem[];
}

type Kind = "lead" | "deep" | "card" | "wire" | "brief" | "fact";
interface Piece {
  path: string;
  kind: Kind;
  key: string;
  ids: string[];
  stories: PrintedStory[];
  text: string; // its last printed text, for the unfinished rule
}

const lastText = (s: StoryBlock) => s.paragraphs?.[s.paragraphs.length - 1] ?? "";

/** Every piece the repeat rule compares, the biggest first (the order a story is owned in). */
function pieces(p: Paper, byId: Map<string, SourceItem>): Piece[] {
  const out: Piece[] = [];
  const items = (ids: string[] | undefined) => (ids ?? []).map((id) => byId.get(id));
  const story = (path: string, kind: Kind, s: StoryBlock | undefined) => {
    if (!s || (!s.paragraphs?.length && !s.sourceIds?.length)) return;
    const ids = s.sourceIds ?? [];
    out.push({ path, kind, key: s.headline, ids, stories: kind === "deep" ? itemStories(items(ids)) : [printedStory(s.headline, items(ids))], text: lastText(s) });
  };
  const brief = (path: string, b: BriefItem) => {
    const ids = b.sourceIds ?? [];
    out.push({ path, kind: "brief", key: b.text, ids, stories: [printedStory(`${b.lead} ${b.text}`.trim(), items(ids))], text: b.text });
  };
  story("front.lead", "lead", p.front.lead);
  story("page4.deepDive", "deep", p.page4.deepDive);
  story("page2.lead", "lead", p.page2.lead);
  story("page3.lead", "lead", p.page3.lead);
  p.front.stories?.forEach((s, i) => story(`front.stories[${i}]`, "card", s));
  p.front.feed.forEach((s, i) => story(`front.feed[${i}]`, "card", s));
  story("front.anchor", "card", p.front.anchor);
  for (const k of ["page2", "page3"] as const) {
    p[k].stories.forEach((s, i) => story(`${k}.stories[${i}]`, "card", s));
    p[k].rail?.forEach((s, i) => story(`${k}.rail[${i}]`, "card", s));
  }
  p.page4.stories?.forEach((s, i) => story(`page4.stories[${i}]`, "card", s));
  p.front.wire.forEach((w, i) =>
    out.push({ path: `front.wire[${i}]`, kind: "wire", key: w.company, ids: w.sourceIds ?? [], stories: [printedStory(`${w.company} ${w.note}`, items(w.sourceIds))], text: w.note })
  );
  p.front.inBrief.forEach((b, i) => brief(`front.inBrief[${i}]`, b));
  for (const k of ["page2", "page3"] as const) p[k].quickHits.forEach((b, i) => brief(`${k}.quickHits[${i}]`, b));
  p.page4.moreThisWeek.forEach((b, i) => brief(`page4.moreThisWeek[${i}]`, b));
  if (p.page4.funFact) {
    const f = p.page4.funFact;
    out.push({ path: "page4.funFact", kind: "fact", key: f.text, ids: f.sourceIds ?? [], stories: [printedStory(f.text, items(f.sourceIds))], text: f.text });
  }
  return out;
}

/** What the reader is told on page 2 when it isn't the X page. */
function expectedPage2Intro(p: Paper, ctx: GateContext): string | undefined {
  if (p.page2.label === "From your X feed") return undefined;
  if (/unavailable this week/.test(p.page2.intro ?? "")) return undefined; // the fallback's own, true line
  const readerHasX = Boolean(ctx.reader.xHandle) || [...ctx.itemsById.values()].some((i) => i.source === "x");
  return webPage2Intro({ readerHasX, webWindow: windowLabel(Math.max(lookbackHours("rss"), lookbackHours("youtube"))) });
}

/** The rules, on the paper as printed. `space` is each module's empty space after the fit ("page3:main"). */
export function gateFindings(printed: Paper, ctx: GateContext, space: { module: string; spareMm: number }[] = []): GateFinding[] {
  const findings: GateFinding[] = [];
  const all = pieces(printed, ctx.itemsById);
  const same = storyMatcher([...ctx.itemsById.values()]);

  // repeat: each piece against every bigger one before it.
  const kept: Piece[] = [];
  for (const piece of all) {
    const earlier = kept.find((k) => piece.ids.some((id) => k.ids.includes(id)) || k.stories.some((a) => piece.stories.some((b) => same(a, b))));
    if (earlier) {
      const shared = piece.ids.find((id) => earlier.ids.includes(id));
      const why = shared ? `cites ${shared}, also in ${earlier.path}` : `tells the story of ${earlier.path} (${(earlier.stories.map((a) => piece.stories.map((b) => same(a, b)).find(Boolean)).find(Boolean) ?? []).join(", ")})`;
      findings.push({ rule: "repeat", path: piece.path, detail: why, hard: true, key: piece.key });
      continue; // a dropped piece owns nothing
    }
    kept.push(piece);
  }

  // unfinished, question.
  for (const piece of all) {
    if (piece.kind !== "wire" && endsUnfinished(piece.text)) findings.push({ rule: "unfinished", path: piece.path, detail: `ends "${piece.text.slice(-40)}"`, hard: true, key: piece.key });
    if (piece.kind === "brief" && /\?["”’)]?\s*$/.test(piece.text)) findings.push({ rule: "question", path: piece.path, detail: `a question, not a statement: "${piece.text.slice(0, 60)}"`, hard: true, key: piece.key });
  }

  // page 2's line.
  const want = expectedPage2Intro(printed, ctx);
  if (want !== undefined && printed.page2.intro !== want) findings.push({ rule: "page2-label", path: "page2.intro", detail: `"${printed.page2.intro ?? ""}" should be "${want}"`, hard: true });

  // holes.
  for (const m of space) if (m.spareMm > UNDERFILL_LIMIT_MM) findings.push({ rule: "hole", path: m.module, detail: `${Math.round(m.spareMm)}mm empty`, hard: false });
  return findings;
}

// ---- repairs ----

/** A path like "page3.stories[1]" as its page, field and index. */
function parsePath(path: string): { page: "front" | "page2" | "page3" | "page4"; field: string; index?: number } {
  const m = /^(front|page2|page3|page4)\.(\w+)(?:\[(\d+)\])?$/.exec(path);
  if (!m) throw new Error(`gate: unknown path ${path}`);
  return { page: m[1] as "front" | "page2" | "page3" | "page4", field: m[2], index: m[3] === undefined ? undefined : Number(m[3]) };
}

const LIST_OF: Record<string, TopUpList> = { front: "front.inBrief", page2: "page2.quickHits", page3: "page3.quickHits", page4: "page4.moreThisWeek" };
function listFor(p: Paper, page: string): BriefItem[] {
  return page === "front" ? p.front.inBrief : page === "page2" ? p.page2.quickHits : page === "page3" ? p.page3.quickHits : p.page4.moreThisWeek;
}
// How many more headlines one hole repair may add to a page's list.
const HOLE_TOP_UP = 8;

/**
 * Repairs `source` (the paper before the fit — what pipeline.ts fits again) for
 * the findings on its printed version. A piece is found again by its headline
 * or one-liner text, since the fit drops pieces and shifts indexes. Returns the
 * repaired copy and what was done, or `changed: false` when nothing could be.
 */
export function repairPaper(source: Paper, findings: GateFinding[], ctx: GateContext): { paper: Paper; notes: string[]; changed: boolean } {
  const p: Paper = structuredClone(source);
  const notes: string[] = [];
  const done = new Set<string>();
  for (const f of findings) {
    if (f.rule === "hole" || f.rule === "page2-label") continue;
    if (!f.key || done.has(`${f.path}|${f.key}`)) continue;
    done.add(`${f.path}|${f.key}`);
    const { page, field } = parsePath(f.path);
    const container = p[page] as unknown as Record<string, unknown>;
    const why = `${f.rule}: ${f.detail}`;

    if (field === "lead" && (page === "page2" || page === "page3")) {
      // A page lead is replaced by its page's first card (rail cards rank after the first row).
      const sp = p[page] as SectionPage;
      const next = sp.stories.shift() ?? sp.rail?.shift();
      if (!next) {
        notes.push(`${f.path}: can't repair (${why}) — nothing on the page can replace it`);
        continue;
      }
      sp.lead = next;
      notes.push(`${f.path}: replaced by "${next.headline}" (${why})`);
      continue;
    }
    if (field === "lead" || field === "deepDive") {
      notes.push(`${f.path}: can't repair (${why})`);
      continue;
    }
    if (field === "funFact") {
      delete p.page4.funFact;
      notes.push(`page4.funFact: left out (${why})`);
      continue;
    }
    const list = container[field] as unknown[] | undefined;
    if (!Array.isArray(list)) continue;
    const at = list.findIndex((x) => {
      const o = x as { headline?: string; text?: string; company?: string };
      return o.headline === f.key || o.text === f.key || o.company === f.key;
    });
    if (at < 0) continue;
    const [gone] = list.splice(at, 1) as [StoryBlock | BriefItem];
    if (f.rule === "unfinished" && "headline" in gone) {
      // A card that couldn't end on a whole sentence: its first whole sentence (or headline) as a one-liner.
      const line = asBrief(gone);
      if (!endsUnfinished(line.text)) {
        listFor(p, page).unshift(line);
        notes.push(`${f.path}: "${gone.headline}" printed as a one-liner (${why})`);
        continue;
      }
    }
    notes.push(`${f.path}: "${f.key.slice(0, 60)}" left out (${why})`);
  }

  // page 2's line.
  const want = expectedPage2Intro(p, ctx);
  if (findings.some((f) => f.rule === "page2-label") && want !== undefined && p.page2.intro !== want) {
    p.page2.intro = want;
    notes.push(`page2.intro: set to "${want}"`);
  }

  // holes: the page's one-liner list, topped up with unused headlines.
  const holePages = [...new Set(findings.filter((f) => f.rule === "hole").map((f) => f.path.split(":")[0]))];
  if (holePages.length && ctx.pool?.length) {
    const targets = holePages
      .filter((page) => page !== "page2" || p.page2.label !== "From your X feed") // an X page takes no web headlines
      .map((page) => ({ list: LIST_OF[page], max: listFor(p, page).length + HOLE_TOP_UP }))
      .filter((t) => t.list);
    if (targets.length) {
      const added = topUpLists(p, ctx.pool, ctx.itemsById, targets);
      for (const [list, n] of Object.entries(added)) if (n) notes.push(`${list}: ${n} unused headline(s) added to fill the page`);
    }
  }
  return { paper: p, notes, changed: notes.some((n) => !/can't repair/.test(n)) };
}

/** A one-line summary of hard findings, for the held reason and the alert. */
export function holdReason(findings: GateFinding[]): string | undefined {
  const hard = findings.filter((f) => f.hard);
  return hard.length ? hard.map((f) => `${f.rule} at ${f.path} (${f.detail})`).join("; ") : undefined;
}
