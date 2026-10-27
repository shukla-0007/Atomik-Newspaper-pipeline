import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import type { CheckResult, FactCheckStats, Reader, SourceItem } from "../types/index.js";
import type { Paper, StoryBlock } from "../render/v2/types.js";
import { sentenceSplit } from "../render/v2/cards.js";
import { shortenSentences, type ShortenRequest } from "../editorial/v2/shorten.js";
import { ingestAll, sharedItems } from "../ingest/index.js";
import { buildMockPaper } from "../editorial/paperMock.js";
import type { LayoutEngine } from "../render/v2/render.js";
import { fitPaper, type FittedPaper } from "../render/v2/fit.js";
import { foreignFonts } from "../render/v2/pdfFonts.js";
import { criticalFailure, printedUnits, runPaperChecks } from "../checks/paper.js";
import { editionDate } from "./editionDate.js";
import { summarizeUsage, type ApiCallUsage, type UsageSummary } from "./usage.js";
import { FileStore } from "../store/file.js";
import type { Store } from "../store/index.js";
import { xAccountFor, xProfileFor, xSpendFor } from "../ingest/x.js";
import { deriveInterests } from "../editorial/v2/profile.js";
import { printedForName } from "./printedFor.js";
import { linksPageHtml, numberPaper } from "../render/v2/links.js";
import { feedbackPageUrl, linksSettings, linksSlug, writeLinksPage } from "./linksSite.js";
import { notifyPaperReady } from "./notify.js";
import { siteUrl } from "./mail.js";
import { placeImages, resolveImages, withoutImageData, type PrintImage } from "./images.js";
import { arrangeForPrint, dropBriefsRetellingDeepDive } from "./arrange.js";
import { markCoverage, shortlist } from "./weekRank.js";
import { currentTimings, timed, timingsLine, type StageTime } from "./runContext.js";
import { objectKeys, putObject, storageSettings, signedUrl } from "./storage.js";
import { storyGroups, withStoryIds } from "./stories.js";
import { gateFindings, holdReason, repairPaper, type GateContext, type GateFinding } from "./gate.js";
import { weekScore } from "./weekRank.js";
import { keywordsFrom } from "./text.js";
import { REPLAY_VERSION, replayFileName, writeReplay } from "./replay.js";

// One reader, end to end, for the Atomik News layout:
//   ingest -> build the paper (AI or no-AI) -> fit every page -> render the
//   4-page PDF -> checks -> (critically broken? rebuild as the fallback
//   edition) -> write outputs -> record the issue in the store.
// "No reader is ever skipped" (brief): ingestion failing, the editorial stage
// failing, or the finished paper failing a critical check all end in the
// fallback edition — no AI, each source's own text, so it can't depend on
// whatever just failed (the reader's X posts when they were fetched, shared
// web feeds only when they weren't).

export interface PipelineResult {
  reader: Reader;
  paper: Paper; // the fitted content that was printed
  items: SourceItem[];
  checks: CheckResult[];
  pageCount: number;
  pdfPath: string;
  paperPath: string;
  checksPath: string;
  usedFallback: boolean;
  fallbackReason?: string;
  variant: Paper["front"]["variant"];
  wordsTrimmed: number; // removed by the fit step, across all pages
  factCheckAuditPath?: string;
  usage?: UsageSummary;
  usagePath?: string;
  persistError?: string;
  linksUrl?: string; // the edition's links page (Cloudflare: written to data/links-site, run.ts deploys it; website: already in storage)
  pdfObject?: string; // hosted runs: where the PDF is in storage (lib/storage.ts)
  uploadError?: string; // hosted runs: the paper or its links page didn't reach storage (the issue isn't counted as done)
  timings: StageTime[]; // wall-clock time per stage (lib/runContext.ts)
  timingsPath: string;
  // The release gate (lib/gate.ts): what it repaired, and why the paper is held
  // (a hard rule still broken: saved, but the reader isn't emailed).
  gateNotes: string[];
  held?: string;
}

// Pictures are checked for the week's strongest items only (lib/weekRank.ts):
// a week is ~1,000+ items, and a picture is only needed for what can print.
const PICTURE_POOL = 450;

