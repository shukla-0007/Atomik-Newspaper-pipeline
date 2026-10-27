// Tests for the release gate (src/lib/gate.ts, lib/pipeline.ts fitAndGate):
// each rule found on a printed paper, each repair, and one real fit-and-gate
// round in the browser. Free — no API calls. Run: npm run test:gate
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Reader, SourceItem } from "../src/types/index.js";
import type { Paper } from "../src/render/v2/types.js";
import { buildMockPaper } from "../src/editorial/paperMock.js";
import { gateFindings, holdReason, repairPaper, type GateContext } from "../src/lib/gate.js";
import { withStoryIds } from "../src/lib/stories.js";
import { arrangeForPrint } from "../src/lib/arrange.js";
import { LayoutEngine } from "../src/render/v2/render.js";
import { fitAndGate } from "../src/lib/pipeline.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const reader: Reader = { readerCode: "R100", name: "Test", plusAddress: "", timeZone: "Asia/Kolkata", interests: ["AI"], topicsToSkip: [], tone: "plain", youtubeChannelIds: [] };
// 90 fictional items, each about its own made-up company (no two share a telling word).
const A = ["Zor", "Quil", "Mav", "Tesk", "Brin", "Olv", "Pax", "Rudd", "Selm", "Vint"];
const B = ["vex", "dara", "noth", "ipra", "ulco", "emba", "orst", "ikan", "ythe"];
const names = A.flatMap((a) => B.map((b) => `${a}${b}`));
const text = (name: string, n: number) => Array.from({ length: n }, (_, i) => `${name} said its ${["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "next", "last", "new", "latest"][i]} quarter result showed steady growth this week.`).join(" ");
const items: SourceItem[] = withStoryIds(
  names.map((name, i) => ({
    id: `w${i}`,
    source: "rss" as const,
    readerId: "R100",
    url: `https://example.com/${name.toLowerCase()}`,
    author: "Desk",
    publication: i % 2 ? "Example News" : "Other Daily",
    publishedAt: `2026-10-2${i % 5}T${String(10 + (i % 12)).padStart(2, "0")}:00:00Z`,
    title: `${name} unveils its new ${[...names].reverse()[i]}ra`,
    text: text(name, i < 12 ? 14 : 6),
  }))
);
const byId = new Map(items.map((i) => [i.id, i]));
const ctx: GateContext = { itemsById: byId, reader, pool: items };
// The paper is built from the first 60; the other 30 are unprinted, for topping up holes.
const base = buildMockPaper(reader, items.slice(0, 60), { date: "2026-10-26", fallback: false });
const ruleAt = (fs: ReturnType<typeof gateFindings>, rule: string, at: string) => fs.some((f) => f.rule === rule && f.path === at);

// A clean paper: nothing to report (no false alarms).
const clean = gateFindings(base, ctx).filter((f) => f.rule !== "page2-label");
expect(clean.length === 0, `a paper with no problems has no findings (got ${clean.map((f) => `${f.rule} ${f.path}`).join(", ") || "none"})`);

// repeat: the same item twice.
const twice: Paper = structuredClone(base);
const card = structuredClone(twice.page3.stories[0]);
twice.page2.stories.push({ ...card, headline: "The same item again" });
const f1 = gateFindings(twice, ctx);
expect(ruleAt(f1, "repeat", `page3.stories[0]`) && f1.find((f) => f.rule === "repeat")!.detail.includes("cites"), "repeat: a later piece citing an item already printed (page order: page 2 before page 3)");
const r1 = repairPaper(twice, f1, ctx);
expect(r1.changed && gateFindings(r1.paper, ctx).filter((f) => f.rule === "repeat").length === 0, "…repaired: the later piece is left out");

// repeat: another item of the same story (story id), no shared words.
const storied = items.map((i) => (i.id === "w80" ? { ...i, storyId: byId.get(String(base.page3.stories[1]?.sourceIds?.[0]))!.storyId } : i));
const ctx2: GateContext = { ...ctx, itemsById: new Map(storied.map((i) => [i.id, i])) };
const copy: Paper = structuredClone(base);
copy.page4.moreThisWeek.push({ lead: "", text: "A completely different sentence about lighthouses.", sourceIds: ["w80"] });
expect(gateFindings(copy, ctx2).some((f) => f.rule === "repeat" && f.path.startsWith("page4.moreThisWeek") && /story s:/.test(f.detail)), "repeat: a one-liner from another item of a printed story (same story id) — R001's Kimi case");

// repeat: a page lead retelling the deep dive — replaced by the page's first card.
const deep: Paper = structuredClone(base);
deep.page3.lead = { ...deep.page3.lead, sourceIds: [deep.page4.deepDive.sourceIds![0]] };
const f3 = gateFindings(deep, ctx);
expect(ruleAt(f3, "repeat", "page3.lead"), "repeat: a page lead telling the deep dive's story (R000's Claude Duet)");
const firstCard = deep.page3.stories[0].headline;
const r3 = repairPaper(deep, f3, ctx);
expect(r3.paper.page3.lead.headline === firstCard && !gateFindings(r3.paper, ctx).some((f) => f.rule === "repeat"), "…repaired: the page's first card becomes its lead");

