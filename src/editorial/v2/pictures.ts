import type Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SourceItem } from "../../types/index.js";
import { isPriced, type ApiCallUsage } from "../../lib/usage.js";
import type { Paper } from "../../render/v2/types.js";
import type { LayoutEngine } from "../../render/v2/render.js";
import { stripHtml } from "../../lib/text.js";
import { articleImage, fitsSlot, GROUP_MAX, isRepeat, mapLimited, pictureSlots, prepareFromUrl, setPicture, thumbnail, type PictureSlot, type PrintImage } from "../../lib/images.js";
import { client, MODEL_HAIKU, usageFrom, wordCount } from "./shared.js";

// The picture desk (user decisions, 2026-10-01): many more pictures (the
// slot plan in lib/images.ts, up to 16), and only good, relevant ones. Runs
// after the fact-check, on the assembled paper:
//   1. Each slot's candidates: its own items' pictures (feed, X, article page).
//   2. Where those fall short, Claude (Haiku, web search) finds other coverage
//      of the same story — its pages' preview images become candidates — and
//      names a subject for free licensed photos (Wikimedia Commons) and a topic
//      for stock photos (Pixabay with PIXABAY_API_KEY; Pexels with PEXELS_API_KEY).
//   3. Every candidate passes the same checks as own pictures (size, shape, not
//      a logo or text card, not a repeat).
//   4. Claude (Sonnet 5.5, vision) sees up to four candidates per slot with what
//      each one's source says it shows, and picks the best relevant one or none.
//      No slot gets a picture it didn't approve; when nothing fits, no picture.
// Claude can't be used to name people in images: a picture of a named person
// is trusted only when its own source says who it is.
// If the desk fails, the paper keeps the stories' own pictures (placeImages).

export const MODEL_PICTURE_JUDGE = "claude-sonnet-5-5";
const MAX_CANDIDATES = 4;
// The web-search bill (user decision, 2026-10-01: "increase the web search to
// 3 searches" and "at least 15 of 20 stories with a picture"): up to 3 searches
// per story, for up to PICTURE_SEARCH_SLOTS stories a paper (default 32 since
// the picture-card layout, 2026-10-01: a story without a picture prints only as
// a headline — in practice every story without a good picture). ~$0.05-0.07
// per story searched.
const SEARCHES_PER_SLOT = 3;
const MAX_SEARCHED_SLOTS = Math.max(0, Math.floor(Number(process.env.PICTURE_SEARCH_SLOTS ?? 32)) || 0);
const SLOTS_PER_EDITOR_CALL = 6; // ~24 thumbnails a call, so each judgment stays focused
const UA = "AtomikNews/1.0 (https://atomikgrowth.com)"; // Wikimedia asks every API client to identify itself

export type CandidateKind = "own" | "coverage" | "licensed" | "stock";
export interface Candidate {
  id: string; // e.g. "p2-story-1:b"
  kind: CandidateKind;
  img: PrintImage;
  context: string; // what its source says the picture is
}
export interface Leads {
  articles: { url: string; title: string }[];
  subject: string;
  topic: string;
}

const KIND_LABEL: Record<CandidateKind, string> = {
  own: "from the story's own source",
  coverage: "from another outlet's coverage",
  licensed: "free licensed photo (Wikimedia Commons)",
  stock: "stock photo (Pixabay or Pexels)",
};

// ---- Step 2: where else to look (Haiku + web search) -------------------------

const LEADS_SYSTEM = `You help a newspaper's picture desk. You get one news story. Use web search (up to three times — vary the query: the company or person, the product, the event) to find other news articles reporting this same story, preferably ones with a photo, then call report_leads once:
- articles: up to 3 URLs from your search results of articles about this exact story (not the story's own link). None if nothing matches.
- subject: a short Wikimedia Commons search phrase for the story's main photographable subject — a named person, company, product, building or place (e.g. "Jensen Huang", "Nvidia headquarters", "Tesla Cybercab"). Empty if there's no specific subject.
- topic: 2-4 words for a stock photo of the story's general scene (e.g. "electric delivery trucks", "data center servers"). Empty if a stock photo would mislead.`;

const LEADS_TOOL: Anthropic.Tool = {
  name: "report_leads",
  description: "Report where pictures for this story can be found.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      articles: { type: "array", items: { type: "string" }, description: "URLs of other articles on this same story, from the search results" },
      subject: { type: "string" },
      topic: { type: "string" },
    },
    required: ["articles", "subject", "topic"],
    additionalProperties: false,
  },
};

