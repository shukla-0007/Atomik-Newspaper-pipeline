import type { SourceItem } from "../../types/index.js";
import type { BriefItem, Paper, Stat, StoryBlock, WireItem } from "./types.js";
import { escapeHtml } from "./text.js";

// The edition's links page (user decisions, 2026-09-29/30): most printed items —
// page stories, briefs, the VC Wire, stats — had no way for a reader to reach
// the full story. Each item gets a small number ([7]), numbered afresh on each
// page in reading order. Every page carries ONE QR code, in its footer, and all
// of them open the same page: every link in the edition, grouped by page, each
// number leading to its source(s) — all of them, for the deep dive and a
// multi-source front lead. (The per-story QR codes are dropped when it's on.)

type Numbered = { ref?: number; sourceIds?: string[] };
type Entry = { ref: number; title: string; sourceIds: string[] };

// Reading order, page by page: what a reader meets first gets the lowest number.
function pageUnits(p: Paper): { page: number; units: { unit: Numbered; title: string }[] }[] {
  const story = (s: StoryBlock | undefined) => (s ? [{ unit: s as Numbered, title: s.headline }] : []);
  const stories = (list: StoryBlock[] | undefined) => (list ?? []).flatMap(story);
  const briefs = (list: BriefItem[]) => list.map((b) => ({ unit: b as Numbered, title: [b.lead, b.text].filter(Boolean).join(" — ") }));
  const stats = (list: Stat[]) => list.map((s) => ({ unit: s as Numbered, title: `${s.label}: ${s.value}` }));
  const wire = (list: WireItem[]) => list.map((w) => ({ unit: w as Numbered, title: `${w.company}${w.amount ? ` — ${w.amount}` : ""}` }));
  const f = p.front;
  const b = p.page4;
  return [
    { page: 1, units: [...stats(f.stats), ...story(f.lead), ...story(f.anchor), ...stories(f.stories), ...briefs(f.inBrief), ...stories(f.feed), ...wire(f.wire)] },
    { page: 2, units: [...story(p.page2.lead), ...stories(p.page2.stories), ...stories(p.page2.rail), ...briefs(p.page2.quickHits)] },
    { page: 3, units: [...story(p.page3.lead), ...stories(p.page3.stories), ...stories(p.page3.rail), ...briefs(p.page3.quickHits)] },
    {
      page: 4,
      units: [
        ...story(b.deepDive),
        ...stories(b.stories),
        ...(b.funFact ? [{ unit: b.funFact as Numbered, title: "Fun fact" }] : []),
        ...briefs(b.moreThisWeek),
      ],
    },
  ];
}

/** Numbers every sourced item, 1..n on each page, in reading order. Run
 *  before the fit step (so the numbers are measured) and again after it (items
 *  the fit dropped leave no gaps; numbers only get smaller, so nothing that
 *  fitted can stop fitting). Items without sources get no number. */
export function numberPaper(p: Paper): void {
  for (const { units } of pageUnits(p)) {
    let n = 0;
    for (const { unit } of units) unit.ref = unit.sourceIds?.length ? ++n : undefined;
  }
}

/** Whether this paper carries reference numbers (the links page is on). */
export function isNumbered(p: Paper): boolean {
  return pageUnits(p).some(({ units }) => units.some(({ unit }) => unit.ref !== undefined));
}

export function refTag(ref: number | undefined): string {
  return ref === undefined ? "" : ` <span class="ref">[${ref}]</span>`;
}

const outletOf = (i: SourceItem) => (i.source === "x" ? i.author : i.publication ?? i.author)?.trim() ?? "";

/** The links page for one edition: every numbered item, page by page, with a
 *  link to each of its sources. Mobile-first, no reader name, not indexed. */
