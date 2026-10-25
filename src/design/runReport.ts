import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import type { SourceItem } from "../types/index.js";
import type { BriefItem, Paper, StoryBlock } from "../render/v2/types.js";
import { costForCall, type ApiCallUsage } from "../lib/usage.js";

// A run report (user request, 2026-10-02: "every detail about them — the time
// they each took, what steps were taken to make them, where all the content
// came from"). Reads what a run saved in data/output for one edition date —
// timings, usage, the fact-check and picture-desk audit, the fit log, checks,
// the X profile, the printed paper — plus the reader's ingested items
// (data/raw) and the run's console log, and writes one HTML page. Free.
//
//   npm run report -- --date 2026-10-03 [--log data/output/2026-10-03-run.log]

if (existsSync(".env")) process.loadEnvFile();
const { values } = parseArgs({ options: { date: { type: "string" }, log: { type: "string" }, out: { type: "string" } } });
const date = values.date;
if (!date) {
  console.error("usage: npm run report -- --date YYYY-MM-DD [--log run.log] [--out report.html]");
  process.exit(1);
}
const OUT_DIR = path.resolve("data/output");
const logPath = values.log ?? path.join(OUT_DIR, `${date}-run.log`);
const log = existsSync(logPath) ? readFileSync(logPath, "utf-8").split("\n") : [];
const json = <T>(p: string): T | undefined => (existsSync(p) ? (JSON.parse(readFileSync(p, "utf-8")) as T) : undefined);
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const money = (n: number) => `$${n.toFixed(n < 0.1 ? 3 : 2)}`;
const secs = (s: number) => (s < 10 ? `${s.toFixed(1)}s` : s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, "0")}s`);

const handles = new Map((process.env.X_HANDLES ?? "").split(",").map((e) => e.split(":").map((x) => x.trim())).filter((p) => p.length === 2) as [string, string][]);
const codes = readdirSync(OUT_DIR)
  .map((f) => new RegExp(`^${date}-(R\\d+)-paper\\.json$`).exec(f)?.[1])
  .filter((c): c is string => Boolean(c))
  .sort();
if (!codes.length) {
  console.error(`no papers for ${date} in ${OUT_DIR}`);
  process.exit(1);
}

type Audit = Record<string, unknown> & { stage: string; action?: string };
interface Unit {
  where: string;
  kind: "story" | "brief" | "quote" | "wire" | "fact";
  headline: string;
  text?: string;
  sourceIds: string[];
  image?: StoryBlock["image"];
}

/** Every printed item, page by page, in reading order. */
function unitsOf(p: Paper): Unit[] {
  const out: Unit[] = [];
  const story = (where: string, s: StoryBlock | undefined) => {
    if (s && (s.paragraphs.length || s.sourceIds?.length)) out.push({ where, kind: "story", headline: s.headline, text: s.paragraphs.join(" "), sourceIds: s.sourceIds ?? [], image: s.image });
  };
  const briefs = (where: string, list: BriefItem[]) => list.forEach((b) => out.push({ where, kind: "brief", headline: [b.lead, b.text].filter(Boolean).join(" "), sourceIds: b.sourceIds ?? [] }));
  story("Front · lead", p.front.lead);
  (p.front.stories ?? []).forEach((s, i) => story(`Front · card ${i + 1}`, s));
  briefs("Front · In brief", p.front.inBrief);
  p.front.feed.forEach((s, i) => story(`Front · this week in your feed ${i + 1}`, s));
  p.front.wire.forEach((w) => out.push({ where: "Front · VC Wire", kind: "wire", headline: `${w.company}${w.amount ? ` — ${w.amount}` : ""}: ${w.note}`, sourceIds: w.sourceIds ?? [] }));
  for (const [n, sp] of [[2, p.page2], [3, p.page3]] as const) {
    story(`Page ${n} · lead`, sp.lead);
    sp.stories.forEach((s, i) => story(`Page ${n} · card ${i + 1}`, s));
    (sp.rail ?? []).forEach((s, i) => story(`Page ${n} · rail card ${i + 1}`, s));
    if (sp.quote) out.push({ where: `Page ${n} · pull quote`, kind: "quote", headline: sp.quote.quote, sourceIds: sp.quote.sourceIds ?? [] });
    briefs(`Page ${n} · quick hits`, sp.quickHits);
  }
  story("Page 4 · deep dive", p.page4.deepDive);
  (p.page4.stories ?? []).forEach((s, i) => story(`Page 4 · card ${i + 1}`, s));
  if (p.page4.funFact) out.push({ where: "Page 4 · fun fact", kind: "fact", headline: p.page4.funFact.text, sourceIds: p.page4.funFact.sourceIds ?? [] });
  briefs("Page 4 · more this week", p.page4.moreThisWeek);
  return out;
}

function rawItems(code: string): Map<string, SourceItem> {
  const dir = path.resolve("data/raw");
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(`-${code}.json`)).map((f) => path.join(dir, f)) : [];
  files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  const items = files.length ? (JSON.parse(readFileSync(files[0], "utf-8")) as SourceItem[]) : [];
  return new Map(items.map((i) => [i.id, i]));
}

const outlet = (i: SourceItem | undefined) => (!i ? "unknown source" : i.source === "x" ? i.author : i.publication ?? i.author);
const host = (u: string | undefined) => {
  try {
    return u ? new URL(u).hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
};

interface ReaderReport {
  code: string;
  name: string;
  handle?: string;
  html: string;
  row: { status: string; seconds: number; cost: number; xCost?: string; pictures: string; checks: string; stories: number; sources: number };
}

const allStageSeconds: number[] = [];

function readerReport(code: string): ReaderReport {
  const base = path.join(OUT_DIR, `${date}-${code}`);
  const paper = json<Paper>(`${base}-paper.json`)!;
  const timings = json<{ stage: string; seconds: number }[]>(`${base}-timings.json`) ?? [];
  const usage = json<{ calls: ApiCallUsage[]; totalCostUsd: number }>(`${base}-usage.json`);
  const audit = json<Audit[]>(`${base}-factcheck-audit.json`) ?? [];
  const fit = json<Record<string, { module: string; action: string; detail: string }[]>>(`${base}-fit.json`) ?? {};
  const checks = json<{ name: string; passed: boolean; skipped?: boolean; detail?: string }[]>(`${base}-checks.json`) ?? [];
  const profile = json<{ handle: string; name?: string; bio?: string; derived: { interests: string[]; summary: string }; ownPostsRead: number; followed: { username: string; name?: string; bio?: string }[] }>(`${base}-profile.json`);
  const items = rawItems(code);
  const lines = log.filter((l) => l.startsWith(`[${code}] `)).map((l) => l.slice(code.length + 3));
  const find = (re: RegExp) => lines.find((l) => re.test(l))?.trim();
  const handle = profile?.handle ?? handles.get(code);
  const name = paper.front.masthead.readerName;

  // --- summary numbers ---
  const status = /Status: FALLBACK/.test(lines.join("\n")) ? "Fallback edition" : "Built";
  const seconds = Number(/done in (?:(\d+)m )?(\d+(?:\.\d+)?)s/.exec(find(/^done in/) ?? "")?.slice(1).reduce((n, v, i) => n + (v ? Number(v) * (i === 0 ? 60 : 1) : 0), 0) ?? 0) || timings.reduce((n, t) => n + t.seconds, 0);
  const cost = usage?.totalCostUsd ?? 0;
  const xCost = /est\. cost <= (\$[\d.]+)/.exec(find(/ingest\(x\)/) ?? "")?.[1];
  const pictures = /pictures per page ([\d / ]+)/.exec(find(/PDF:/) ?? "")?.[1]?.trim() ?? "";
  const failedChecks = checks.filter((c) => !c.passed && !c.skipped);
  const units = unitsOf(paper);
  const stories = units.filter((u) => u.kind === "story");
  const sourceIds = new Set(units.flatMap((u) => u.sourceIds));

  // --- time by stage ---
  for (const t of timings) allStageSeconds.push(t.seconds);
  const timeRows = timings.map((t) => `<div class="bar-row"><span class="bar-label">${esc(t.stage)}</span><span class="bar-track"><span class="bar" data-s="${t.seconds}"></span></span><span class="bar-val num">${secs(t.seconds)}</span></div>`).join("");

  // --- cost by stage ---
  const byStage = new Map<string, { calls: number; cost: number; inTok: number; outTok: number; searches: number; models: Set<string> }>();
  for (const c of usage?.calls ?? []) {
    const k = c.stage.startsWith("pictures") ? (c.stage.includes("search") ? "picture desk: web search" : "picture desk: picture editor") : c.stage.replace(/:.*/, "");
    const e = byStage.get(k) ?? { calls: 0, cost: 0, inTok: 0, outTok: 0, searches: 0, models: new Set<string>() };
    e.calls++;
    e.cost += costForCall(c);
    e.inTok += c.inputTokens + (c.cacheCreationInputTokens ?? 0) + (c.cacheReadInputTokens ?? 0);
    e.outTok += c.outputTokens;
    e.searches += c.webSearches ?? 0;
    e.models.add(c.model.replace(/^claude-/, ""));
    byStage.set(k, e);
  }
  const costRows = [...byStage].sort((a, b) => b[1].cost - a[1].cost).map(([k, e]) => `<tr><td>${esc(k)}</td><td>${esc([...e.models].join(", "))}</td><td class="num">${e.calls}</td><td class="num">${e.inTok.toLocaleString("en-US")}</td><td class="num">${e.outTok.toLocaleString("en-US")}</td><td class="num">${e.searches || ""}</td><td class="num">${money(e.cost)}</td></tr>`).join("");

  // --- steps ---
  const ofStage = (s: string, a?: string) => audit.filter((e) => e.stage === s && (!a || e.action === a));
  const timeOf = (stage: string) => timings.find((t) => t.stage === stage)?.seconds;
  const t = (stage: string) => (timeOf(stage) !== undefined ? `<span class="step-time num">${secs(timeOf(stage)!)}</span>` : "");
  const guards = audit.filter((e) => e.stage.startsWith("guards"));
  const guardCounts = new Map<string, number>();
  for (const g of guards) guardCounts.set(String(g.action), (guardCounts.get(String(g.action)) ?? 0) + 1);
  const factChecks = ofStage("fact-check");
  const desk = { searched: ofStage("picture-desk", "searched"), chosen: ofStage("picture-desk", "chosen"), none: ofStage("picture-desk", "none") };
  const kinds = new Map<string, number>();
  for (const c of desk.chosen) {
    const k = String(c.chosen ?? "").split(":")[0];
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  }
  const searches = (usage?.calls ?? []).reduce((n, c) => n + (c.webSearches ?? 0), 0);
  const refillGaps = ofStage("refill-gaps")[0] as { called?: boolean; gaps?: { slot: string; count: number; why: string }[] } | undefined;
  const refillAdded = ofStage("refill", "added");
  const writeProblem = ofStage("write-problem")[0];
  const writeRepair = ofStage("write-repair")[0];
  const fitActions = Object.values(fit).flat().filter((a) => typeof a === "object" && a);
  const fitTrims = fitActions.filter((a) => a.action === "trim-sentence" || a.action === "cut-sentence").length;
  const fitDrops = fitActions.filter((a) => a.action === "drop-item").length;
  const step = (title: string, body: string, time = "") => `<li class="step"><div class="step-head"><span class="step-title">${title}</span>${time}</div><div class="step-body">${body}</div></li>`;
  const details = (summary: string, inner: string) => (inner ? `<details><summary>${summary}</summary>${inner}</details>` : "");
  const steps = [
    step("Collected the week's web news", esc(find(/web item\(s\) this week/) ?? "") + (find(/feed\(s\) failed/) ? `<br><span class="muted">${esc(find(/feed\(s\) failed/))}: ${esc(lines.filter((l) => /^\s+- https?:/.test(l)).map((l) => l.trim().slice(2)).join("; "))}</span>` : ""), t("ingest: web")),
    step("Read X", handle ? `${esc(find(/ingest\(x\)/)?.replace(/^ingest\(x\): /, "") ?? "")}` : "No X handle for this reader", t("ingest: X")),
    step(
      profile ? "Worked out interests from X" : "Used the reader's set interests",
      profile
        ? `${esc(profile.derived.summary)}<div class="chips">${profile.derived.interests.map((i) => `<span class="chip">${esc(i)}</span>`).join("")}</div><span class="muted">From the bio, ${profile.ownPostsRead} of their own recent posts, ${profile.followed.length} followed accounts and the week's most-liked posts from them.</span>`
        : esc(find(/interests/) ?? "Interests from the reader record"),
      t("interests from X")
    ),
    step("Checked pictures", esc(find(/^\s*pictures: \d+ print-quality/) ?? ""), t("pictures: check")),
    step("Selected the week's items", esc(lines.filter((l) => /^select:/.test(l)).join(" · ") || "The pool was small enough to pass on whole"), t("select")),
    step(
      "Wrote the paper",
      writeProblem
        ? `First answer unusable (${esc(writeProblem.error)}). ${writeRepair ? `Rewrote only ${esc((writeRepair.sections as string[]).join(" and "))}.` : "Wrote the whole paper again."}`
        : "Written in one call",
      t("write")
    ),
    step("Applied the accuracy rules (code)", guards.length ? [...guardCounts].map(([a, n]) => `${n} ${esc(a)}`).join(" · ") + details("What changed", `<ul class="mini">${guards.slice(0, 40).map((g) => `<li><code>${esc(g.path)}</code> ${esc(g.action)}: ${esc(g.reason)}${g.detail ? ` <span class="muted">— ${esc(String(g.detail).slice(0, 160))}</span>` : ""}</li>`).join("")}</ul>`) : "Nothing to change"),
    step("Filled short slots", refillGaps?.called ? `${(refillGaps.gaps ?? []).map((g) => `${esc(g.slot)} (${esc(g.why)})`).join(", ")} → ${refillAdded.length} added` : refillGaps ? "Shortfalls too small to be worth a call" : "No gaps", t("refill")),
    step("Fact-checked every printed unit", `${factChecks.length} unit(s) changed` + details("Changes", `<ul class="mini">${factChecks.map((f) => `<li><code>${esc(f.path)}</code> ${esc(f.kind)}${f.reason ? `: ${esc(f.reason)}` : ""}</li>`).join("")}</ul>`), t("fact-check")),
    step(
      "Picture desk",
      `${desk.searched.length} stories searched online (${searches} web searches) · ${desk.chosen.length} pictures approved (${[...kinds].map(([k, n]) => `${n} ${esc(k)}`).join(", ")}) · ${desk.none.length} stories left without one` +
        details("Every decision", `<ul class="mini">${[...desk.chosen, ...desk.none].map((d) => `<li><b>${esc(d.headline)}</b> — ${d.action === "chosen" ? esc(String(d.chosen).replace(/ https?:\S+/, "")) : "no picture"}${d.reason ? ` <span class="muted">· ${esc(d.reason)}</span>` : ""}</li>`).join("")}</ul>`),
      t("picture desk")
    ),
    step("Arranged the picture cards", esc(find(/arranged:/)?.replace(/^arranged: /, "") ?? "")),
    step("Fitted the pages", `${fitTrims} text block(s) trimmed, ${fitDrops} item(s) dropped · ${esc(/(\d+) words trimmed/.exec(find(/PDF:/) ?? "")?.[0] ?? "")}`, t("fit + PDF")),
    step("Checked the paper", `${checks.length - failedChecks.length} of ${checks.length} checks passed` + (failedChecks.length ? `<ul class="mini">${failedChecks.map((c) => `<li><b>${esc(c.name)}</b>: ${esc(c.detail)}</li>`).join("")}</ul>` : "")),
    step("Saved", esc(find(/Links page:/) ?? "Saved to the database"), t("save")),
  ].join("");

  // --- where the content came from ---
  const mix = new Map<string, { n: number; kind: string }>();
  for (const id of sourceIds) {
    const i = items.get(id);
    const k = outlet(i);
    mix.set(k, { n: (mix.get(k)?.n ?? 0) + 1, kind: i?.source === "x" ? "X account" : "website" });
  }
  const xSources = [...sourceIds].filter((id) => items.get(id)?.source === "x").length;
  const mixChips = [...mix].sort((a, b) => b[1].n - a[1].n).map(([k, v]) => `<span class="chip ${v.kind === "X account" ? "chip-x" : ""}">${esc(k)} <b class="num">${v.n}</b></span>`).join("");
  const kindOf = new Map(desk.chosen.map((c) => [String(c.headline), String(c.chosen ?? "").split(":")[0]]));
  let currentPage = "";
  const rows = units
    .map((u) => {
      const page = u.where.split(" · ")[0];
      const head = page !== currentPage ? `<tr class="page-row"><th colspan="3">${esc(page)}</th></tr>` : "";
      currentPage = page;
      const srcs = u.sourceIds
        .map((id) => {
          const i = items.get(id);
          const when = i?.publishedAt ? new Date(i.publishedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : "";
          const signal = [i?.coverage && i.coverage > 1 ? `${i.coverage} outlets` : "", i?.engagement ? `${i.engagement.likes.toLocaleString("en-US")} likes` : ""].filter(Boolean).join(", ");
          return i?.url ? `<a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(outlet(i))}</a> <span class="muted">${esc(when)}${signal ? ` · ${esc(signal)}` : ""}</span>` : `<span class="muted">${esc(id)}</span>`;
        })
        .join("<br>");
      const pic = u.image ? `<span class="pic">${esc(kindOf.get(u.headline) ?? "own")} · ${u.image.sourceUrl ? `<a href="${esc(u.image.sourceUrl)}" target="_blank" rel="noopener">${esc(u.image.credit ?? host(u.image.sourceUrl))}</a>` : esc(u.image.credit)}</span>` : u.kind === "story" ? `<span class="muted">no picture</span>` : "";
      return `${head}<tr><td><span class="where">${esc(u.where.split(" · ")[1] ?? u.where)}</span><div class="unit-head">${esc(u.headline)}</div></td><td>${srcs}</td><td>${pic}</td></tr>`;
    })
    .join("");

  const followed = profile ? `<p class="muted small">Follows (read this run): ${profile.followed.map((f) => `@${esc(f.username)}`).join(", ")}</p>` : "";

  const html = `<section class="reader" id="${code}" data-reader="${code}">
    <header class="reader-head">
      <div><h2>${esc(name)}</h2><p class="muted">${esc(code)}${handle ? ` · <a href="https://x.com/${esc(handle)}" target="_blank" rel="noopener">@${esc(handle)}</a>` : ""}${profile?.bio ? ` · “${esc(profile.bio)}”` : ""}</p></div>
      <span class="state ${status === "Built" ? "ok" : "warn"}">${status}</span>
    </header>
    <dl class="figures">
      <div><dt>Time</dt><dd class="num">${secs(seconds)}</dd></div>
      <div><dt>Claude cost</dt><dd class="num">${money(cost)}</dd></div>
      <div><dt>X cost (at most)</dt><dd class="num">${esc(xCost ?? "—")}</dd></div>
      <div><dt>Pictures per page</dt><dd class="num">${esc(pictures)}</dd></div>
      <div><dt>Stories · sources</dt><dd class="num">${stories.length} · ${sourceIds.size}</dd></div>
      <div><dt>Checks</dt><dd class="num">${checks.length - failedChecks.length}/${checks.length}</dd></div>
    </dl>
    <div class="cols">
      <div class="panel"><h3>Time by stage</h3><div class="bars">${timeRows}</div></div>
      <div class="panel"><h3>Cost by stage</h3><div class="scroll"><table class="data"><thead><tr><th>Stage</th><th>Model</th><th class="num">Calls</th><th class="num">Tokens in</th><th class="num">Out</th><th class="num">Searches</th><th class="num">Cost</th></tr></thead><tbody>${costRows}</tbody></table></div></div>
    </div>
    <div class="panel"><h3>Steps taken</h3><ol class="steps">${steps}</ol></div>
    <div class="panel"><h3>Where the content came from</h3>
      <p class="small">${sourceIds.size} source items printed: ${xSources} X posts, ${sourceIds.size - xSources} web articles, from ${mix.size} accounts and outlets.</p>
      <div class="chips">${mixChips}</div>${followed}
      <div class="scroll"><table class="data units"><thead><tr><th>Printed item</th><th>Source(s)</th><th>Picture</th></tr></thead><tbody>${rows}</tbody></table></div>
    </div>
    ${details(`Run log for ${esc(code)} (${lines.length} lines)`, `<pre class="log">${esc(lines.join("\n"))}</pre>`)}
  </section>`;
  return { code, name, handle, html, row: { status, seconds, cost, xCost, pictures, checks: `${checks.length - failedChecks.length}/${checks.length}`, stories: stories.length, sources: sourceIds.size } };
}

