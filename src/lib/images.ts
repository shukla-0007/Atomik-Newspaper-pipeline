import type { SourceItem } from "../types/index.js";
import type { LayoutEngine, PreparedImage } from "../render/v2/render.js";
import type { ImageRef, Paper, StoryBlock } from "../render/v2/types.js";

// Pictures for the paper (step 2e). User decisions, 2026-09-30: pictures from
// all sources, each credited; printed in colour; and not one per story —
// enough to engage the reader and make the paper look good, placed where the
// Figma design has them (front lead, one feed item, the anchor, the page 2-3
// leads plus a story each, the deep dive).
//
// Where they come from, best first: the item's own picture (its feed, or the
// X post's photo / video still / link card), else — for articles — the preview
// image its page declares (og:image). Every picture is downloaded, read in the
// browser and checked before the writer is told an item has one: too small,
// the wrong shape, a logo or a flat graphic (text cards, screenshots) is
// rejected. Accepted pictures are re-encoded at print size and embedded, so the
// PDF never shows a broken image. Everything here is free (no paid API).

export interface PrintImage {
  src: string; // data: URL, print-sized JPEG
  width: number; // as published, in pixels
  height: number;
  credit: string; // "Wired", "@handle on X", "example.com"
  sourceUrl: string;
  fingerprint: string; // see PreparedImage: the same press photo from two sites matches
}

/** Whether two fingerprints are the same picture (at most 6 of 64 cells differ). Exported for tests. */
export function samePicture(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && ++diff > 6) return false;
  return true;
}

const MAX_WIDTH_PX = 1000; // ~250dpi across the widest slot (the front lead, ~97mm)
const MIN_WIDTH_PX = 480; // any slot
export const BIG_MIN_WIDTH_PX = 700; // leads and the deep dive
const MIN_HEIGHT_PX = 270;
const ASPECT = { min: 1.0, max: 2.6 }; // width / height: the slots are landscape boxes; portraits crop badly
// Share of the picture in one colour above which it's a text card or logo, not
// a photo. Calibrated on real pictures (2026-09-30): photos 0.03-0.29;
// publishers' editorial illustrations on a plain background up to 0.65 (Ars
// Technica, The Verge, a blog) — those print well; text-only share cards 0.95.
// X is stricter: its pictures are often screenshots of text.
const MAX_FLAT_SHARE = { default: 0.8, x: 0.6 };
const MAX_BYTES = 15 * 1024 * 1024;
const CONCURRENCY = 8; // 16 lost 46 of ~110 downloads to sites throttling bursts (2026-09-30); 8 lost none
const UA = "Mozilla/5.0 (compatible; AtomikNews/1.0; +https://atomik-newspaper-links-deploy.pages.dev)";

const LOGO_LIKE = /(logo|favicon|avatar|placeholder|default[-_]?(image|og|share)|sprite|icon|blank|spacer)/i;
// Link cards a site generates from the page's text — a title on a plain
// background, not a picture (GitHub's printed as a page-3 lead, 2026-10-01).
const AUTO_CARD = /^https?:\/\/(opengraph\.githubassets\.com|og\.(vercel|image)\.)/i;
// Pages whose preview image is the site's own branding, not the story's.
const NO_PAGE_IMAGE = /(^|\.)(x\.com|twitter\.com|youtube\.com|youtu\.be|news\.ycombinator\.com|techmeme\.com)$/i;
const AGGREGATORS = /^(hacker news|techmeme)$/i;
const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

type Verdict = { ok: true; image: PrintImage } | { ok: false; why: string };

/** Whether a prepared picture is good enough to print, and why not. Exported for tests. */
export function judgeImage(p: Pick<PreparedImage, "width" | "height" | "flatShare">, url: string): string | undefined {
  if (LOGO_LIKE.test(safePath(url))) return "looks like a logo or placeholder";
  if (AUTO_CARD.test(url)) return "an auto-generated link card (text, not a picture)";
  if (p.width < MIN_WIDTH_PX || p.height < MIN_HEIGHT_PX) return `too small (${p.width}x${p.height})`;
  const ratio = p.width / p.height;
  if (ratio < ASPECT.min || ratio > ASPECT.max) return `wrong shape (${p.width}x${p.height})`;
  const maxFlat = /^https?:\/\/pbs\.twimg\.com\//i.test(url) ? MAX_FLAT_SHARE.x : MAX_FLAT_SHARE.default;
  if (p.flatShare > maxFlat) return `a flat graphic, not a photo (${Math.round(p.flatShare * 100)}% one colour)`;
  return undefined;
}

