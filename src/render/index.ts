import { chromium } from "playwright";
import type { Edition, Reader, SourceItem } from "../types/index.js";
import { renderEditionHtml } from "./template.js";

// Stage 1 / Step 6: HTML/CSS template + Playwright page.pdf() -> 4-page
// print-ready PDF. Single headless Chromium instance per call — the brief's
// question of "single browser vs render pool" only matters at 100-reader
// scale (Stage 2); irrelevant at Stage 1's 1-reader scope.
export async function renderEditionToPdf(
  edition: Edition,
  reader: Reader,
  sourceItems: SourceItem[],
  outPath: string
): Promise<void> {
  const itemsById = new Map(sourceItems.map((i) => [i.id, i]));
  const html = await renderEditionHtml(edition, reader, itemsById);

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "networkidle" });
    await page.pdf({
      path: outPath,
      preferCSSPageSize: true,
      printBackground: true,
    });
  } finally {
    await browser.close();
  }
}