const reports = codes.map(readerReport);
const runLine = (re: RegExp) => log.find((l) => re.test(l))?.trim() ?? "";
const totalCost = reports.reduce((n, r) => n + r.row.cost, 0);
const maxStage = Math.max(1, ...allStageSeconds);

const page = `<title>Atomik Run Report</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Newsreader:opsz,wght@6..72,500;6..72,650&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap">
<style>
/* Layout: a production desk sheet — run summary, a tab per reader, each reader read top to bottom: figures, time and cost, steps, sources. */
:root {
  --bg: #f6f5f1; --surface: #ffffff; --fg: #1d1c19; --muted: #6c675d; --line: #dedad0;
  --accent: #8c2f18; --accent-soft: #f3e4dd; --x: #2c4a6b; --x-soft: #e3eaf2; --ok: #2e6b3f; --warn: #9a5b00;
  --display: "Newsreader", Georgia, serif; --body: "IBM Plex Sans", system-ui, sans-serif; --mono: "IBM Plex Mono", ui-monospace, monospace;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {
  --bg: #161513; --surface: #1f1e1b; --fg: #ece9e2; --muted: #a39e93; --line: #34322d;
  --accent: #e0805f; --accent-soft: #3a241c; --x: #8fb2d8; --x-soft: #1e2a37; --ok: #7cc48f; --warn: #e2a64b; color-scheme: dark } }
:root[data-theme="dark"] {
  --bg: #161513; --surface: #1f1e1b; --fg: #ece9e2; --muted: #a39e93; --line: #34322d;
  --accent: #e0805f; --accent-soft: #3a241c; --x: #8fb2d8; --x-soft: #1e2a37; --ok: #7cc48f; --warn: #e2a64b; color-scheme: dark }
* { box-sizing: border-box; }
body { background: var(--bg); color: var(--fg); font: 15px/1.5 var(--body); }
.wrap { max-width: 1120px; margin: 0 auto; padding-inline: 20px; padding-block: 28px 64px; display: grid; gap: 22px; }
h1, h2 { font-family: var(--display); font-weight: 650; letter-spacing: -0.01em; text-wrap: balance; margin: 0; }
h1 { font-size: clamp(28px, 4vw, 40px); line-height: 1.1; }
h2 { font-size: 28px; }
h3 { font: 600 12px/1.2 var(--body); letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); margin: 0 0 12px; }
p { margin: 0; }
a { color: var(--accent); text-underline-offset: 2px; }
a:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.muted { color: var(--muted); } .small { font-size: 13px; }
.num { font-family: var(--mono); font-variant-numeric: tabular-nums; }
.kicker { font: 600 12px/1 var(--body); letter-spacing: 0.1em; text-transform: uppercase; color: var(--accent); }
.lede { max-width: 70ch; color: var(--muted); }
.scroll { overflow-x: auto; }
table.data { width: 100%; border-collapse: collapse; font-size: 13.5px; }
table.data th { text-align: left; font: 600 11.5px/1.3 var(--body); letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted); padding: 8px 10px; border-bottom: 1px solid var(--line); white-space: nowrap; }
table.data td { padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
table.data .num, table.data th.num { text-align: right; }
.summary tbody tr { cursor: pointer; } .summary tbody tr:hover td { background: var(--accent-soft); }
.tabs { display: flex; flex-wrap: wrap; gap: 8px; border-bottom: 1px solid var(--line); padding-bottom: 10px; }
.tab { font: 500 14px/1 var(--body); padding: 9px 14px; border-radius: 999px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); cursor: pointer; }
.tab[aria-selected="true"] { background: var(--fg); color: var(--bg); border-color: var(--fg); }
.reader { display: grid; gap: 18px; }
.reader-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 12px; }
.reader-head > div { min-width: 0; display: grid; gap: 4px; }
.state { font: 600 12px/1 var(--body); letter-spacing: 0.06em; text-transform: uppercase; padding: 7px 10px; border-radius: 4px; }
.state.ok { color: var(--ok); background: color-mix(in srgb, var(--ok) 14%, transparent); }
.state.warn { color: var(--warn); background: color-mix(in srgb, var(--warn) 14%, transparent); }
.figures { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 1px; background: var(--line); border: 1px solid var(--line); border-radius: 6px; overflow: hidden; margin: 0; }
.figures > div { background: var(--surface); padding: 12px 14px; display: grid; gap: 4px; }
.figures dt { font-size: 12px; color: var(--muted); }
.figures dd { margin: 0; font-size: 19px; white-space: nowrap; }
.cols { display: grid; gap: 18px; } /* time, then cost: the cost table needs the full width */
.cols > * { min-width: 0; }
.panel { background: var(--surface); border: 1px solid var(--line); border-radius: 6px; padding: 16px 18px; min-width: 0; display: grid; gap: 10px; align-content: start; }
.bars { display: grid; gap: 7px; }
.bar-row { display: grid; grid-template-columns: minmax(110px, 9.5em) 1fr 4.5em; align-items: center; gap: 10px; font-size: 13px; }
.bar-label { color: var(--muted); }
.bar-track { height: 10px; background: var(--bg); border-radius: 2px; overflow: hidden; }
.bar { display: block; height: 100%; background: var(--accent); border-radius: 2px; }
.bar-val { text-align: right; }
.steps { list-style: none; margin: 0; padding: 0; counter-reset: step; display: grid; }
.step { counter-increment: step; display: grid; grid-template-columns: 2.2em 1fr; column-gap: 8px; padding: 10px 0; border-top: 1px solid var(--line); }
.step:first-child { border-top: 0; }
.step::before { content: counter(step); font: 500 13px/1.6 var(--mono); color: var(--accent); grid-row: span 2; }
.step-head { display: flex; justify-content: space-between; gap: 12px; }
.step-title { font-weight: 600; }
.step-time { color: var(--muted); font-size: 13px; }
.step-body { font-size: 14px; min-width: 0; overflow-wrap: anywhere; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-block: 6px; }
.chip { font-size: 12.5px; padding: 3px 8px; border-radius: 4px; background: var(--accent-soft); }
.chip-x { background: var(--x-soft); color: var(--x); }
.chip b { font-weight: 500; margin-left: 4px; }
details { font-size: 13.5px; }
summary { cursor: pointer; color: var(--accent); margin-top: 6px; }
ul.mini { margin: 6px 0 0; padding-left: 18px; display: grid; gap: 4px; }
code { font: 12px var(--mono); background: var(--bg); padding: 1px 4px; border-radius: 3px; }
.units td:first-child { width: 46%; } .units td:nth-child(2) { width: 32%; }
.units .page-row th { background: var(--bg); color: var(--fg); font: 600 13px/1.3 var(--display); letter-spacing: 0; text-transform: none; padding-top: 14px; }
.where { font-size: 11.5px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
.unit-head { font-weight: 500; }
.pic { font-size: 12.5px; }
pre.log { font: 12px/1.5 var(--mono); background: var(--bg); padding: 12px; border-radius: 4px; overflow-x: auto; max-height: 420px; white-space: pre; }
@media (prefers-reduced-motion: no-preference) { .bar { transition: width 400ms ease-out; } }
</style>
<div class="wrap">
  <header style="display:grid;gap:8px">
    <span class="kicker">Atomik News · run report</span>
    <h1>${esc(reports.map((r) => r.name).join(", "))}</h1>
    <p class="lede">Edition ${esc(date)} · ${reports.length} reader(s) built ${esc(runLine(/^Readers built/).replace(/^Readers built /, "")) || "together"} · ${esc(runLine(/^Run: /).replace(/^Run: /, ""))} · Claude ${money(totalCost)} in all. Every figure below comes from the files this run saved.</p>
  </header>
  <div class="panel"><h3>Readers</h3><div class="scroll"><table class="data summary"><thead><tr><th>Reader</th><th>Status</th><th class="num">Time</th><th class="num">Claude</th><th class="num">X (max)</th><th class="num">Pictures / page</th><th class="num">Stories</th><th class="num">Sources</th><th class="num">Checks</th></tr></thead><tbody>
    ${reports.map((r) => `<tr data-go="${r.code}"><td><b>${esc(r.name)}</b> <span class="muted">${esc(r.code)}${r.handle ? ` · @${esc(r.handle)}` : ""}</span></td><td>${esc(r.row.status)}</td><td class="num">${secs(r.row.seconds)}</td><td class="num">${money(r.row.cost)}</td><td class="num">${esc(r.row.xCost ?? "—")}</td><td class="num">${esc(r.row.pictures)}</td><td class="num">${r.row.stories}</td><td class="num">${r.row.sources}</td><td class="num">${esc(r.row.checks)}</td></tr>`).join("")}
  </tbody></table></div>
  ${runLine(/^Average per reader by stage/) ? `<p class="small muted">${esc(runLine(/^Average per reader by stage/))}<br>${esc(runLine(/^At this pace/))}</p>` : ""}</div>
  <nav class="tabs" role="tablist">${reports.map((r, i) => `<button class="tab" role="tab" id="tab-${r.code}" aria-selected="${i === 0}" data-go="${r.code}">${esc(r.name)}</button>`).join("")}</nav>
  ${reports.map((r, i) => r.html.replace('<section class="reader"', `<section class="reader"${i === 0 ? "" : " hidden"}`)).join("\n")}
</div>
<script>
const MAX = ${maxStage};
document.querySelectorAll(".bar").forEach((b) => { b.style.width = Math.max(1, (Number(b.dataset.s) / MAX) * 100) + "%"; });
function show(code) {
  document.querySelectorAll(".reader").forEach((s) => { s.hidden = s.dataset.reader !== code; });
  document.querySelectorAll(".tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.go === code)));
  try { localStorage.setItem("atomik-report-tab", code); } catch {}
}
document.querySelectorAll("[data-go]").forEach((el) => el.addEventListener("click", () => { show(el.dataset.go); document.querySelector(".tabs").scrollIntoView({ block: "start", behavior: "smooth" }); }));
const fromHash = location.hash.slice(1);
let saved = null; try { saved = localStorage.getItem("atomik-report-tab"); } catch {}
const first = [fromHash, saved].find((c) => c && document.getElementById(c));
if (first) show(first);
</script>
`;
const outPath = values.out ?? path.join(OUT_DIR, `${date}-run-report.html`);
await writeFile(outPath, page, "utf-8");
console.log(`report: ${path.relative(process.cwd(), outPath)} — ${reports.length} reader(s)`);