function safePath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

const decodeEntities = (s: string) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .trim();

/** The preview image a page's <head> declares (og:image, then twitter:image). Exported for tests. */
export function pageImageFrom(html: string, pageUrl: string): string | undefined {
  const head = html.slice(0, Math.max(0, html.search(/<\/head>/i)) || 400_000);
  const found = new Map<string, string>();
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = /\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    const content = /\bcontent\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (key && content && !found.has(key)) found.set(key, content);
  }
  const raw = ["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"].map((k) => found.get(k)).find(Boolean);
  if (!raw) return undefined;
  try {
    const url = new URL(decodeEntities(raw), pageUrl);
    return /^https?:$/.test(url.protocol) ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

async function get(url: string, accept: string, timeoutMs: number): Promise<Response | undefined> {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: accept }, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? res : undefined;
  } catch {
    return undefined;
  }
}

async function pageImage(pageUrl: string): Promise<string | undefined> {
  const res = await get(pageUrl, "text/html", 8_000);
  if (!res || !/html/i.test(res.headers.get("content-type") ?? "")) return undefined;
  const html = await res.text().catch(() => "");
  return pageImageFrom(html.slice(0, 1_500_000), res.url || pageUrl);
}

// YouTube's feed thumbnail (hqdefault) is 4:3 with black bars on a 16:9
// video; the same video's wide stills come first.
function alternatesFor(url: string): string[] {
  const yt = /^https?:\/\/i\d?\.ytimg\.com\/vi\/([^/]+)\//.exec(url);
  return yt ? [`https://i.ytimg.com/vi/${yt[1]}/maxresdefault.jpg`, `https://i.ytimg.com/vi/${yt[1]}/hq720.jpg`, url] : [url];
}

async function fetchAndJudge(url: string, credit: string, engine: LayoutEngine): Promise<Verdict> {
  let why = "not downloadable";
  for (const candidate of alternatesFor(url)) {
    const res = await get(candidate, "image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8", 10_000);
    if (!res) continue;
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const mime = /^image\/(jpeg|jpg|png|webp|avif|gif)$/.test(type) ? type : /\.(jpe?g|png|webp)(\?|$)/i.test(candidate) ? "image/jpeg" : undefined;
    if (!mime) {
      why = `not a picture (${type || "no type"})`;
      continue;
    }
    if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) {
      why = "too large a file";
      continue;
    }
    const bytes = Buffer.from(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
    if (!bytes.length || bytes.length > MAX_BYTES) continue;
    const prepared = await engine.prepareImage(bytes, mime, MAX_WIDTH_PX).catch(() => undefined);
    if (!prepared) {
      why = "unreadable";
      continue;
    }
    const problem = judgeImage(prepared, candidate);
    if (problem) {
      why = problem;
      continue;
    }
    return { ok: true, image: { src: prepared.dataUrl, width: prepared.width, height: prepared.height, credit, sourceUrl: candidate, fingerprint: prepared.fingerprint } };
  }
  return { ok: false, why };
}

// One download per picture per night, shared across readers (like the feeds).
const judged = new Map<string, Promise<Verdict>>();
const pageImages = new Map<string, Promise<string | undefined>>();

export async function mapLimited<T>(list: T[], limit: number, fn: (x: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) await fn(list[next++]);
  }));
}

/** Items that could be printed as a story (a title-only item is only ever a brief). */
function mayHavePicture(i: SourceItem): boolean {
  return words(i.text) >= 12 && (Boolean(i.image) || (i.source !== "x" && Boolean(i.url)));
}

/** Finds a print-quality picture for every item that could carry one, marks
 *  those items `photo` (the writer sees "PHOTO") and returns the pictures by
 *  item id. A picture two or more items share is a site default, not the
 *  story's: dropped. */
