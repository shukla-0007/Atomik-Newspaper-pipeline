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

/** A downloaded picture after the browser has read it (step 2e). */
export interface PreparedImage {
  width: number; // as downloaded, in pixels
  height: number;
  flatShare: number; // share of a small sample taken by its commonest colour: high for logos, text cards, screenshots
  dataUrl: string; // re-encoded as a JPEG no wider than asked, ready to embed
  fingerprint: string; // 64 bits, 1 = brighter than average on an 8x8 grey thumbnail: near-identical pictures match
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
  private imageTab?: Page;

  private constructor(
    private readonly browser: Browser,
    private readonly tab: Page
  ) {}

  /** Reads a downloaded picture in the browser (any format Chromium reads),
   *  measures it and re-encodes it as a JPEG at most maxWidthPx wide, so the
   *  PDF stays small. A separate tab: layout measuring is never disturbed.
   *  undefined = not a readable picture. */
  async prepareImage(bytes: Buffer, mime: string, maxWidthPx: number): Promise<PreparedImage | undefined> {
    this.imageTab ??= await this.browser.newPage();
    return this.imageTab.evaluate(
      async ({ b64, mime, maxW }) => {
        // No named inner functions (see measure()).
        const img = new Image();
        img.src = `data:${mime};base64,${b64}`;
        try {
          await img.decode();
        } catch {
          return undefined;
        }
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        if (!w || !h) return undefined;
        const n = 48;
        const sample = document.createElement("canvas");
        sample.width = n;
        sample.height = n;
        const sc = sample.getContext("2d")!;
        sc.fillStyle = "#fff";
        sc.fillRect(0, 0, n, n);
        sc.drawImage(img, 0, 0, n, n);
        const px = sc.getImageData(0, 0, n, n).data;
        const counts = new Map<number, number>();
        let top = 0;
        for (let i = 0; i < px.length; i += 4) {
          const key = ((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4);
          const c = (counts.get(key) ?? 0) + 1;
          counts.set(key, c);
          if (c > top) top = c;
        }
        // Fingerprint: an 8x8 grey thumbnail, each cell brighter or darker than the mean.
        const f = document.createElement("canvas");
        f.width = 8;
        f.height = 8;
        const fc = f.getContext("2d")!;
        fc.drawImage(img, 0, 0, 8, 8);
        const fp = fc.getImageData(0, 0, 8, 8).data;
        const grey: number[] = [];
        for (let i = 0; i < fp.length; i += 4) grey.push(0.299 * fp[i] + 0.587 * fp[i + 1] + 0.114 * fp[i + 2]);
        const mean = grey.reduce((s, g) => s + g, 0) / grey.length;
        const fingerprint = grey.map((g) => (g > mean ? "1" : "0")).join("");
        const scale = Math.min(1, maxW / w);
        const out = document.createElement("canvas");
        out.width = Math.max(1, Math.round(w * scale));
        out.height = Math.max(1, Math.round(h * scale));
        const ctx = out.getContext("2d")!;
        ctx.fillStyle = "#fff"; // transparent PNGs print on white
        ctx.fillRect(0, 0, out.width, out.height);
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, out.width, out.height);
        return { width: w, height: h, flatShare: top / (n * n), dataUrl: out.toDataURL("image/jpeg", 0.82), fingerprint };
      },
      { b64: bytes.toString("base64"), mime, maxW: maxWidthPx }
    );
  }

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

  // Pictures load asynchronously after the body is swapped in; their boxes
  // have fixed heights, so measuring never waits, but printing must — or a
  // picture could be missing from the PDF. One that can't load shows its box.
  private async picturesLoaded(): Promise<void> {
    await this.tab.evaluate(() => Promise.all(Array.from(document.images).map((i) => (i.complete ? undefined : i.decode().catch(() => undefined)))));
  }

  // Print PDF: white page (the paper stock gives the colour).
  async pdf(html: string, path: string): Promise<void> {
    await this.load(html, false);
    await this.picturesLoaded();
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
    await this.picturesLoaded();
    await this.tab.evaluate(() => document.documentElement.classList.add("tint"));
    for (const [i, path] of paths.entries()) await this.tab.locator(".page").nth(i).screenshot({ path });
    return fits;
  }
}
