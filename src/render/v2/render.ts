import { chromium, type Browser, type Page } from "playwright";
import { stylesheet } from "./styles.js";

// Render engine for the Atomik News layout. One headless page is loaded once
// with the stylesheet and fonts; each render swaps only the page body, so the
// fit step can re-measure dozens of times per paper in milliseconds instead
// of reloading ~0.5MB of inlined fonts every time.
//
// Overflow is never silently clipped: every module is measured, and previews
// outline overflowing modules in red.

export interface ModuleFit {
  module: string;
  overflowMm: number; // vertical overflow; 0 = fits
  hiddenColumnText: boolean; // a multi-column body pushed text past its last column
  spareMm: number; // empty space left at the bottom of the module (flows: in the last column)
  items?: { total: number; fullyVisible: number }; // list modules
}

export function isOverflowing(f: ModuleFit): boolean {
  return f.overflowMm > 0 || f.hiddenColumnText;
}

const PX_PER_MM = 96 / 25.4;

function shellHtml(): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><title>Atomik News</title>
<style>${stylesheet()}</style></head><body></body></html>`;
}

export class LayoutEngine {
  private constructor(
    private readonly browser: Browser,
    private readonly tab: Page
  ) {}

  static async open(): Promise<LayoutEngine> {
    const browser = await chromium.launch();
    const tab = await browser.newPage({ viewport: { width: 794, height: 1123 }, deviceScaleFactor: 2 }); // A4 at 96dpi
    await tab.setContent(shellHtml(), { waitUntil: "load" });
    return new LayoutEngine(browser, tab);
  }

  async close(): Promise<void> {
    await this.browser.close();
  }

  // Pages are passed in as HTML (one or more <section class="page">), so the
  // same engine measures and renders the front page, inside pages and the back page.
  private async load(body: string, tint: boolean): Promise<void> {
    await this.tab.evaluate(
      ({ body, tint }) => {
        document.documentElement.classList.toggle("tint", tint);
        document.body.innerHTML = body;
      },
      { body, tint }
    );
    await this.tab.evaluate(() => document.fonts.ready);
  }

  async measure(html: string, opts: { markOverflow?: boolean } = {}): Promise<ModuleFit[]> {
    await this.load(html, false);
    return this.tab.evaluate(
      ({ pxPerMm, mark }) => {
        // No named inner functions in here: tsx wraps them in a __name() helper that
        // doesn't exist inside the browser page.
        const fits: ModuleFit[] = [];
        for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-module]"))) {
          const box = el.getBoundingClientRect();
          const overflowPx = Math.max(0, el.scrollHeight - el.clientHeight);

          let hiddenColumnText = false;
          let flowSparePx: number | undefined;
          for (const flow of Array.from(el.querySelectorAll<HTMLElement>("[data-flow]"))) {
            const f = flow.getBoundingClientRect();
            // The last LINE of text, not the last element's box: a paragraph split across
            // columns has a bounding box spanning all of them.
            let last: DOMRect | undefined;
            if (flow.lastElementChild) {
              const range = document.createRange();
              range.selectNodeContents(flow.lastElementChild);
              const lines = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
              last = lines[lines.length - 1];
            }
            if (flow.scrollWidth > flow.clientWidth + 1 || (last && (last.right > f.right + 1 || last.bottom > f.bottom + 1))) {
              hiddenColumnText = true;
            }
            // Only a fixed-height flow filled column by column can hide a gap in its last
            // column; a balanced flow sized to its content ends evenly (its gap, if any,
            // shows up below it and is caught by the module-level measure).
            if (last && getComputedStyle(flow).columnCount !== "auto" && getComputedStyle(flow).columnFill === "auto") {
              // Text ending in an earlier column leaves every later column empty.
              const cols = Number(getComputedStyle(flow).columnCount) || 1;
              const colWidth = f.width / cols;
              const lastCol = Math.min(cols - 1, Math.floor((last.left - f.left + 1) / colWidth));
              flowSparePx = Math.max(0, f.bottom - last.bottom) + (cols - 1 - lastCol) * f.height;
            }
          }

          // Spare space: module bottom minus the lowest visible content.
          let contentBottom = box.top;
          for (const child of Array.from(el.querySelectorAll<HTMLElement>("p, li, h2, h3, figure, .wire-item, .item, .source-row, .source, .boxed-inner, .label, .stat"))) {
            const r = child.getBoundingClientRect();
            if (r.height > 0 && r.bottom <= box.bottom + 0.5) contentBottom = Math.max(contentBottom, r.bottom);
          }
          const sparePx = Math.max(flowSparePx ?? 0, box.bottom - contentBottom);

          const itemEls = Array.from(el.querySelectorAll<HTMLElement>("[data-item]"));
          const fit: ModuleFit = {
            module: el.dataset.module!,
            overflowMm: Math.round((overflowPx / pxPerMm) * 10) / 10,
            hiddenColumnText,
            spareMm: Math.round((sparePx / pxPerMm) * 10) / 10,
          };
          if (itemEls.length) {
            fit.items = { total: itemEls.length, fullyVisible: itemEls.filter((i) => i.getBoundingClientRect().bottom <= box.bottom + 0.5).length };
          }
          if (mark && (fit.overflowMm > 0 || hiddenColumnText)) el.classList.add("overflowing");
          fits.push(fit);
        }
        return fits;
      },
      { pxPerMm: PX_PER_MM, mark: opts.markOverflow ?? false }
    );
  }

  // Print PDF: white page (the paper stock gives the colour).
  async pdf(html: string, path: string): Promise<void> {
    await this.load(html, false);
    // Freeze every fixed-height column flow at the height the fit step measured
    // on screen. When Chromium paginates for print, a column-fill:auto flow
    // whose height comes from flex layout loses that height: all its text went
    // into the first column and ran past the module (front lead, fifth paid
    // run, 2026-09-26 — the screen previews were fine, the PDF wasn't).
    await this.tab.evaluate(() => {
      for (const flow of Array.from(document.querySelectorAll<HTMLElement>("[data-flow]"))) {
        const cs = getComputedStyle(flow);
        if (cs.columnCount === "auto" || cs.columnFill !== "auto") continue;
        flow.style.height = `${flow.getBoundingClientRect().height}px`;
        flow.style.flex = "none";
      }
    });
    await this.tab.pdf({ path, preferCSSPageSize: true, printBackground: true });
  }

  // Screen preview: cream paper, overflowing modules outlined in red. One
  // PNG per page: paths[i] is written for the i-th page in the HTML.
  async png(html: string, paths: string[]): Promise<ModuleFit[]> {
    const fits = await this.measure(html, { markOverflow: true });
    await this.tab.evaluate(() => document.documentElement.classList.add("tint"));
    for (const [i, path] of paths.entries()) await this.tab.locator(".page").nth(i).screenshot({ path });
    return fits;
  }
}