export async function resolveImages(items: SourceItem[], engine: LayoutEngine): Promise<{ images: Map<string, PrintImage>; tried: number; rejected: Record<string, number> }> {
  const found = new Map<string, PrintImage>();
  const rejected: Record<string, number> = {};
  const eligible = items.filter(mayHavePicture);
  await mapLimited(eligible, CONCURRENCY, async (item) => {
    let url = item.image?.url;
    let credit = item.image?.credit ?? "";
    if (!url && item.url) {
      let host = "";
      try {
        host = new URL(item.url).hostname.replace(/^www\./, "");
      } catch {
        return;
      }
      if (NO_PAGE_IMAGE.test(host)) return;
      let p = pageImages.get(item.url);
      if (!p) pageImages.set(item.url, (p = pageImage(item.url)));
      url = await p;
      credit = item.publication && !AGGREGATORS.test(item.publication) ? item.publication : host;
    }
    if (!url) {
      rejected["no picture"] = (rejected["no picture"] ?? 0) + 1;
      return;
    }
    let v = judged.get(url);
    if (!v) judged.set(url, (v = fetchAndJudge(url, credit, engine)));
    const verdict = await v;
    if (verdict.ok) found.set(item.id, { ...verdict.image, credit });
    else rejected[verdict.why.replace(/ \(.*\)$/, "")] = (rejected[verdict.why.replace(/ \(.*\)$/, "")] ?? 0) + 1;
  });
  // The same picture on two different articles is the site's default image
  // (one article in two feeds, e.g. BBC World and BBC Technology, is fine).
  const byId = new Map(items.map((i) => [i.id, i]));
  const uses = new Map<string, Set<string>>();
  for (const [id, img] of found) uses.set(img.sourceUrl, (uses.get(img.sourceUrl) ?? new Set()).add(byId.get(id)?.url ?? id));
  for (const [id, img] of found) {
    if ((uses.get(img.sourceUrl)?.size ?? 0) > 1) {
      found.delete(id);
      rejected["shared by several items"] = (rejected["shared by several items"] ?? 0) + 1;
    }
  }
  for (const item of items) if (found.has(item.id)) item.photo = true;
  return { images: found, tried: eligible.length, rejected };
}

/** Every story block in the paper that can carry a picture. */
function storyBlocks(p: Paper): StoryBlock[] {
  return [p.front.lead, ...p.front.feed, ...(p.front.anchor ? [p.front.anchor] : []), ...(p.front.stories ?? []), p.page2.lead, ...p.page2.stories, ...(p.page2.rail ?? []), p.page3.lead, ...p.page3.stories, ...(p.page3.rail ?? []), p.page4.deepDive, ...(p.page4.stories ?? [])];
}

// Where pictures go. User decisions, 2026-10-01: first "about 15-18 per
// paper"; then "if there are 20 stories, at least 15 should have a picture" —
// so EVERY story is a slot: each lead and the deep dive, the anchor, the feed
// stories and all stories on pages 2-4. The fit step then drops whole
// low-ranked stories rather than pictures (fit.ts), so most printed stories
// keep theirs; the picture-coverage check reports the share.
export interface PictureSlot {
  key: string; // e.g. "p2-story-1"
  story: StoryBlock;
  big: boolean; // leads and the deep dive need a larger picture
  group: string;
  where: string; // for logs and the picture desk, e.g. "page 2 story"
}
// Page 3 holds the most: its top pictured stories become the front page's cards (lib/arrange.ts).
export const GROUP_MAX: Record<string, number> = { "front-lead": 1, "deep-dive": 1, "p2-lead": 1, "p3-lead": 1, anchor: 1, feed: 4, "p2-stories": 12, "p3-stories": 24, "p4-stories": 8 };
export const PICTURE_COVERAGE_TARGET = 0.75; // 15 of 20 stories

export function pictureSlots(p: Paper): PictureSlot[] {
  const slots: PictureSlot[] = [];
  const add = (s: StoryBlock | undefined, key: string, big: boolean, group: string, where: string) => {
    if (s && (s.sourceIds?.length ?? 0) > 0) slots.push({ key, story: s, big, group, where });
  };
  add(p.front.lead, "front-lead", true, "front-lead", "front lead");
  add(p.page4.deepDive, "deep-dive", true, "deep-dive", "deep dive");
  add(p.page2.lead, "p2-lead", true, "p2-lead", "page 2 lead");
  add(p.page3.lead, "p3-lead", true, "p3-lead", "page 3 lead");
  add(p.front.anchor, "anchor", false, "anchor", "anchor");
  p.front.feed.forEach((s, i) => add(s, `feed-${i + 1}`, false, "feed", "feed story"));
  p.page2.stories.slice(0, GROUP_MAX["p2-stories"]).forEach((s, i) => add(s, `p2-story-${i + 1}`, false, "p2-stories", "page 2 story"));
  p.page3.stories.slice(0, GROUP_MAX["p3-stories"]).forEach((s, i) => add(s, `p3-story-${i + 1}`, false, "p3-stories", "page 3 story"));
  (p.page4.stories ?? []).slice(0, GROUP_MAX["p4-stories"]).forEach((s, i) => add(s, `p4-story-${i + 1}`, false, "p4-stories", "page 4 story"));
  return slots;
}