// What the editorial stage hands back. The AI stage (step 2d part iii) plugs in here.
export interface EditorialResult {
  paper: Paper;
  factCheck?: FactCheckStats;
  factCheckAudit?: unknown[];
  usage?: ApiCallUsage[];
  picturesPlaced?: boolean; // the picture desk chose the paper's pictures (don't re-place them)
  groupedIds?: string[]; // the items whose stories were grouped by the model (lib/stories.ts): one-liners are only added from these
  debug?: unknown; // the drafts behind the paper — saved so guard changes can be replayed on real output for free
}
export interface EditorialOptions {
  date: string;
  issueNumber?: number;
  // Tonight's checked pictures and the layout's browser, for the picture desk.
  images?: Map<string, PrintImage>;
  engine?: LayoutEngine;
}
export type EditorialStage = (reader: Reader, items: SourceItem[], opts: EditorialOptions) => Promise<EditorialResult>;

export interface PipelineOptions {
  outDir?: string;
  // Test-only hooks proving the fallback path triggers. Never set outside tests.
  simulateFailure?: "ingest" | "editorial";
  // Label the output with this date instead of today. Stage 1 has no nightly
  // source archive, so this relabels a fresh live fetch — it doesn't replay
  // a past night's data.
  date?: string;
  // Omitted = the free, no-AI paper (source text only). The AI stage costs real money.
  editorial?: EditorialStage;
  // TEST RUNS ONLY: fictional sample X posts instead of live X (see ingest/sampleX.ts).
  sampleX?: boolean;
  store?: Store;
  engine: LayoutEngine; // one headless browser shared across the night's readers
}

async function issueNumberOrUndefined(store: Store, readerCode: string, date: string): Promise<number | undefined> {
  try {
    return await store.nextIssueNumber(readerCode, date);
  } catch (err) {
    console.warn(`pipeline(${readerCode}): couldn't compute issue number (${String(err)}) — masthead will omit it`);
    return undefined;
  }
}

async function ingestSharedOnly(reader: Reader): Promise<SourceItem[]> {
  const { items } = await sharedItems(reader, []);
  return items;
}

interface Rendered {
  fitted: FittedPaper;
  pageCount: number;
  checks: CheckResult[];
  critical?: string;
  source: Paper; // what was fitted (with any shortened sentences): what a repair starts from
}

const FEEDBACK_TEXT = "Scan this code to tell us what you think: what you liked, what you didn't, what you'd add. It takes a minute.";

/** Every story in a paper, wherever it prints. */
export function allStories(p: Paper): StoryBlock[] {
  return [
    p.front.lead,
    p.front.anchor,
    ...(p.front.stories ?? []),
    ...p.front.feed,
    ...([p.page2, p.page3] as const).flatMap((s) => [s.lead, ...s.stories, ...(s.rail ?? [])]),
    p.page4.deepDive,
    ...(p.page4.stories ?? []),
  ].filter((s): s is StoryBlock => Boolean(s));
}

/** Given a paper and how it fitted, a version with sentences rewritten to fit — or undefined to keep the fit. */
export type Shorten = (paper: Paper, fitted: FittedPaper) => Promise<Paper | undefined>;

async function fitRenderCheck(engine: LayoutEngine, paper: Paper, pdfPath: string, itemsById: Map<string, SourceItem>, factCheck?: FactCheckStats, shorten?: Shorten): Promise<Rendered> {
  // "Curated from N sources": distinct publications and X accounts actually printed.
  const countSources = (p: Paper) =>
    new Set(printedUnits(p).flatMap((u) => u.sourceIds).map((id) => itemsById.get(id)).filter(Boolean).map((i) => (i!.source === "x" ? i!.author : i!.publication ?? i!.author))).size;
  let fitted = await fitPaper(engine, paper, countSources);
  // A story whose first sentence was cut at a word: rewritten to fit, then fitted again (editorial/v2/shorten.ts).
  const shorter = shorten ? await shorten(paper, fitted) : undefined;
  if (shorter) fitted = await fitPaper(engine, shorter, countSources);
  await engine.pdf(fitted.html, pdfPath);
  const bytes = await readFile(pdfPath);
  const pageCount = (await PDFDocument.load(bytes)).getPageCount();
  const unresolvedModules = (["front", "page2", "page3", "page4"] as const).flatMap((k) => fitted[k].unresolved.map((u) => `${k}:${u.module}`));
  const moduleSpace = (["front", "page2", "page3", "page4"] as const).flatMap((k) => fitted[k].final.map((m) => ({ module: `${k}:${m.module}`, spareMm: m.spareMm })));
  const checks = runPaperChecks(
    { front: fitted.front.page, page2: fitted.page2.page, page3: fitted.page3.page, page4: fitted.page4.page },
    { pageCount, unresolvedModules, foreignFonts: await foreignFonts(bytes), moduleSpace },
    itemsById,
    factCheck
  );
  return { fitted, pageCount, checks, critical: criticalFailure(checks), source: shorter ?? paper };
}

