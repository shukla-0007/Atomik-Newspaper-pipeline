import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import type { FrontPage } from "../render/v2/types.js";
import { renderFrontPage } from "../render/v2/render.js";

// Design preview: renders a sample front page in both variants to
// data/design-preview/ — a print PDF (white page) and a PNG preview (cream
// paper, overflowing modules outlined in red) — and prints a fit report.
// Free: no API calls.
//
//   npm run design:preview [-- --fixture test-fixtures/layout/front-sample.json]

const { values } = parseArgs({
  options: {
    fixture: { type: "string", default: "test-fixtures/layout/front-sample.json" },
    out: { type: "string", default: "data/design-preview" },
  },
});

const fixture = JSON.parse(await readFile(values.fixture!, "utf-8")) as FrontPage;
const outDir = path.resolve(values.out!);
await mkdir(outDir, { recursive: true });
const base = path.basename(values.fixture!, ".json");

for (const variant of ["classic", "banner"] as const) {
  const page: FrontPage = { ...fixture, variant };
  const pdfPath = path.join(outDir, `${base}-${variant}.pdf`);
  const pngPath = path.join(outDir, `${base}-${variant}.png`);
  const { fits } = await renderFrontPage(page, { pdfPath, pngPath });
  console.log(`\n${variant}: ${path.relative(process.cwd(), pngPath)} (+ .pdf)`);
  for (const f of fits) {
    const status = f.overflowMm > 0 || f.hiddenColumnText ? "OVERFLOW" : "fits";
    const items = f.items ? `  items visible ${f.items.fullyVisible}/${f.items.total}` : "";
    const detail = f.overflowMm > 0 ? ` by ${f.overflowMm}mm` : f.hiddenColumnText ? " (text past the last column)" : "";
    console.log(`  ${f.module.padEnd(14)} ${status}${detail}${items}`);
  }
}