export function linksPageHtml(p: Paper, itemsById: Map<string, SourceItem>): string {
  const pages = pageUnits(p).map(({ page, units }) => ({
    page,
    entries: units.filter(({ unit }) => unit.ref !== undefined).map(({ unit, title }): Entry => ({ ref: unit.ref!, title, sourceIds: unit.sourceIds ?? [] })),
  }));
  const names: Record<number, string> = { 1: "Front page", 2: p.page2.label, 3: p.page3.label, 4: "Deep dive and back page" };
  const entry = (e: Entry) => {
    const sources = e.sourceIds.map((id) => itemsById.get(id)).filter((i): i is SourceItem => Boolean(i));
    // Several sources (the deep dive, a multi-source front lead): one per line,
    // with the article's own title — or an X post's opening words — so two
    // pieces from one outlet or account can be told apart (R002, 2026-10-25:
    // the front lead's two posts were both listed as "@Rahul_J_Mathur").
    const opening = (t: string) => {
      const w = t.replace(/\s+/g, " ").trim().split(" ");
      return w.length > 12 ? `${w.slice(0, 12).join(" ")}…` : w.join(" ");
    };
    const label = (i: SourceItem) => {
      const outlet = outletOf(i) || i.url;
      const title = sources.length > 1 ? i.title?.trim() || (i.source === "x" && i.text.trim() ? `“${opening(i.text)}”` : undefined) : undefined;
      return title ? `${outlet} — ${title.length > 90 ? `${title.slice(0, 88).trimEnd()}…` : title}` : outlet;
    };
    const links = sources.map((i) => `<a href="${escapeHtml(i.url)}" rel="noopener">${escapeHtml(label(i))}</a>`).join(sources.length > 1 ? "<br>" : "");
    return `<li><span class="n">${e.ref}</span><div><div class="t">${escapeHtml(e.title)}</div><div class="s">${links}</div></div></li>`;
  };
  const section = ({ page, entries }: { page: number; entries: Entry[] }) =>
    `<section id="p${page}"><h2>Page ${page} · ${escapeHtml(names[page])}</h2>${entries.length ? `<ol>${entries.map(entry).join("")}</ol>` : "<p>Nothing linked on this page.</p>"}</section>`;
  const title = `${p.front.masthead.title} · ${p.front.masthead.dateLabel}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)} · Links</title>
<style>
body{margin:0;background:#f6f4ef;color:#1a1a1a;font:16px/1.45 Georgia,serif}
main{max-width:640px;margin:0 auto;padding:16px}
h1{font-size:22px;margin:8px 0 2px}.sub{color:#666;font:13px/1.4 system-ui,sans-serif;margin:0 0 12px}
nav{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 8px}nav a{font:13px system-ui,sans-serif;color:#8a2a1a;text-decoration:none;border:1px solid #d8d2c4;border-radius:14px;padding:3px 10px}
h2{font-size:17px;border-top:2px solid #1a1a1a;padding-top:10px;margin:22px 0 6px;scroll-margin-top:8px}
ol{list-style:none;margin:0;padding:0}li{display:flex;gap:10px;padding:8px 0;border-bottom:1px solid #e3ddd0}
.n{flex:0 0 28px;font:600 13px/1.6 system-ui,sans-serif;color:#8a2a1a}.t{font-size:15px}
.s{font:13px/1.5 system-ui,sans-serif;margin-top:2px}.s a{color:#1a4f8a}
</style></head><body><main>
<h1>${escapeHtml(p.front.masthead.title)}</h1><p class="sub">${escapeHtml(p.front.masthead.dateLabel)} · every link in this edition, by page and number</p>
<nav>${pages.map(({ page }) => `<a href="#p${page}">Page ${page}</a>`).join("")}</nav>
${p.page4.feedback.url ? `<p class="sub"><a href="${escapeHtml(p.page4.feedback.url)}" rel="noopener">${escapeHtml(p.page4.feedback.headline)} →</a></p>` : ""}
${pages.map(section).join("\n")}
</main></body></html>
`;
}