const printedOf = (r: Rendered): Paper => ({ front: r.fitted.front.page, page2: r.fitted.page2.page, page3: r.fitted.page3.page, page4: r.fitted.page4.page });
const spaceOf = (r: Rendered) => (["front", "page2", "page3", "page4"] as const).flatMap((k) => r.fitted[k].final.map((m) => ({ module: `${k}:${m.module}`, spareMm: m.spareMm })));

/**
 * The shortening step (editorial/v2/shorten.ts) as a function the fit can call.
 * Answers are kept by sentence and length in `answers`: the release gate fits
 * the paper again, and a sentence already asked about (shortened or refused)
 * isn't asked twice. Without `ask` (the replay test), only recorded answers are used.
 */
export function makeShorten(
  answers: Map<string, string | null>,
  ask?: (requests: ShortenRequest[]) => Promise<{ shortened: Map<string, string>; rejected: { key: string; why: string }[] }>
): Shorten {
  return async (p, f) => {
    const cuts = (["front", "page2", "page3", "page4"] as const).flatMap((k) => f[k].actions).filter((a) => a.action === "cut-sentence" && a.keptWords !== undefined && a.headline);
    if (!cuts.length) return undefined;
    const copy = structuredClone(p);
    const stories = allStories(copy);
    const asks = cuts.flatMap((a) => {
      const story = stories.find((s) => s.headline === a.headline);
      const first = story?.paragraphs[0] ? sentenceSplit(story.paragraphs[0])[0] : undefined;
      const context = story ? [story.headline, story.dek, ...story.paragraphs].filter(Boolean).join(" ") : "";
      return story && first ? [{ story, request: { key: a.module, headline: a.headline!, sentence: first, maxWords: a.keptWords!, context } }] : [];
    });
    if (!asks.length) return undefined;
    const fresh = ask ? asks.filter((x) => !answers.has(shortenKey(x.request))) : [];
    try {
      if (fresh.length && ask) {
        const { shortened, rejected } = await ask(fresh.map((x) => x.request));
        for (const x of fresh) answers.set(shortenKey(x.request), shortened.get(x.request.key) ?? null);
        console.log(`  shortened: ${shortened.size} of ${fresh.length} sentence(s) too long for their box${rejected.length ? ` (kept the cut: ${rejected.map((x) => `${x.key} — ${x.why}`).join("; ")})` : ""}`);
      }
      let changed = 0;
      for (const { story, request } of asks) {
        const t = answers.get(shortenKey(request));
        if (t) {
          story.paragraphs = [t];
          changed++;
        }
      }
      return changed ? copy : undefined;
    } catch (err) {
      console.warn(`  shortening unavailable (${String(err)}) — those sentences keep their cut`);
      return undefined;
    }
  };
}
export const shortenKey = (r: { sentence: string; maxWords: number }) => `${r.maxWords}|${r.sentence}`;

// Repair rounds after the first fit (each fits and renders the paper again).
const GATE_ROUNDS = 3;

export interface GateOutcome {
  rendered: Rendered;
  notes: string[]; // what the gate repaired, in order
  findings: GateFinding[]; // what's still wrong after the repairs
  held?: string; // a hard rule still broken
}

/**
 * Fits, renders and checks the paper, then runs the release gate (lib/gate.ts)
 * on what printed: repairs, fits again, up to GATE_ROUNDS times. A paper that
 * fails a critical check is returned as is (the caller rebuilds it as the
 * fallback edition and gates that). The gate's result is added to the checks
 * as "release-gate". Exported for the replay test (test-fixtures/replay-test.ts).
 */