/** Reads the search call's answer: the reported leads, keeping only article
 *  URLs that came back from an actual search (never an invented link) and
 *  aren't the story's own. Without a report, the search results themselves. Exported for tests. */
export function leadsFrom(content: Anthropic.ContentBlock[], ownUrls: string[]): Leads {
  const results = new Map<string, string>();
  for (const b of content) {
    if (b.type === "web_search_tool_result" && Array.isArray(b.content)) for (const r of b.content) results.set(r.url, r.title);
  }
  const norm = (u: string) => u.replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/, "");
  const own = new Set(ownUrls.map(norm));
  const report = content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === "report_leads")?.input as Partial<{ articles: unknown; subject: unknown; topic: unknown }> | undefined;
  const picked = Array.isArray(report?.articles) ? report!.articles.filter((u): u is string => typeof u === "string") : [...results.keys()];
  const articles = picked.filter((u) => results.has(u) && !own.has(norm(u))).slice(0, 3).map((url) => ({ url, title: results.get(url) ?? "" }));
  return { articles, subject: typeof report?.subject === "string" ? report.subject.trim() : "", topic: typeof report?.topic === "string" ? report.topic.trim() : "" };
}

async function findLeads(slot: PictureSlot, byId: Map<string, SourceItem>): Promise<{ leads: Leads; usage: ApiCallUsage }> {
  const items = slot.story.sourceIds!.map((id) => byId.get(id)).filter((i): i is SourceItem => Boolean(i));
  const brief = [
    `Headline: ${slot.story.headline}`,
    `Story: ${slot.story.paragraphs.join(" ").split(/\s+/).slice(0, 80).join(" ")}`,
    `Its sources: ${items.map((i) => `${i.source === "x" ? i.author : i.publication ?? ""} ${i.url ?? ""}`.trim()).join("; ")}`,
  ].join("\n");
  const response = await client().messages.create({
    model: MODEL_HAIKU,
    max_tokens: 1024,
    system: LEADS_SYSTEM,
    messages: [{ role: "user", content: brief }],
    tools: [{ type: "web_search_20250305", name: "web_search", max_uses: SEARCHES_PER_SLOT }, LEADS_TOOL],
    tool_choice: { type: "auto" },
  });
  return { leads: leadsFrom(response.content, items.map((i) => i.url ?? "")), usage: usageFrom(`pictures:search:${slot.key}`, MODEL_HAIKU, response) };
}

// ---- Free sources: Wikimedia Commons, Pexels ---------------------------------

export interface FoundPhoto {
  url: string;
  width: number;
  height: number;
  credit: string;
  context: string;
}

// Licences a printed, possibly commercial paper may use with credit: public
// domain, CC0, CC BY, CC BY-SA. Never NC (non-commercial) or ND (no derivatives:
// the slots crop).
const OK_LICENCE = /^(public domain|pd\b|cc0|cc by(-sa)?(\s|-)?[0-9.]*$)/i;

/** Parses a Wikimedia Commons search (generator=search, prop=imageinfo). Exported for tests. */
export function parseCommons(json: unknown): FoundPhoto[] {
  const pages = Object.values(((json as { query?: { pages?: Record<string, unknown> } })?.query?.pages ?? {}) as Record<string, { title?: string; index?: number; imageinfo?: Record<string, unknown>[] }>);
  const out: (FoundPhoto & { index: number })[] = [];
  for (const page of pages) {
    const info = page.imageinfo?.[0] as { thumburl?: string; thumbwidth?: number; thumbheight?: number; mime?: string; extmetadata?: Record<string, { value?: string }> } | undefined;
    if (!info?.thumburl || !/^image\/(jpeg|png|webp)$/.test(info.mime ?? "")) continue;
    const meta = info.extmetadata ?? {};
    const licence = stripHtml(meta.LicenseShortName?.value ?? "").trim();
    if (!OK_LICENCE.test(licence) || /\b(nc|nd)\b/i.test(licence)) continue;
    const artist = stripHtml(meta.Artist?.value ?? "").trim().slice(0, 40) || "Wikimedia Commons";
    const title = (page.title ?? "").replace(/^File:/, "").replace(/\.[a-z]+$/i, "");
    const description = stripHtml(meta.ImageDescription?.value ?? "").trim().slice(0, 200);
    out.push({
      url: info.thumburl,
      width: info.thumbwidth ?? 0,
      height: info.thumbheight ?? 0,
      credit: `${artist} / ${licence}, Wikimedia Commons`,
      context: `file "${title}"${description ? `: ${description}` : ""}`,
      index: page.index ?? 99,
    });
  }
  return out.sort((a, b) => a.index - b.index).map(({ index: _index, ...photo }) => photo);
}