// repeat the gate can't fix: the deep dive retelling the front lead.
const front: Paper = structuredClone(base);
front.page4.deepDive = { ...front.page4.deepDive, sourceIds: [...(front.front.lead.sourceIds ?? [])] };
const f4 = gateFindings(front, ctx);
const r4 = repairPaper(front, f4, ctx);
expect(ruleAt(f4, "repeat", "page4.deepDive") && r4.notes.some((n) => /page4\.deepDive: can't repair/.test(n)) && Boolean(holdReason(gateFindings(r4.paper, ctx))), "a repeat it can't repair (the deep dive retells the front lead) holds the paper");

// unfinished: a card cut at a word becomes a one-liner from its first whole sentence.
const cut: Paper = structuredClone(base);
const target = cut.page3.stories[1];
target.paragraphs = ["The bank merger was approved by regulators on Friday. The deal combines the two lenders into…"];
const f5 = gateFindings(cut, ctx);
expect(ruleAt(f5, "unfinished", "page3.stories[1]"), "unfinished: a card ending in \"…\"");
const r5 = repairPaper(cut, f5, ctx);
expect(r5.paper.page3.quickHits[0]?.text === "The bank merger was approved by regulators on Friday." && !r5.paper.page3.stories.some((s) => s.headline === target.headline), "…repaired: printed as a one-liner from its first whole sentence");
const title: Paper = structuredClone(base);
title.page2.stories[0].paragraphs = ["The administrator visited the plant with Sen."];
expect(ruleAt(gateFindings(title, ctx), "unfinished", "page2.stories[0]"), "unfinished: a card ending on a title with no name (R001's \"with Sen.\")");

// question: a one-liner that's a question.
const q: Paper = structuredClone(base);
q.page4.moreThisWeek.unshift({ lead: "", text: "Can you see everything?", sourceIds: ["w85"] });
const f6 = gateFindings(q, ctx);
expect(ruleAt(f6, "question", "page4.moreThisWeek[0]") && !repairPaper(q, f6, ctx).paper.page4.moreThisWeek.some((b) => b.text.endsWith("?")), "question: a one-liner that's a question is left out");

// page 2's line, for a reader with no X account (R100).
const label: Paper = structuredClone(base);
label.page2.intro = "Not enough from your X feed this week — more from the sites you read instead";
const f7 = gateFindings(label, ctx);
expect(ruleAt(f7, "page2-label", "page2.intro") && repairPaper(label, f7, ctx).paper.page2.intro === "More from the sites you read · last 7 days", "page2-label: a reader with no X account isn't told their X feed was short — and it's corrected");
expect(base.page2.intro === "More from the sites you read · last 7 days", "the fallback/free paper already says it right for a reader without X");
const withX = { ...ctx, reader: { ...reader, xHandle: "someone" } };
expect(!gateFindings(label, withX).some((f) => f.rule === "page2-label"), "…while a reader with an X account keeps \"Not enough from your X feed\"");

// hole: topped up with unused headlines (soft).
const hole: Paper = structuredClone(base);
hole.page3.quickHits = [];
const f8 = gateFindings(hole, ctx, [{ module: "page3:main", spareMm: 86 }]);
const r8 = repairPaper(hole, f8, ctx);
expect(f8.some((f) => f.rule === "hole" && !f.hard) && r8.paper.page3.quickHits.length > 0 && r8.notes.some((n) => /page3\.quickHits: \d+ unused headline/.test(n)), "hole: an empty column is filled with unused headlines (soft: it never holds a paper)");
expect(!holdReason(f8.filter((f) => f.rule === "hole")), "holes alone never hold a paper");

// The whole loop, in the browser: fit, find, repair, fit again.
const engine = await LayoutEngine.open();
const dir = await mkdtemp(path.join(tmpdir(), "gate-test-"));
try {
  const printed: Paper = structuredClone(base);
  arrangeForPrint(printed);
  printed.page2.quickHits.unshift({ lead: "", text: printed.page3.lead.headline, sourceIds: printed.page3.lead.sourceIds });
  printed.page3.quickHits.unshift({ lead: "", text: "Is this a question?", sourceIds: ["w86"] });
  printed.page2.intro = "Not enough from your X feed this week — more from the sites you read instead";
  const g = await fitAndGate(engine, printed, path.join(dir, "gate.pdf"), byId, ctx);
  const gate = g.rendered.checks.find((c) => c.name === "release-gate");
  const after = gateFindings({ front: g.rendered.fitted.front.page, page2: g.rendered.fitted.page2.page, page3: g.rendered.fitted.page3.page, page4: g.rendered.fitted.page4.page }, ctx).filter((f) => f.hard);
  expect(g.notes.length >= 3 && after.length === 0 && gate?.passed === true && !g.held, `fitAndGate: repaired and fitted again — nothing hard left (${g.notes.length} repair(s); ${gate?.detail?.slice(0, 120)})`);
  expect(g.rendered.pageCount === 4 && !g.rendered.critical, "fitAndGate: still exactly 4 pages, nothing critical");
} finally {
  await engine.close();
  await rm(dir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} gate test(s) FAILED` : "\nall gate tests passed");
if (failures) process.exitCode = 1;
