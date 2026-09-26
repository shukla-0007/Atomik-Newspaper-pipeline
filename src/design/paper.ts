import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import type { FrontPage, Paper } from "../render/v2/types.js";
import { LayoutEngine, isOverflowing, type ModuleFit } from "../render/v2/render.js";
import { fitPaper } from "../render/v2/fit.js";
import { foreignFonts } from "../render/v2/pdfFonts.js";

// Full-paper design preview: fits all four pages of the sample paper and
// writes to data/design-preview/paper/ (gitignored) the 4-page print PDF,
// one PNG per page, and a fit report. Free: no API calls.
//
//   npm run design:paper

const OUT = path.resolve("data/design-preview/paper");
const front = JSON.parse(await readFile("test-fixtures/layout/front-sample.json", "utf-8")) as FrontPage;
const inside = JSON.parse(await readFile("test-fixtures/layout/inside-sample.json", "utf-8")) as Omit<Paper, "front">;
const paper: Paper = { front, page2: inside.page2, page3: inside.page3, page4: inside.page4 };

function report(label: string, fits: ModuleFit[], words: number, items: number): void {
  const status = fits.map((f) => `${f.module} ${isOverflowing(f) ? "OVERFLOW" : `ok (${f.spareMm}mm spare)`}`).join(", ");
  console.log(`${label.padEnd(8)} -${words}w -${items} items | ${status}`);
}

await mkdir(OUT, { recursive: true });
const engine = await LayoutEngine.open();
try {
  const t0 = Date.now();
  const fitted = await fitPaper(engine, paper);
  const ms = Date.now() - t0;

  const pdfPath = path.join(OUT, "paper.pdf");
  await engine.pdf(fitted.html, pdfPath);
  await engine.png(fitted.html, [1, 2, 3, 4].map((n) => path.join(OUT, `page-${n}.png`)));
  const bytes = await readFile(pdfPath);
  const pages = (await PDFDocument.load(bytes)).getPageCount();
  const foreign = await foreignFonts(bytes);

  report(`page 1 (${fitted.front.variant})`, fitted.front.final, fitted.front.wordsRemoved, fitted.front.itemsDropped);
  report("page 2", fitted.page2.final, fitted.page2.wordsRemoved, fitted.page2.itemsDropped);
  report("page 3", fitted.page3.final, fitted.page3.wordsRemoved, fitted.page3.itemsDropped);
  report("page 4", fitted.page4.final, fitted.page4.wordsRemoved, fitted.page4.itemsDropped);
  const unresolved = [fitted.front, fitted.page2, fitted.page3, fitted.page4].flatMap((o) => o.unresolved.map((u) => u.module));
  console.log(`\nPDF pages: ${pages} | non-bundled fonts: ${foreign.length ? foreign.join(", ") : "none"} | unresolved: ${unresolved.length ? unresolved.join(", ") : "none"} | fit ${ms}ms`);
  await writeFile(
    path.join(OUT, "fit.json"),
    JSON.stringify({ page1: fitted.front.actions, page2: fitted.page2.actions, page3: fitted.page3.actions, page4: fitted.page4.actions }, null, 2)
  );
  if (pages !== 4 || foreign.length || unresolved.length) process.exitCode = 1;
} finally {
  await engine.close();
}
