import { chromium } from "playwright";
import type { FrontPage } from "./types.js";
import { frontPageHtml } from "./front.js";
import { stylesheet } from "./styles.js";

// Renders the Atomik News layout to PDF (print) and/or PNG (preview), and
// measures every module for overflow — the input the fit step (2b) will act
// on. Overflow is never silently clipped: it's reported, and outlined in
// red on previews.

export interface ModuleFit {
  module: string;
  overflowMm: number; // vertical overflow; 0 = fits
  hiddenColumnText: boolean; // multi-column body pushed text into columns outside the box
  items?: { total: number; fullyVisible: number }; // for list modules (feed, wire, in-brief...)
}

export interface RenderResult {
  fits: ModuleFit[];
  pageCount?: number;
}

const PX_PER_MM = 96 / 25.4;

export function documentHtml(bodyHtml: string, opts: { paperTint: boolean; title: string }): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><title>${opts.title}</title>
<style>${stylesheet({ paperTint: opts.paperTint })}</style></head><body>${bodyHtml}</body></html>`;
}

export async function renderFrontPage(
  page: FrontPage,
  out: { pdfPath?: string; pngPath?: string; markOverflow?: boolean }
): Promise<RenderResult> {
  const body = await frontPageHtml(page);
  const browser = await chromium.launch();
  try {
    const result: RenderResult = { fits: [] };

    const measureAndMaybeMark = async (tab: import("playwright").Page, mark: boolean) =>
      tab.evaluate(
        ({ pxPerMm, mark }) => {
          const fits: ModuleFit[] = [];
          for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-module]"))) {
            const box = el.getBoundingClientRect();
            const overflowPx = Math.max(0, el.scrollHeight - el.clientHeight);
            let hiddenColumnText = false;
            for (const flow of Array.from(el.querySelectorAll<HTMLElement>("[data-flow]"))) {
              const f = flow.getBoundingClientRect();
              const last = flow.lastElementChild?.getBoundingClientRect();
              if (flow.scrollWidth > flow.clientWidth + 1 || (last && (last.right > f.right + 1 || last.bottom > f.bottom + 1))) hiddenColumnText = true;
            }
            const itemEls = Array.from(el.querySelectorAll<HTMLElement>("[data-item]"));
            const fit: ModuleFit = { module: el.dataset.module!, overflowMm: Math.round((overflowPx / pxPerMm) * 10) / 10, hiddenColumnText };
            if (itemEls.length) fit.items = { total: itemEls.length, fullyVisible: itemEls.filter((i) => i.getBoundingClientRect().bottom <= box.bottom + 0.5).length };
            if (mark && (fit.overflowMm > 0 || hiddenColumnText)) el.classList.add("overflowing");
            fits.push(fit);
          }
          return fits;
        },
        { pxPerMm: PX_PER_MM, mark }
      );

    if (out.pdfPath) {
      const tab = await browser.newPage();
      await tab.setContent(documentHtml(body, { paperTint: false, title: page.masthead.title }), { waitUntil: "load" });
      await tab.evaluate(() => document.fonts.ready);
      result.fits = await measureAndMaybeMark(tab, false);
      await tab.pdf({ path: out.pdfPath, preferCSSPageSize: true, printBackground: true });
    }
    if (out.pngPath) {
      const tab = await browser.newPage({ viewport: { width: 794, height: 1123 }, deviceScaleFactor: 2 }); // A4 at 96dpi, rendered 2x
      await tab.setContent(documentHtml(body, { paperTint: true, title: page.masthead.title }), { waitUntil: "load" });
      await tab.evaluate(() => document.fonts.ready);
      const fits = await measureAndMaybeMark(tab, out.markOverflow ?? true);
      if (!out.pdfPath) result.fits = fits;
      await tab.locator(".page").first().screenshot({ path: out.pngPath });
    }
    return result;
  } finally {
    await browser.close();
  }
}