/** How many of the paper's printed stories carry a picture (leads, the deep
 *  dive, the anchor, feed and page stories; briefs and quick hits aren't stories). */
export function pictureCoverage(p: Paper): { withPicture: number; stories: number; share: number } {
  const stories = storyBlocks(p).filter((s) => s.paragraphs.length > 0);
  const withPicture = stories.filter((s) => s.image?.src).length;
  return { withPicture, stories: stories.length, share: stories.length ? withPicture / stories.length : 0 };
}

/** Printed pictures on each of the four pages (for the run log). */
export function picturesPerPage(p: Paper): number[] {
  const n = (list: (StoryBlock | undefined)[]) => list.filter((s) => s?.image?.src).length;
  return [
    n([p.front.lead, ...p.front.feed, p.front.anchor, ...(p.front.stories ?? [])]),
    n([p.page2.lead, ...p.page2.stories, ...(p.page2.rail ?? [])]),
    n([p.page3.lead, ...p.page3.stories, ...(p.page3.rail ?? [])]),
    n([p.page4.deepDive, ...(p.page4.stories ?? [])]),
  ];
}

/** Whether a picture repeats one already used — by address, or the same
 *  press photo from another site (seen on the first test: one Amazon photo
 *  on pages 3 and 4). */
export function isRepeat(img: PrintImage, used: PrintImage[]): boolean {
  return used.some((u) => u.sourceUrl === img.sourceUrl || samePicture(u.fingerprint, img.fingerprint));
}

export function fitsSlot(img: PrintImage, slot: Pick<PictureSlot, "big">): boolean {
  return !slot.big || img.width >= BIG_MIN_WIDTH_PX;
}

export function setPicture(s: StoryBlock, img: PrintImage): void {
  s.image = { src: img.src, alt: s.headline, credit: img.credit, sourceUrl: img.sourceUrl } satisfies ImageRef;
}

/** Puts each slot's own-source picture in place (the paper without the
 *  picture desk: the fallback edition, or when the desk can't run) — never
 *  the same picture twice, at most GROUP_MAX per group. The fit step may still
 *  shrink or drop them. Returns what went where, for the log. */
export function placeImages(p: Paper, images: Map<string, PrintImage>): string[] {
  const used: PrintImage[] = [];
  const notes: string[] = [];
  const count: Record<string, number> = {};
  for (const s of storyBlocks(p)) delete s.image;
  for (const slot of pictureSlots(p)) {
    if ((count[slot.group] ?? 0) >= GROUP_MAX[slot.group]) continue;
    const img = slot.story.sourceIds!.map((id) => images.get(id)).find((i): i is PrintImage => Boolean(i) && !isRepeat(i!, used) && fitsSlot(i!, slot));
    if (!img) continue;
    used.push(img);
    count[slot.group] = (count[slot.group] ?? 0) + 1;
    setPicture(slot.story, img);
    notes.push(`${slot.where}: ${img.credit} (${img.width}x${img.height})`);
  }
  return notes;
}

/** Downloads, checks and prepares one picture found for the picture desk
 *  (same checks as the items' own pictures; shared cache). */
export async function prepareFromUrl(url: string, credit: string, engine: LayoutEngine): Promise<PrintImage | undefined> {
  let v = judged.get(url);
  if (!v) judged.set(url, (v = fetchAndJudge(url, credit, engine)));
  const verdict = await v;
  return verdict.ok ? { ...verdict.image, credit } : undefined;
}

/** The preview image an article page declares (og:image), cached per page. */
export function articleImage(pageUrl: string): Promise<string | undefined> {
  let p = pageImages.get(pageUrl);
  if (!p) pageImages.set(pageUrl, (p = pageImage(pageUrl)));
  return p;
}

/** A small copy of a picture for Claude to look at (512px wide: ~210 visual tokens). */
export async function thumbnail(img: PrintImage, engine: LayoutEngine): Promise<string | undefined> {
  const b64 = img.src.split(",")[1];
  const t = b64 ? await engine.prepareImage(Buffer.from(b64, "base64"), "image/jpeg", 512).catch(() => undefined) : undefined;
  return t?.dataUrl.split(",")[1];
}

/** The paper as it's saved (paper.json, the database): each picture's web
 *  address instead of its embedded data, which would bloat every issue row. */
export function withoutImageData(p: Paper): Paper {
  const copy = structuredClone(p);
  for (const s of storyBlocks(copy)) if (s.image?.src?.startsWith("data:")) s.image.src = s.image.sourceUrl;
  return copy;
}