export async function fitAndGate(
  engine: LayoutEngine,
  paper: Paper,
  pdfPath: string,
  itemsById: Map<string, SourceItem>,
  ctx: GateContext,
  factCheck?: FactCheckStats,
  shorten?: Shorten
): Promise<GateOutcome> {
  let r = await fitRenderCheck(engine, paper, pdfPath, itemsById, factCheck, shorten);
  if (r.critical) return { rendered: r, notes: [], findings: [] };
  const notes: string[] = [];
  for (let round = 0; round < GATE_ROUNDS; round++) {
    const findings = gateFindings(printedOf(r), ctx, spaceOf(r));
    if (!findings.length) break;
    const fix = repairPaper(r.source, findings, ctx);
    notes.push(...fix.notes);
    if (!fix.changed) break;
    const next = await fitRenderCheck(engine, fix.paper, pdfPath, itemsById, factCheck, shorten);
    if (next.critical) {
      // Never trade a printable paper for a broken one: keep the last good fit (and its PDF).
      notes.push(`repair round ${round + 1} broke the layout (${next.critical}) — kept the paper before it`);
      await engine.pdf(r.fitted.html, pdfPath);
      break;
    }
    r = next;
  }
  const findings = gateFindings(printedOf(r), ctx, spaceOf(r));
  const held = holdReason(findings);
  const soft = findings.filter((f) => !f.hard);
  r.checks.push({
    name: "release-gate",
    passed: !held,
    detail: [held ? `HELD: ${held}` : undefined, soft.length ? `left: ${soft.map((f) => `${f.rule} ${f.path} (${f.detail})`).join("; ")}` : undefined, notes.length ? `repaired: ${notes.join("; ")}` : undefined].filter(Boolean).join(" — ") || undefined,
  });
  return { rendered: r, notes, findings, held };
}

