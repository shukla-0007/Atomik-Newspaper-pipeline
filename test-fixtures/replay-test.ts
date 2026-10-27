// The replay test (2026-10-26, Status item 68): every saved real paper
// (lib/replay.ts bundles in data/replay/, saved by each run and by
// `npm run replay:save`) goes through today's code after the writer — story
// ids, arranging, the fit, shortening (recorded answers only) and the release
// gate — and must come out with no hard rule broken. Free: no API calls, no
// network (pictures are stand-ins of the same size). A change ships only when
// every saved paper passes; every problem found becomes a permanent case.
//
//   npm run test:replay [-- --dir data/replay] [-- --pdf]   (--pdf keeps each replayed PDF in data/replay/out/)
import { mkdir, readdir, rm } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { SourceItem } from "../src/types/index.js";
import type { Paper } from "../src/render/v2/types.js";
import { readReplay, type ReplayBundle } from "../src/lib/replay.js";
import { withStoryIds } from "../src/lib/stories.js";
import { gateFindings, type GateContext, type GateFinding } from "../src/lib/gate.js";
import { arrangeForPrint, dropBriefsRetellingDeepDive } from "../src/lib/arrange.js";
import { numberPaper } from "../src/render/v2/links.js";
import { allStories, fitAndGate, makeShorten } from "../src/lib/pipeline.js";
import { LayoutEngine } from "../src/render/v2/render.js";
import { weekScore } from "../src/lib/weekRank.js";
import { keywordsFrom } from "../src/lib/text.js";

const { values } = parseArgs({ options: { dir: { type: "string", multiple: true }, pdf: { type: "boolean" } } });
const dirs = values.dir?.length ? values.dir : ["data/replay", "test-fixtures/replay"];

// A grey stand-in for every picture: the layout's picture boxes have fixed sizes, so it fits the same.
const STAND_IN = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#ccc"/></svg>').toString("base64");
const standIns = (p: Paper) => {
  for (const s of allStories(p)) if (s.image && (s.image.src || s.image.sourceUrl)) s.image = { ...s.image, src: STAND_IN };
};

const files: string[] = [];
for (const d of dirs) {
  const entries = await readdir(path.resolve(d)).catch(() => [] as string[]);
  for (const e of entries.filter((x) => x.endsWith("-replay.json.gz")).sort()) files.push(path.resolve(d, e));
}
if (!files.length) {
  console.log(`no replay bundles in ${dirs.join(", ")} — nothing to replay (save some with npm run replay:save -- --date YYYY-MM-DD)`);
  process.exit(0);
}

const summarize = (fs: GateFinding[]) => {
  const by = new Map<string, number>();
  for (const f of fs) by.set(f.rule, (by.get(f.rule) ?? 0) + 1);
  return [...by].map(([k, n]) => `${n} ${k}`).join(", ") || "none";
};

const engine = await LayoutEngine.open();
const tmp = await mkdtemp(path.join(tmpdir(), "replay-"));
const outDir = path.resolve("data/replay/out");
if (values.pdf) await mkdir(outDir, { recursive: true });
let failures = 0;
try {
  for (const file of files) {
    const b: ReplayBundle = await readReplay(file);
    const name = `${b.date} ${b.readerCode}`;
    const started = Date.now();
    // Story ids as saved by the run (code + the model's groups); older bundles get today's code grouping.
    const items: SourceItem[] = b.items.every((i) => i.storyId) ? b.items : withStoryIds(b.items);
    const itemsById = new Map(items.map((i) => [i.id, i]));
    const interests = keywordsFrom(b.reader.interests);
    const ctx: GateContext = { itemsById, reader: b.reader, pool: items.map((i, n) => ({ i, n, s: weekScore(i, interests) })).sort((x, y) => y.s - x.s || x.n - y.n).map((x) => x.i) };

    // What the gate finds in the paper as it was printed (before today's code).
    const asPrinted = gateFindings(b.printed, ctx).filter((f) => f.rule !== "hole");

    // The paper to replay: from before arranging when the run saved it, else the printed paper.
    let paper: Paper;
    if (b.editorialPaper) {
      paper = structuredClone(b.editorialPaper);
      standIns(paper);
      arrangeForPrint(paper);
      dropBriefsRetellingDeepDive(paper, items);
      paper.front.masthead.linksUrl = b.printed.front.masthead.linksUrl ?? "https://example.invalid/l/replay";
      paper.page4.feedback = { ...paper.page4.feedback, url: b.printed.page4.feedback.url ?? "https://example.invalid/feedback/replay", text: b.printed.page4.feedback.text };
      numberPaper(paper);
    } else {
      paper = structuredClone(b.printed);
      standIns(paper);
    }
    const shorten = makeShorten(new Map(Object.entries(b.shortened ?? {})));
    const pdf = values.pdf ? path.join(outDir, `${b.date}-${b.readerCode}-replayed.pdf`) : path.join(tmp, `${b.readerCode}.pdf`);
    const g = await fitAndGate(engine, paper, pdf, itemsById, ctx, undefined, shorten);
    const r = g.rendered;
    const hard = g.findings.filter((f) => f.hard);
    const ok = !r.critical && r.pageCount === 4 && hard.length === 0;
    if (!ok) failures++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name} (${b.mode}${b.editorialPaper ? ", from before arranging" : ", from the printed paper"}) in ${Math.round((Date.now() - started) / 1000)}s`);
    console.log(`       as printed then: ${summarize(asPrinted)}${asPrinted.length ? ` — ${asPrinted.map((f) => `${f.rule} ${f.path}`).join(", ")}` : ""}`);
    console.log(`       repaired now: ${g.notes.length ? g.notes.join(" · ") : "nothing needed"}`);
    if (r.critical) console.log(`       CRITICAL: ${r.critical}`);
    if (hard.length) console.log(`       STILL BROKEN: ${hard.map((f) => `${f.rule} ${f.path} (${f.detail})`).join("; ")}`);
    const soft = g.findings.filter((f) => !f.hard);
    if (soft.length) console.log(`       left (soft): ${soft.map((f) => `${f.rule} ${f.path} ${f.detail}`).join("; ")}`);
  }
} finally {
  await engine.close();
  await rm(tmp, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} of ${files.length} replayed paper(s) FAILED` : `\nall ${files.length} replayed paper(s) passed`);
if (failures) process.exitCode = 1;
