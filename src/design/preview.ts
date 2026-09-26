import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import type { FrontPage } from "../render/v2/types.js";
import { LayoutEngine, isOverflowing, type ModuleFit } from "../render/v2/render.js";
import { frontPageHtml } from "../render/v2/front.js";
import { fitFrontPage, type FitOutcome } from "../render/v2/fit.js";

// Design preview: fits a sample front page in both variants and writes, to
// data/design-preview/ (gitignored):
//   <name>-<variant>-raw.png     unfitted, overflow outlined in red
//   <name>-<variant>.png/.pdf    after the fit step
//   <name>-fit.json              what the fit step removed, and why
// Free: no API calls.
//
//   npm run design:preview [-- --fixture test-fixtures/layout/front-sample.json]

const { values } = parseArgs({
  options: {
    fixture: { type: "string", default: "test-fixtures/layout/front-sample.json" },
    out: { type: "string", default: "data/design-preview" },
  },
});

function report(label: string, fits: ModuleFit[]): void {
  console.log(`  ${label}`);
  for (const f of fits) {
    const status = isOverflowing(f) ? (f.overflowMm > 0 ? `OVERFLOW by ${f.overflowMm}mm` : "OVERFLOW (text past last column)") : `fits, ${f.spareMm}mm spare`;
    const items = f.items ? `  items ${f.items.fullyVisible}/${f.items.total}` : "";
    console.log(`    ${f.module.padEnd(14)} ${status}${items}`);
  }
}

function summarize(o: FitOutcome): string {
  return `${o.variant}: ${o.unresolved.length} unresolved, ${o.wordsRemoved} words / ${o.itemsDropped} items removed, ${o.actions.length} actions`;
}

const fixture = JSON.parse(await readFile(values.fixture!, "utf-8")) as FrontPage;
const outDir = path.resolve(values.out!);
await mkdir(outDir, { recursive: true });
const base = path.basename(values.fixture!, ".json");

const engine = await LayoutEngine.open();
try {
  const started = Date.now();
  const { chosen, considered } = await fitFrontPage(engine, fixture);
  const fitMs = Date.now() - started;

  for (const o of considered) {
    const raw = await engine.png(await frontPageHtml({ ...fixture, variant: o.variant }), [path.join(outDir, `${base}-${o.variant}-raw.png`)]);
    await engine.png(await frontPageHtml(o.page, o.layout), [path.join(outDir, `${base}-${o.variant}.png`)]);
    await engine.pdf(await frontPageHtml(o.page, o.layout), path.join(outDir, `${base}-${o.variant}.pdf`));
    console.log(`\n${o.variant === chosen.variant ? "CHOSEN " : ""}${summarize(o)}`);
    report("before fit:", raw);
    report("after fit:", o.final);
    for (const a of o.actions) console.log(`    - ${a.module}: ${a.action} — ${a.detail}`);
  }
  await writeFile(path.join(outDir, `${base}-fit.json`), JSON.stringify({ chosen: chosen.variant, considered: considered.map((o) => ({ ...o, page: undefined })) }, null, 2));
  console.log(`\nFit took ${fitMs}ms for ${considered.length} variant(s). Chosen: ${chosen.variant}. Files in ${path.relative(process.cwd(), outDir)}/`);
} finally {
  await engine.close();
}