async function commons(subject: string): Promise<FoundPhoto[]> {
  const q = new URLSearchParams({ action: "query", format: "json", generator: "search", gsrsearch: `${subject} filetype:bitmap`, gsrnamespace: "6", gsrlimit: "5", prop: "imageinfo", iiprop: "url|size|mime|extmetadata", iiurlwidth: "1280" });
  const res = await fetch(`https://commons.wikimedia.org/w/api.php?${q}`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
  return res?.ok ? parseCommons(await res.json().catch(() => ({}))) : [];
}

/** Parses a Pexels search. Exported for tests. */
export function parsePexels(json: unknown): FoundPhoto[] {
  const photos = ((json as { photos?: unknown[] })?.photos ?? []) as { width?: number; height?: number; photographer?: string; alt?: string; src?: { large2x?: string; large?: string } }[];
  return photos
    .filter((p) => p.src?.large2x || p.src?.large)
    .map((p) => ({ url: (p.src!.large2x ?? p.src!.large)!, width: p.width ?? 0, height: p.height ?? 0, credit: `${(p.photographer ?? "").trim() || "Photographer"} / Pexels`, context: `stock photo: ${(p.alt ?? "").trim() || "no description"}` }));
}

/** Parses a Pixabay search (largeImageURL: up to 1280px, open to every API key). Exported for tests. */
export function parsePixabay(json: unknown): FoundPhoto[] {
  const hits = ((json as { hits?: unknown[] })?.hits ?? []) as { largeImageURL?: string; imageWidth?: number; imageHeight?: number; user?: string; tags?: string }[];
  return hits
    .filter((h) => h.largeImageURL)
    .map((h) => {
      const scale = Math.min(1, 1280 / Math.max(h.imageWidth ?? 1280, h.imageHeight ?? 1)); // largeImageURL's longest side is at most 1280
      return {
        url: h.largeImageURL!,
        width: Math.round((h.imageWidth ?? 0) * scale),
        height: Math.round((h.imageHeight ?? 0) * scale),
        credit: `${(h.user ?? "").trim() || "Pixabay contributor"} / Pixabay`,
        context: `stock photo: ${(h.tags ?? "").trim() || "no description"}`,
      };
    });
}

// Pixabay's API terms: "Requests must be cached for 24 hours" — each search is
// kept on disk for a day (data/cache/pixabay, not committed) and reused.
const PIXABAY_CACHE = path.resolve("data/cache/pixabay");
const DAY_MS = 24 * 60 * 60 * 1000;

async function pixabay(topic: string, key: string): Promise<FoundPhoto[]> {
  const file = path.join(PIXABAY_CACHE, `${createHash("sha1").update(topic.toLowerCase()).digest("hex")}.json`);
  const cached = await readFile(file, "utf-8").then((s) => JSON.parse(s) as { at: number; json: unknown }).catch(() => undefined);
  if (cached && Date.now() - cached.at < DAY_MS) return parsePixabay(cached.json);
  // The key goes in the query string (Pixabay's API design); this URL is never logged.
  const q = new URLSearchParams({ key, q: topic.slice(0, 100), image_type: "photo", orientation: "horizontal", safesearch: "true", per_page: "3", min_width: "1000" });
  const res = await fetch(`https://pixabay.com/api/?${q}`, { signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
  if (!res?.ok) return [];
  const json = await res.json().catch(() => ({}));
  await mkdir(PIXABAY_CACHE, { recursive: true }).then(() => writeFile(file, JSON.stringify({ at: Date.now(), json }))).catch(() => {});
  return parsePixabay(json);
}

/** Stock photos: Pixabay when PIXABAY_API_KEY is set (Pexels paused new API
 *  keys, 2026-09-30), else Pexels when PEXELS_API_KEY is set, else none. */
async function stock(topic: string): Promise<FoundPhoto[]> {
  const pixabayKey = process.env.PIXABAY_API_KEY?.trim();
  if (pixabayKey) return pixabay(topic, pixabayKey);
  return pexels(topic);
}

async function pexels(topic: string): Promise<FoundPhoto[]> {
  const key = process.env.PEXELS_API_KEY?.trim();
  if (!key) return [];
  const q = new URLSearchParams({ query: topic, per_page: "3", orientation: "landscape" });
  const res = await fetch(`https://api.pexels.com/v1/search?${q}`, { headers: { Authorization: key }, signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
  return res?.ok ? parsePexels(await res.json().catch(() => ({}))) : [];
}

// ---- Step 4: the picture editor (Sonnet 5.5, vision) -------------------------

const JUDGE_SYSTEM = `You are the picture editor of a printed tech newspaper. For each slot you see the story and up to four candidate pictures, each labelled with where it came from and what its source says it shows. Choose the best picture for the slot, or "none". Call choose_pictures once, with one choice for every slot.

A picture must:
- be relevant to THIS story: its subject, company, product, person, place or event. A picture of something else — another company's product, a different event, a generic scene when the story is about something specific — is "none".
- not mislead: never pick a picture that would make a reader believe something the story doesn't say.
- be a real picture, not mostly text: reject screenshots of text or tweets, title cards, charts full of text, and a bare logo (unless the story is about that brand and nothing better fits).
- be clear and printable: not blurry, not heavily watermarked, works when cropped to a wide box.
- be fit for print: nothing graphic, gory or distressing.

People: never identify anyone from their face. A picture of a named person is acceptable only if its source text names that person; otherwise treat the people in it as unidentified, and accept it only if the story doesn't depend on who they are.
Prefer, in order: the story's own picture or another outlet's news photo of it; a licensed photo of the story's subject; a stock photo that plainly shows the story's topic (a data centre for a story about data centres, a delivery drone for one about drone delivery). A stock photo must never be something a reader could take for the story's own people, product or event, and must not show identifiable people.
The paper is laid out in picture cards: a story without a picture prints only as a one-line headline. So when a candidate is relevant and printable, choose it rather than "none" — but never at the cost of the rules above.
Give a short reason for every choice, including "none". Set weak to true when your pick is only a logo, a generic graphic or a poor fit — or when you chose none — and a real photo of the story's subject would serve the reader better; the desk will then look further.`;

const CHOOSE_TOOL: Anthropic.Tool = {
  name: "choose_pictures",
  description: "Report the chosen picture (or none) for every slot.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      choices: {
        type: "array",
        items: {
          type: "object",
          properties: {
            slot: { type: "string" },
            candidate: { type: "string", description: 'the chosen candidate\'s id, or "none"' },
            weak: { type: "boolean", description: "true if your pick is only a logo, a generic graphic or a poor fit (or none) and a real photo of the story's subject would serve the reader better" },
            reason: { type: "string" },
          },
          required: ["slot", "candidate", "weak", "reason"],
          additionalProperties: false,
        },
      },
    },
    required: ["choices"],
    additionalProperties: false,
  },
};

export interface Choice {
  slot: string;
  candidate?: string; // undefined = none
  reason: string;
  raw?: string; // what the editor wrote, when it wasn't a candidate id (kept for diagnosis)
  weak?: boolean; // the editor would prefer a better picture (a logo, a generic graphic, none)
  missing?: boolean; // the editor's answer left this slot out
}

/** Reads the candidate the editor named for a slot. It should be the exact id
 *  ("p2-story-2:a"), but on the nineteenth run (2026-10-01) every page-2 answer
 *  whose reason approved a picture still placed none — the id didn't match.
 *  Also accepted: the id inside longer text ("Candidate p2-story-2:a (own)")
 *  or the bare letter ("a"). Anything else, or "none", is no picture. */
function candidateId(slot: string, written: string, list: Candidate[]): string | undefined {
  const w = written.trim();
  if (!w || /^none\b/i.test(w)) return undefined;
  if (list.some((c) => c.id === w)) return w;
  const inside = list.find((c) => new RegExp(`(^|[^\\w-])${c.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(w));
  if (inside) return inside.id;
  const letter = /^(?:candidate\s+)?([a-d])[).:]?$/i.exec(w)?.[1]?.toLowerCase();
  return letter && list.some((c) => c.id === `${slot}:${letter}`) ? `${slot}:${letter}` : undefined;
}

/** Validates the editor's answer: one choice per known slot, a candidate that
 *  belongs to that slot, or none. A slot it skipped gets no picture. Exported for tests. */
export function choicesFrom(input: unknown, candidates: Map<string, Candidate[]>): Choice[] {
  const raw = Array.isArray((input as { choices?: unknown })?.choices) ? ((input as { choices: unknown[] }).choices as Partial<{ slot: unknown; candidate: unknown; reason: unknown; weak: unknown }>[]) : [];
  const out: Choice[] = [];
  for (const [slot, list] of candidates) {
    const c = raw.find((r) => r.slot === slot);
    const written = typeof c?.candidate === "string" ? c.candidate : "none";
    const id = candidateId(slot, written, list);
    const reason = typeof c?.reason === "string" ? c.reason : c ? "" : "no answer for this slot — left without a picture";
    out.push({ slot, candidate: id, reason, ...(c ? {} : { missing: true }), ...(c?.weak === true ? { weak: true } : {}), ...(c && !id && !/^\s*none\b/i.test(written) ? { raw: written.slice(0, 80) } : {}) });
  }
  return out;
}

async function judgePage(page: string, slots: PictureSlot[], candidates: Map<string, Candidate[]>, engine: LayoutEngine): Promise<{ choices: Choice[]; usage: ApiCallUsage }> {
  const content: Anthropic.Beta.BetaContentBlockParam[] = [{ type: "text", text: `Page: ${page}. ${slots.length} slot(s).` }];
  for (const slot of slots) {
    const list = candidates.get(slot.key) ?? [];
    content.push({ type: "text", text: `\nSLOT ${slot.key} — ${slot.where}\nHeadline: ${slot.story.headline}\nStory: ${slot.story.paragraphs.join(" ").split(/\s+/).slice(0, 70).join(" ")}` });
    for (const c of list) {
      const thumb = await thumbnail(c.img, engine);
      if (!thumb) continue;
      content.push({ type: "text", text: `Candidate ${c.id} — ${KIND_LABEL[c.kind]}; its source: ${c.context}` });
      content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: thumb } });
    }
  }
  const response = await client().beta.messages.create({
    model: MODEL_PICTURE_JUDGE,
    max_tokens: 8000,
    // A declined request is re-run server-side on Anthropic's recommended
    // fallback model instead of failing (claude-api skill default for Sonnet 5.5).
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium" },
    system: JUDGE_SYSTEM,
    messages: [{ role: "user", content }],
    tools: [CHOOSE_TOOL],
    tool_choice: { type: "auto" }, // Sonnet 5.5 doesn't accept a forced tool choice
  });
  const model = isPriced(response.model) ? response.model : MODEL_PICTURE_JUDGE;
  const usage: ApiCallUsage = {
    stage: `pictures:judge:${page}`,
    model,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
    cacheCreationInputTokens: response.usage.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: response.usage.cache_read_input_tokens ?? 0,
  };
  if (response.stop_reason === "refusal") throw Object.assign(new Error(`picture editor declined page ${page}`), { usage });
  const call = response.content.find((b) => b.type === "tool_use" && b.name === "choose_pictures");
  if (!call || call.type !== "tool_use") throw Object.assign(new Error(`picture editor gave no choices for page ${page} (stop: ${response.stop_reason})`), { usage });
  const own = new Map([...candidates].filter(([k]) => slots.some((s) => s.key === k)));
  return { choices: choicesFrom(call.input, own), usage };
}

// ---- The desk ----------------------------------------------------------------

const PAGE_OF: Record<string, string> = { "front-lead": "1", anchor: "1", feed: "1", "p2-lead": "2", "p2-stories": "2", "p3-lead": "3", "p3-stories": "3", "deep-dive": "4", "p4-stories": "4" };

function ownCandidates(slot: PictureSlot, images: Map<string, PrintImage>, byId: Map<string, SourceItem>): Candidate[] {
  const out: Candidate[] = [];
  for (const id of slot.story.sourceIds ?? []) {
    const img = images.get(id);
    const item = byId.get(id);
    if (!img || !fitsSlot(img, slot) || isRepeat(img, out.map((c) => c.img))) continue;
    const what = item ? `${item.source === "x" ? `${item.author} on X` : item.publication ?? ""}: "${item.title ?? item.text.split(/\s+/).slice(0, 20).join(" ")}"` : img.credit;
    out.push({ id: "", kind: "own", img, context: what });
  }
  return out.slice(0, 2);
}

export interface DeskResult {
  usage: ApiCallUsage[];
  audit: Record<string, unknown>[];
  placed: string[];
}

// The desk's outside calls, replaceable in tests (test-fixtures/pictures-test.ts).
export interface DeskDeps {
  findLeads: typeof findLeads;
  judgePage: typeof judgePage;
  articleImage: (url: string) => Promise<string | undefined>;
  prepare: (url: string, credit: string, engine: LayoutEngine) => Promise<PrintImage | undefined>;
  commons: (subject: string) => Promise<FoundPhoto[]>;
  stock: (topic: string) => Promise<FoundPhoto[]>;
}
const REAL: DeskDeps = { findLeads, judgePage, articleImage, prepare: prepareFromUrl, commons, stock };

/** Runs the picture desk on an assembled paper and places the approved
 *  pictures. A page whose judging fails keeps its stories' own pictures. */
export async function pictureDesk(paper: Paper, byId: Map<string, SourceItem>, images: Map<string, PrintImage>, engine: LayoutEngine, deps: DeskDeps = REAL): Promise<DeskResult> {
  const usage: ApiCallUsage[] = [];
  const audit: Record<string, unknown>[] = [];
  const slots = pictureSlots(paper);
  const candidates = new Map<string, Candidate[]>(slots.map((s) => [s.key, ownCandidates(s, images, byId)]));
  const searched = new Set<string>();
  const searchable = (s: PictureSlot) => !searched.has(s.key) && wordCount(s.story.paragraphs.join(" ")) >= 12;
  const labelIds = (list: Candidate[], key: string) => {
    list.splice(MAX_CANDIDATES);
    list.forEach((c, i) => (c.id = `${key}:${String.fromCharCode(97 + i)}`));
  };

  // Steps 2-3 for one slot: other coverage, a licensed photo of its subject, stock.
  const search = async (slot: PictureSlot): Promise<number> => {
    searched.add(slot.key);
    try {
      const { leads, usage: u } = await deps.findLeads(slot, byId);
      usage.push(u);
      const found: Omit<Candidate, "id">[] = [];
      for (const a of leads.articles) {
        const imgUrl = await deps.articleImage(a.url);
        const host = new URL(a.url).hostname.replace(/^www\./, "");
        const img = imgUrl ? await deps.prepare(imgUrl, host, engine) : undefined;
        if (img) found.push({ kind: "coverage", img, context: `${host}: "${a.title}"` });
      }
      for (const [kind, photos] of [["licensed", leads.subject ? await deps.commons(leads.subject) : []], ["stock", leads.topic ? await deps.stock(leads.topic) : []]] as const) {
        for (const ph of photos.slice(0, 2)) {
          const img = await deps.prepare(ph.url, ph.credit, engine);
          if (img) found.push({ kind, img, context: ph.context });
        }
      }
      const list = candidates.get(slot.key)!;
      const before = list.length;
      for (const f of found) if (fitsSlot(f.img, slot) && !isRepeat(f.img, list.map((c) => c.img))) list.push({ id: "", ...f });
      audit.push({ stage: "picture-desk", action: "searched", slot: slot.key, headline: slot.story.headline, articles: leads.articles.length, subject: leads.subject, topic: leads.topic, found: found.length });
      return list.length - before;
    } catch (err) {
      audit.push({ stage: "picture-desk", action: "search-failed", slot: slot.key, detail: String(err) });
      return 0;
    }
  };

  // Step 4: the picture editor, one call per page (at most ~20 thumbnails each).
  const choices = new Map<string, Choice>();
  const failedSlots = new Set<string>(); // slots whose editor call failed: their own pictures only
  const judge = async (subset: PictureSlot[], round: number) => {
    const pages = ["1", "2", "3", "4"]
      .map((n) => ({ n, slots: subset.filter((s) => PAGE_OF[s.group] === n && candidates.get(s.key)!.length > 0) }))
      .flatMap(({ n, slots: all }) => Array.from({ length: Math.ceil(all.length / SLOTS_PER_EDITOR_CALL) }, (_, i) => ({ n, slots: all.slice(i * SLOTS_PER_EDITOR_CALL, (i + 1) * SLOTS_PER_EDITOR_CALL) })));
    await mapLimited(pages, 4, async ({ n, slots: pageSlots }) => {
      try {
        const r = await deps.judgePage(n, pageSlots, candidates, engine);
        usage.push(r.usage);
        for (const c of r.choices) choices.set(c.slot, c);
        // Stories its answer left out are asked about again, once (user decision,
        // 2026-10-01: the twenty-second run's anchor and a feed story went
        // without pictures only because the answer skipped them).
        const skipped = pageSlots.filter((s) => choices.get(s.key)?.missing);
        if (skipped.length) {
          try {
            const again = await deps.judgePage(n, skipped, candidates, engine);
            usage.push(again.usage);
            for (const c of again.choices) choices.set(c.slot, c);
            audit.push({ stage: "picture-desk", action: "re-asked", round, page: n, slots: skipped.map((s) => s.key), answered: again.choices.filter((c) => !c.missing).length });
          } catch (err) {
            const u = (err as { usage?: ApiCallUsage }).usage;
            if (u) usage.push(u);
            audit.push({ stage: "picture-desk", action: "re-ask-failed", round, page: n, slots: skipped.map((s) => s.key), detail: String(err) });
          }
        }
      } catch (err) {
        const u = (err as { usage?: ApiCallUsage }).usage;
        if (u) usage.push(u);
        // A failed second look keeps the first round's choices.
        if (round === 1) for (const s of pageSlots) failedSlots.add(s.key);
        audit.push({ stage: "picture-desk", action: "judge-failed", round, page: n, detail: String(err), fallback: round === 1 ? "the stories' own pictures" : "the first round's choices" });
      }
    });
  };

  // Round 1: search where the story's own pictures fall short, then judge everything.
  const needy = slots.filter((s) => (candidates.get(s.key)!.length === 0 || (s.big && candidates.get(s.key)!.length < 2)) && searchable(s)).slice(0, MAX_SEARCHED_SLOTS);
  await mapLimited(needy, 4, async (slot) => void (await search(slot)));
  for (const [key, list] of candidates) labelIds(list, key);
  await judge(slots, 1);

  // Round 2 (user decision, 2026-10-01 — the anchor printed a bare Google logo
  // it never looked past): where the editor picked nothing or flagged its pick
  // as weak (a logo, a generic graphic), search too and let it look again.
  const retry = slots
    .filter((s) => !failedSlots.has(s.key) && searchable(s) && (() => { const c = choices.get(s.key); return !c?.candidate || c.weak === true; })())
    .slice(0, Math.max(0, MAX_SEARCHED_SLOTS - searched.size));
  const gained: PictureSlot[] = [];
  await mapLimited(retry, 4, async (slot) => {
    if ((await search(slot)) > 0) gained.push(slot);
  });
  for (const s of gained) labelIds(candidates.get(s.key)!, s.key);
  if (gained.length) await judge(gained, 2);

  // Place: plan order, group limits, never the same picture twice.
  const used: PrintImage[] = [];
  const count: Record<string, number> = {};
  const placed: string[] = [];
  for (const s of slots) delete s.story.image;
  for (const slot of slots) {
    if ((count[slot.group] ?? 0) >= GROUP_MAX[slot.group]) continue;
    const list = candidates.get(slot.key)!;
    const choice = choices.get(slot.key);
    const chosen = failedSlots.has(slot.key) ? list.find((c) => c.kind === "own") : list.find((c) => c.id === choice?.candidate);
    if (choice || failedSlots.has(slot.key)) {
      audit.push({ stage: "picture-desk", action: chosen ? "chosen" : "none", slot: slot.key, headline: slot.story.headline, candidates: list.map((c) => `${c.id} ${c.kind} ${c.img.credit}`), chosen: chosen ? `${chosen.kind}: ${chosen.img.credit} ${chosen.img.sourceUrl}` : undefined, reason: choice?.reason, ...(choice?.weak ? { weak: true } : {}), ...(choice?.raw ? { editorWrote: choice.raw } : {}) });
    }
    if (!chosen || isRepeat(chosen.img, used)) continue;
    used.push(chosen.img);
    count[slot.group] = (count[slot.group] ?? 0) + 1;
    setPicture(slot.story, chosen.img);
    placed.push(`${slot.where}: ${chosen.img.credit} (${chosen.kind})`);
  }
  return { usage, audit, placed };
}