export async function runPipelineForReader(reader: Reader, options: PipelineOptions): Promise<PipelineResult> {
  const outDir = path.resolve(options.outDir ?? "data/output");
  await mkdir(outDir, { recursive: true });
  const store = options.store ?? new FileStore(outDir);
  const date = options.date ?? editionDate();
  const issueNumber = await issueNumberOrUndefined(store, reader.readerCode, date);

  let items: SourceItem[];
  let usedFallback = false;
  let fallbackReason: string | undefined;
  let sourcesFailed = false;
  try {
    if (options.simulateFailure === "ingest") throw new Error("simulated ingestion failure (test-only)");
    items = await ingestAll(reader, { sampleX: options.sampleX });
  } catch (err) {
    console.warn(`pipeline(${reader.readerCode}): ingestion failed (${String(err)}) — falling back to shared-only sources`);
    usedFallback = true;
    sourcesFailed = true;
    fallbackReason = `ingestion failed: ${String(err)}`;
    items = await ingestSharedOnly(reader);
  }
  // The week's signals: how many outlets ran each story (lib/weekRank.ts).
  markCoverage(items);
  // Story ids, decided once for this paper (lib/stories.ts): the reader's own
  // copies, so readers built at the same time never share them.
  items = withStoryIds(items);
  const grouped = storyGroups(items);
  if (grouped.size) console.log(`  stories: ${grouped.size} told by more than one item (same link or title), ${[...grouped.values()].reduce((n, g) => n + g.length, 0)} items`);

  // A reader without set interests gets them from their X (user decision,
  // 2026-10-02): what they post and what they follow. AI runs only (it's a
  // Claude call); saved with the run so the profile can be checked.
  let profiled: Reader = reader;
  const extraUsage: ApiCallUsage[] = [];
  const xProfile = xProfileFor(reader);
  if (options.editorial && reader.interests.length === 0 && xProfile) {
    try {
      const { derived, usage } = await timed("interests from X", () => deriveInterests(xProfile, items));
      extraUsage.push(usage);
      profiled = { ...reader, interests: derived.interests };
      console.log(`  interests from X: ${derived.interests.join(" · ")}`);
      console.log(`  profile: ${derived.summary}`);
      // Shown to the reader on their account page (user decision, 2026-10-24).
      await store.saveDerivedInterests(reader.readerCode, derived.interests).catch((err) => console.warn(`  interests from X not saved for the account page (${String(err)})`));
      await writeFile(
        path.join(outDir, `${date}-${reader.readerCode}-profile.json`),
        JSON.stringify({ handle: xProfile.handle, name: xProfile.name, bio: xProfile.bio, derived, ownPostsRead: xProfile.ownPosts.length, followed: xProfile.followed }, null, 2),
        "utf-8"
      );
    } catch (err) {
      console.warn(`pipeline(${reader.readerCode}): interests from X unavailable (${String(err)}) — choosing stories without them`);
    }
  }
  // Pictures (step 2e): found and checked before the editorial stage, so the
  // writer knows which items have one. Never allowed to stop the paper.
  let images = new Map<string, PrintImage>();
  try {
    const started = Date.now();
    // Plus every X post that came with a picture: the writer keeps the week's most-liked posts, whatever their score here.
    const pool = [...new Set([...shortlist(items, profiled, PICTURE_POOL), ...items.filter((i) => i.source === "x" && i.image)])];
    const r = await timed("pictures: check", () => resolveImages(pool, options.engine));
    images = r.images;
    const why = Object.entries(r.rejected).map(([k, n]) => `${n} ${k}`).join(", ");
    console.log(`  pictures: ${images.size} print-quality of ${r.tried} items checked in ${Math.round((Date.now() - started) / 1000)}s${why ? ` (not used: ${why})` : ""}`);
  } catch (err) {
    console.warn(`pipeline(${reader.readerCode}): pictures unavailable tonight (${String(err)}) — printing without`);
  }
  const itemsById = new Map(items.map((i) => [i.id, i]));
  // Printed for the X account's own name when the paper is built from it.
  const paperReader: Reader = { ...profiled, name: printedForName(reader.name, xAccountFor(reader)) };
  if (paperReader.name !== reader.name) console.log(`  printed for: ${paperReader.name} (the name on the X account)`);
  const fallbackPaper = () => buildMockPaper(paperReader, items, { date, issueNumber, fallback: true, sourcesFailed, pictured: (id) => images.has(id) });

  let paper: Paper;
  let factCheck: FactCheckStats | undefined;
  let factCheckAudit: unknown[] | undefined;
  let apiUsage: ApiCallUsage[] | undefined;
  let picturesPlaced = false;
  let editorialDebug: unknown;
  let groupedIds: Set<string> | undefined;
  try {
    if (options.simulateFailure === "editorial") throw new Error("simulated editorial-stage failure (test-only)");
    if (usedFallback) {
      paper = fallbackPaper();
    } else if (options.editorial) {
      const r = await options.editorial(paperReader, items, { date, issueNumber, images, engine: options.engine });
      picturesPlaced = r.picturesPlaced === true;
      paper = r.paper;
      factCheck = r.factCheck;
      factCheckAudit = r.factCheckAudit;
      editorialDebug = r.debug;
      if (r.groupedIds) groupedIds = new Set(r.groupedIds);
      if (r.debug) await writeFile(path.join(outDir, `${date}-${reader.readerCode}-editorial-debug.json`), JSON.stringify(r.debug, null, 2)).catch(() => {});
      // An earlier failed run for the same date mustn't look like this one's.
      await rm(path.join(outDir, `${date}-${reader.readerCode}-editorial-failure.json`), { force: true }).catch(() => {});
      apiUsage = r.usage ? [...extraUsage, ...r.usage] : extraUsage.length ? extraUsage : undefined;
    } else {
      paper = buildMockPaper(paperReader, items, { date, issueNumber, fallback: false, pictured: (id) => images.has(id) });
    }
  } catch (err) {
    console.warn(`pipeline(${reader.readerCode}): editorial stage failed (${String(err)}) — falling back`);
    usedFallback = true;
    fallbackReason = fallbackReason ?? `editorial stage failed: ${String(err)}`;
    // The editorial stage can fail AFTER billed API calls; keep that spend visible.
    const partial = (err as { partialUsage?: ApiCallUsage[] }).partialUsage;
    if (partial || extraUsage.length) apiUsage = [...extraUsage, ...(partial ?? [])];
    // The drafts and guard logs at the point of failure, for diagnosis without a paid re-run.
    const debug = (err as { debug?: unknown }).debug;
    if (debug) editorialDebug = { error: String(err), ...(debug as object) };
    if (debug) {
      const failurePath = path.join(outDir, `${date}-${reader.readerCode}-editorial-failure.json`);
      await writeFile(failurePath, JSON.stringify({ error: String(err), ...(debug as object) }, null, 2)).catch(() => {});
      console.warn(`  editorial failure details: ${path.relative(process.cwd(), failurePath)}`);
    }
    paper = fallbackPaper();
  }

  // The edition's links page: a number on every item and a QR per page to that
  // page's links (off unless configured; never for sample-X test runs, whose
  // posts are fictional).
  const links = options.sampleX ? undefined : linksSettings();
  const slug = links ? linksSlug(date) : undefined;
  // The paper as the editorial stage left it, before arranging: kept for the replay bundle.
  let beforeArranging: Paper | undefined;
  const withLinks = (p: Paper, deskPlaced = false): Paper => {
    // The picture desk has already chosen the AI paper's pictures; any other
    // paper (the fallback edition) gets its stories' own pictures.
    if (!deskPlaced) {
      const placed = placeImages(p, images);
      if (placed.length) console.log(`  pictures placed: ${placed.join(" · ")}`);
    }
    beforeArranging = withoutImageData(p);
    // Every story card carries a picture; the rest become one-line headlines (lib/arrange.ts).
    const arranged = arrangeForPrint(p);
    if (arranged.length) console.log(`  arranged: ${arranged.join(" · ")}`);
    const retold = dropBriefsRetellingDeepDive(p, [...itemsById.values()]);
    if (retold.length) console.log(`  one-liners retelling the deep dive, left out: ${retold.join(" · ")}`);
    if (links && slug) {
      p.front.masthead.linksUrl = `${links.baseUrl}/${slug}`;
      // Feedback on this very paper: its own code in the feedback box (and a link at the top of the links page).
      const feedback = feedbackPageUrl(links, slug);
      if (feedback) p.page4.feedback = { ...p.page4.feedback, url: feedback, text: FEEDBACK_TEXT };
      numberPaper(p);
    } else if (options.sampleX) {
      // A test edition prints the same codes and numbers as a real one (user,
      // 2026-10-26: a test paper without them looked as if they'd been removed,
      // with an empty feedback box), and is laid out exactly like one. Nothing
      // is published for a test (its X posts are fictional), so its codes open
      // the website's "this page doesn't exist".
      const site = siteUrl();
      if (site) {
        const testSlug = linksSlug(date);
        p.front.masthead.linksUrl = `${site}/l/${testSlug}`;
        p.page4.feedback = { ...p.page4.feedback, url: `${site}/feedback/${testSlug}`, text: FEEDBACK_TEXT };
        numberPaper(p);
        console.log(`  test edition: codes printed as on a real paper (${site}); nothing published`);
      }
    }
    return p;
  };

  // AI papers only: a sentence the fit could only cut at a word is rewritten
  // shorter by Haiku, checked in code, and the paper fitted again (user,
  // 2026-10-25: no half-written text). A failure keeps the cut.
  const shortenUsage: ApiCallUsage[] = [];
  const shortenAnswers = new Map<string, string | null>();
  const shortenCuts = makeShorten(shortenAnswers, async (requests) => {
    const r = await shortenSentences(requests);
    shortenUsage.push(r.usage);
    return r;
  });

  const pdfPath = path.join(outDir, `${date}-${reader.readerCode}.pdf`);
  // The release gate's context: unprinted items for filling holes, most relevant to this reader first.
  const interestWords = keywordsFrom(profiled.interests);
  const gateCtx: GateContext = {
    itemsById,
    reader: paperReader,
    pool: items
      .filter((i) => !groupedIds || usedFallback || groupedIds.has(i.id))
      .map((i, n) => ({ i, n, s: weekScore(i, interestWords) }))
      .sort((a, b) => b.s - a.s || a.n - b.n)
      .map((x) => x.i),
  };
  let g = await timed("fit + PDF", () => fitAndGate(options.engine, withLinks(paper, picturesPlaced && !usedFallback), pdfPath, itemsById, gateCtx, factCheck, options.editorial && !usedFallback ? shortenCuts : undefined));
  let r = g.rendered;
  if (r.critical && !usedFallback) {
    console.warn(`pipeline(${reader.readerCode}): paper failed a critical check (${r.critical}) — rebuilding as the fallback edition`);
    usedFallback = true;
    fallbackReason = r.critical;
    factCheck = undefined; // the fallback is source text only, nothing was fact-checked
    factCheckAudit = undefined;
    g = await timed("fit + PDF", () => fitAndGate(options.engine, withLinks(fallbackPaper()), pdfPath, itemsById, gateCtx));
    r = g.rendered;
  }
  if (g.notes.length) console.log(`  release gate: ${g.notes.length} repair(s) — ${g.notes.join(" · ")}`);
  if (g.held) console.warn(`  release gate: HELD, the reader won't be emailed — ${g.held}`);

  const fitted: Paper = { front: r.fitted.front.page, page2: r.fitted.page2.page, page3: r.fitted.page3.page, page4: r.fitted.page4.page };
  const paperPath = path.join(outDir, `${date}-${reader.readerCode}-paper.json`);
  // Saved with each picture's address, not its data (a few hundred KB each).
  const saved = withoutImageData(fitted);
  await writeFile(paperPath, JSON.stringify(saved, null, 2), "utf-8");
  const checksPath = path.join(outDir, `${date}-${reader.readerCode}-checks.json`);
  await writeFile(checksPath, JSON.stringify(r.checks, null, 2), "utf-8");
  await writeFile(
    path.join(outDir, `${date}-${reader.readerCode}-fit.json`),
    JSON.stringify({ variant: r.fitted.front.variant, front: r.fitted.front.actions, page2: r.fitted.page2.actions, page3: r.fitted.page3.actions, page4: r.fitted.page4.actions }, null, 2),
    "utf-8"
  );

  // Hosted runs (lib/storage.ts): the PDF and the links page reach storage
  // before the issue is recorded, so a recorded paper always has both — a
  // resumed run skips only readers whose paper is safely stored.
  const storage = options.sampleX ? undefined : storageSettings();
  let uploadError: string | undefined;
  let linksUrl: string | undefined;
  if (slug && links && fitted.front.masthead.linksUrl) {
    const html = linksPageHtml(fitted, itemsById);
    await writeFile(path.join(outDir, `${date}-${reader.readerCode}-links.html`), html, "utf-8");
    try {
      await writeLinksPage(slug, html, links.host);
      linksUrl = fitted.front.masthead.linksUrl;
    } catch (err) {
      uploadError = `links page: ${String(err)}`;
    }
  }
  let pdfObject: string | undefined;
  if (storage) {
    try {
      await timed("upload", async () => putObject(storage, objectKeys.pdf(date, reader.readerCode), await readFile(pdfPath), "application/pdf"));
      pdfObject = objectKeys.pdf(date, reader.readerCode);
    } catch (err) {
      uploadError = [uploadError, `PDF: ${String(err)}`].filter(Boolean).join("; ");
    }
  }
  if (uploadError) console.warn(`pipeline(${reader.readerCode}): paper built but not stored (${uploadError}) — a resumed run builds it again`);

  let factCheckAuditPath: string | undefined;
  if (factCheckAudit) {
    factCheckAuditPath = path.join(outDir, `${date}-${reader.readerCode}-factcheck-audit.json`);
    await writeFile(factCheckAuditPath, JSON.stringify(factCheckAudit, null, 2), "utf-8");
  }
  if (shortenUsage.length) apiUsage = [...(apiUsage ?? []), ...shortenUsage];
  let usage: UsageSummary | undefined;
  let usagePath: string | undefined;
  if (apiUsage) {
    usage = summarizeUsage(apiUsage);
    usagePath = path.join(outDir, `${date}-${reader.readerCode}-usage.json`);
    await writeFile(usagePath, JSON.stringify(usage, null, 2), "utf-8");
  }

  let persistError: string | undefined;
  try {
    await timed("save", () => store.saveIssue({
      readerCode: reader.readerCode,
      date,
      issueNumber,
      status: usedFallback ? "fallback" : "built",
      fallbackReason,
      pageCount: r.pageCount,
      pdfPath,
      pdfObject: uploadError ? undefined : pdfObject,
      linksUrl,
      checks: r.checks,
      factCheck,
      usage,
      xSpend: xSpendFor(reader.readerCode),
      paper: saved,
      items,
    }));
  } catch (err) {
    persistError = String(err);
    console.warn(`pipeline(${reader.readerCode}): paper built but not recorded in the ${store.kind} store (${persistError})`);
  }
  // "Your paper is ready" (lib/notify.ts), once the paper is safely stored and recorded.
  if (g.held) console.log("  email: not sent (held by the release gate)");
  else if (storage && pdfObject && !uploadError && !persistError) {
    const mailed = await notifyPaperReady(
      { readerCode: reader.readerCode, date, name: fitted.front.masthead.readerName, pdfObject, linksUrl, feedbackUrl: fitted.page4.feedback.url },
      (key) => signedUrl(storage, key, 7 * 86_400, `atomik-news-${date}.pdf`)
    );
    console.log(`  email: ${mailed}`);
  }

  const wordsTrimmed = (["front", "page2", "page3", "page4"] as const).reduce((n, k) => n + r.fitted[k].wordsRemoved, 0);
  // Stage timings (user decision, 2026-10-02), saved with the edition's other files.
  const timings = currentTimings();
  const timingsPath = path.join(outDir, `${date}-${reader.readerCode}-timings.json`);
  await writeFile(timingsPath, JSON.stringify(timings.map((t) => ({ stage: t.stage, seconds: Math.round(t.ms) / 1000 })), null, 2), "utf-8");
  if (timings.length) console.log(`  timings: ${timingsLine(timings)}`);
  // The replay bundle (lib/replay.ts): everything this paper was built from, so
  // later code changes can be tested on it for free (npm run test:replay).
  try {
    const bytes = await writeReplay(path.join(outDir, replayFileName(date, reader.readerCode)), {
      version: REPLAY_VERSION,
      date,
      readerCode: reader.readerCode,
      reader: paperReader,
      mode: usedFallback ? "fallback" : options.editorial ? "ai" : "free",
      items: items.map((i) => (i.image ? { ...i, image: { url: i.image.url, credit: i.image.credit } } : i)),
      pictured: [...images.keys()],
      editorial: editorialDebug,
      editorialPaper: beforeArranging,
      shortened: Object.fromEntries(shortenAnswers),
      printed: saved,
      checks: r.checks,
      gate: { notes: g.notes, held: g.held },
    });
    console.log(`  replay bundle: ${Math.round(bytes / 1024)} KB`);
  } catch (err) {
    console.warn(`  replay bundle not written (${String(err)})`);
  }

  // The run files, next to the PDF in storage — best effort: the paper itself is already safe.
  if (storage) {
    const runFiles = ["paper.json", "checks.json", "fit.json", "factcheck-audit.json", "usage.json", "profile.json", "timings.json", "links.html", "editorial-failure.json", "replay.json.gz"];
    for (const name of runFiles) {
      const file = path.join(outDir, `${date}-${reader.readerCode}-${name}`);
      const body = await readFile(file).catch(() => undefined);
      if (!body) continue;
      await putObject(storage, objectKeys.runFile(date, reader.readerCode, `${date}-${reader.readerCode}-${name}`), body, name.endsWith(".html") ? "text/html; charset=utf-8" : name.endsWith(".gz") ? "application/gzip" : "application/json").catch((err) =>
        console.warn(`  run file ${name} not stored (${String(err)})`)
      );
    }
  }
  return {
    reader,
    paper: fitted,
    items,
    checks: r.checks,
    pageCount: r.pageCount,
    pdfPath,
    paperPath,
    checksPath,
    usedFallback,
    fallbackReason,
    variant: r.fitted.front.variant,
    wordsTrimmed,
    factCheckAuditPath,
    usage,
    usagePath,
    persistError,
    linksUrl,
    pdfObject: uploadError ? undefined : pdfObject,
    uploadError,
    timings,
    timingsPath,
    gateNotes: g.notes,
    held: g.held,
  };
}
