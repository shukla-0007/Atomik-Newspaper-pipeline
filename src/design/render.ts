import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Paper } from "../render/v2/types.js";
import { LayoutEngine } from "../render/v2/render.js";
import { fitPaper } from "../render/v2/fit.js";

// Renders a saved paper (data/output/<date>-<reader>-paper.json) to one PNG
// per page and the print PDF, for visual QA. Re-runs the fit step (the saved content is already
// fitted, so this only restores the layout knobs, e.g. image sizes). Free.
//
//   npm run design:render -- data/output/2026-01-02-R000-paper.json

const file = process.argv[2];
if (!file) {
  console.error("usage: npm run design:render -- <path to *-paper.json>");
  process.exit(1);
}
const paper = JSON.parse(await readFile(file, "utf-8")) as Paper;
const outDir = path.resolve("data/design-preview/render");
await mkdir(outDir, { recursive: true });
const base = path.basename(file, ".json");
const engine = await LayoutEngine.open();
try {
  const fitted = await fitPaper(engine, paper);
  const paths = [1, 2, 3, 4].map((n) => path.join(outDir, `${base}-page-${n}.png`));
  await engine.png(fitted.html, paths);
  console.log(paths.map((p) => path.relative(process.cwd(), p)).join("\n"));
  // The print PDF too: print layout can differ from the screen (see LayoutEngine.pdf).
  const pdfPath = path.join(outDir, `${base}.pdf`);
  await engine.pdf(fitted.html, pdfPath);
  console.log(path.relative(process.cwd(), pdfPath));
  // Empty space left at the bottom of each module (mm), for spotting thin pages.
  for (const k of ["front", "page2", "page3", "page4"] as const) console.log(`spare ${k}: ${fitted[k].final.map((m) => `${m.module} ${m.spareMm}`).join(" · ")}`);
} finally {
  await engine.close();
}
