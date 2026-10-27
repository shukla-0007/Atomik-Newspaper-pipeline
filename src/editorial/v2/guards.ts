import type { SourceItem } from "../../types/index.js";
import type { Draft, DraftBrief, DraftQuote, DraftStory } from "./write.js";
import { EditorialStageError, hasUnprintableScript, isVerbatim, sentences, textForModel, TITLE_ONLY_WORDS, unsupportedFigures, wordCount } from "./shared.js";
import type { ApiCallUsage } from "../../lib/usage.js";
import { itemStories, printedStory, storyMatcher, type PrintedStory } from "../../lib/weekRank.js";

// Deterministic checks on the written draft — the "nothing invented" rules
// that code can enforce exactly, before (and again after) the AI fact-check:
//   - every item cites real source ids; one each (the deep dive 1-6; the front
//     lead 1-4 about the same story, and those items are used nowhere else)
//   - pages stay true to their label: page 2 cites only X posts (or only web
//     on a thin-X night), page 3 only web articles
//   - a source is used once across the paper (stats, quotes, the short
//     version and the fun fact excepted); an item on the VC wire is never also a
//     story or brief (a lead keeps it and the wire line goes); when two slots cite the same source the
//     BIGGER slot keeps it (leads > stories > one-line briefs), so a front-page
//     one-liner never empties an inside page (first paid run, 2026-09-26)
//   - one story, once: a piece telling a story a bigger slot already tells
//     (from another outlet or account) is dropped — the bigger slot keeps it,
//     in the same order as a shared source (lib/weekRank.ts: storyMatcher,
//     which compares the story ids decided before writing, lib/stories.ts,
//     then shared words; twenty-fifth paid run). Pull quotes are exempt.
//   - the deep dive owns its items and their stories, right after the front
//     lead (2026-10-26, Status item 68: it used to be exempt, and R000's and
//     R100's papers printed page leads and cards retelling it). A page lead
//     retelling it is replaced by the page's first story; any other piece is dropped.
//   - the deep dive doesn't re-tell the front lead: it may not cite the front
//     lead's items, and an item of the front lead's story from another outlet is
//     taken out of it (a deep dive that's only that is dropped, for refill)
//   - a brief's bold run-in that only repeats the site/account name is removed,
//     and a brief that only says where the item was posted is dropped
//   - an item that's only a title (bare HN/YouTube link) can't be a story
//   - a sentence naming an outlet or X account from a DIFFERENT item than the
//     ones cited ("Separately, the BBC reports…" in a Verge story) is removed,
//     unless the cited source itself names it (third paid run, 2026-09-26)
//   - leads are capped at the source's length + 15 words (a short source
//     can't be padded to the lead's target from elsewhere)
//   - a sentence quoting text the feed cut off mid-word ("…reco…") is removed
//   - every figure printed appears in the cited source; a prose sentence with
//     an unsupported figure is removed, a list item with one is dropped
//   - a story is never much longer than its source (sentences trimmed from the end)
//   - quotes are exact substrings of the author's own words, and never a
//     pull quote with profanity (user decision, 2026-09-28)
//   - the fun fact isn't taken from an item already printed as a story or in
//     the deep dive (the ninth paid run printed one fact three times)
//   - nothing in a script the bundled fonts can't print
// Only REMOVALS, at whole-sentence or whole-item level — never a rewrite.
// Leads that don't survive make the stage fail, so the pipeline falls back —
// except in `lenient` mode (the first pass), which instead reports them in
// `missing` so refill.ts can write replacements; the strict pass afterwards
// enforces them.

// Strong profanity, which a pull quote never prints (mild words like "damn" are fine).
// The front lead may bring together up to 4 items reporting the same story —
// the night's top story usually arrives as several short summaries from
// different outlets (user decision, 2026-09-29, after the fourteenth paid run
// printed a 40-word lead and the same story ~7 times elsewhere). Those items
// then appear nowhere else.
const FRONT_LEAD = { lead: true, multi: true, max: 4, exclusive: true } as const;

// Words that only say where an item was posted, not what it's about.
const PLACEMENT_WORDS = new Set(["on", "the", "a", "an", "to", "via", "at", "in", "of", "from", "shared", "posted", "submitted", "trending", "spotted", "featured", "link", "front", "page", "hacker", "news", "hn", "reddit", "x", "twitter", "lobsters", "today", "now"]);

export const PROFANITY = /\b(?:(?:mother)?fuck\w*|(?:bull)?shit\w*|shite|cunt\w*|asshole\w*|bitch\w*|bastard\w*|dickhead\w*|piss(?:ed|ing)?)\b/i;

export interface GuardAction {
  path: string;
  action: "dropped" | "trimmed" | "sentence-removed" | "run-in-removed";
  reason: string;
  detail?: string;
}

type Page = "front" | "page2" | "page3" | "page4";
/** Slots the lenient pass may leave for refill.ts instead of failing. */
export type RequiredSlot = "front.lead" | "page2.lead" | "page3.lead" | "page4.deepDive";

/** A brief's bold run-in that its text already starts with ("Apple" before "Apple teased…"). */
export function runInRepeatsText(lead: string, text: string): boolean {
  const l = lead.trim().toLowerCase();
  const t = text.trim().toLowerCase();
  return l.length > 0 && t.startsWith(l) && !/^[\p{L}\p{N}]/u.test(t.slice(l.length));
}

// "cafecapital", "@cafecapital", "Hacker News", "Show HN": names of where the
// item came from, not what it's about — the source line already says that.
function runInIsSourceName(lead: string, item: SourceItem): boolean {
  const k = (x: string | undefined) => (x ?? "").toLowerCase().replace(/^@/, "").replace(/[^a-z0-9]/g, "");
  const l = k(lead);
  if (!l) return false;
  return l === k(item.publication) || l === k(item.author) || /^(show|ask|tell|launch)hn$/.test(l);
}

export function applyGuards(
  draft: Draft,
  byId: Map<string, SourceItem>,
  opts: { xPage: boolean; lenient?: boolean; pool?: SourceItem[] }, // pool: the week's items, for which words are common (default: byId's)
  usage: ApiCallUsage[]
): { draft: Draft; actions: GuardAction[]; missing: RequiredSlot[] } {
  const d: Draft = structuredClone(draft);
  const actions: GuardAction[] = [];
  const missing: RequiredSlot[] = [];
  // While probing (deciding which slot keeps a shared source), nothing is logged.
  let probing = false;
  // Returns true, so `return !log(...)` reads as "log it, and reject".
  const log = (path: string, action: GuardAction["action"], reason: string, detail?: string): true => {
    if (!probing) actions.push({ path, action, reason, detail });
    return true;
  };

  const pageAllows = (page: Page, item: SourceItem) => {
    if (page === "page2") return opts.xPage ? item.source === "x" : item.source !== "x";
    if (page === "page3") return item.source !== "x";
    return true;
  };
  // Figures are checked against what the source SAYS (title + text) — not the
  // header line the model also sees, whose date ("2026-09-25") would otherwise
  // make an invented "25%" look supported. (Found by the guards test.)
  // (Capped as the models see it — a fact past the cap can't have come from the source.)
  const said = (item: SourceItem) => `${item.title ?? ""}\n${textForModel(item)}`;
  const sourceText = (ids: string[]) => ids.map((id) => said(byId.get(id)!)).join("\n");
  // Outlets and X accounts in tonight's pool, with short forms ("BBC" for
  // "BBC World News", "Verge" for "The Verge"), for spotting a sentence that
  // reports another item's news.
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mentions = (text: string, name: string) => new RegExp(`${name.startsWith("@") ? "" : "\\b"}${esc(name)}\\b`, "i").test(text);
  const poolNames = [
    ...new Set(
      [...byId.values()].flatMap((it) => {
        if (it.source === "x") return it.author?.startsWith("@") ? [it.author] : [];
        const pub = it.publication?.trim();
        if (!pub || pub === "X") return [];
        const bare = pub.replace(/^the\s+/i, "");
        const first = bare.split(/\s+/)[0];
        return [pub, bare, ...(/^[A-Z]{2,}$/.test(first) ? [first] : [])];
      })
    ),
  ].filter((n) => n.replace(/^@/, "").length >= 3);
  const ownText = (ids: string[]) => ids.map((id) => { const it = byId.get(id)!; return `${said(it)} ${it.publication ?? ""} ${it.author ?? ""}`; }).join("\n");
  const foreignSource = (text: string, ids: string[]) => {
    const own = ownText(ids);
    return poolNames.find((n) => mentions(text, n) && !mentions(own, n));
  };
  // A feed summary cut off mid-word ("…from the copied reco…"): quoting its tail prints a broken word.
  const quotesCutOff = (sentence: string, ids: string[]) => {
    const tails = ids
      .map((id) => byId.get(id)!.text.trimEnd())
      .filter((t) => /(…|\.\.\.)$/.test(t))
      .map((t) => t.replace(/(…|\.\.\.)$/, "").split(/\s+/).pop()!.toLowerCase());
    return tails.length > 0 && [...sentence.matchAll(/([\p{L}\p{N}'’-]+)(…|\.\.\.)/gu)].some((m) => tails.includes(m[1].toLowerCase()));
  };

  // The VC wire first: an item on it is never also a story or brief — the
  // wire already covers that round (eleventh paid run: all seven wire
  // companies were repeated as stories or briefs). A lead keeps its item and
  // the wire line goes instead.
  const leadIds = new Set([d.front.lead, d.page2.lead, d.page3.lead].flatMap((st) => st?.sourceIds ?? []));
  d.front.wire = d.front.wire.filter((w, i) => {
    const item = byId.get(w.sourceId);
    const path = `front.wire[${i}]`;
    if (!item) return !log(path, "dropped", "unknown source id", w.company);
    const bad = unsupportedFigures(`${w.company} ${w.amount} ${w.meta} ${w.note}`, said(item));
    if (bad.length) return !log(path, "dropped", `figure(s) not in the source: ${bad.join(", ")}`, w.company);
    if (hasUnprintableScript(`${w.company} ${w.meta} ${w.note}`)) return !log(path, "dropped", "script the fonts can't print", w.company);
    if (leadIds.has(w.sourceId)) return !log(path, "dropped", "its item is a lead story, which already covers it", w.company);
    return true;
  });
  const onWire = new Set(d.front.wire.map((w) => w.sourceId));
  const ON_WIRE = "its item is on the VC wire, which already covers it";

  // A brief that only says where the item was posted ("On the Hacker News
  // front page.") tells the reader nothing (eleventh paid run).
  const saysOnlyWhere = (text: string, item: SourceItem) => {
    const own = new Set(`${item.publication ?? ""} ${item.author ?? ""}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
    const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    return words.filter((w) => !PLACEMENT_WORDS.has(w) && !own.has(w)).length < 2;
  };

  // Filled below, once cleanStory/cleanBrief exist: source id -> the slot that keeps it.
  const owner = new Map<string, string>();
  const reuse = (id: string, path: string) => {
    if (probing) return undefined;
    const o = owner.get(id);
    return o && o !== path ? `source already used in ${o}` : undefined;
  };
  // Filled with the owners: the stories told so far, and each slot that only tells one again.
  const sameStoryAs = storyMatcher(opts.pool ?? [...byId.values()]);
  const told: { path: string; story: PrintedStory }[] = [];
  const retold = new Map<string, string>();
  const tellsAgain = (path: string, printed: string, ids: string[]): boolean => {
    const story = printedStory(printed, ids.map((id) => byId.get(id)));
    for (const t of told) {
      const shared = sameStoryAs(t.story, story);
      if (shared) {
        retold.set(path, `tells the same story as ${t.path} (${shared.join(", ")})`);
        return true;
      }
    }
    told.push({ path, story });
    return false;
  };

  // Returns the cleaned story, or undefined if it can't be printed.
  // multi: several sources (the deep dive, 1-6; the front lead, 1-4 — `max`).
  // exclusive: a multi-source piece whose items can't appear anywhere else (the
  // front lead); the deep dive's aren't — it may re-use items printed elsewhere.
  const cleanStory = (s: DraftStory | undefined, path: string, page: Page, opt: { multi?: boolean; max?: number; exclusive?: boolean; exclude?: string[]; lead?: boolean } = {}): DraftStory | undefined => {
    if (!s) return undefined;
    let ids = [...new Set((s.sourceIds ?? []).filter((id) => byId.has(id)))];
    const [min, max] = opt.multi ? [1, opt.max ?? 6] : [1, 1];
    if (ids.length < min || ids.length > max) return void log(path, "dropped", `needs ${min === max ? "exactly 1" : `${min}-${max}`} valid source(s), has ${ids.length}`, s.headline);
    if (ids.some((id) => !pageAllows(page, byId.get(id)!))) return void log(path, "dropped", `cites a source that doesn't belong on ${page}`, s.headline);
    // A bare title (Hacker News / YouTube links carry no text) is a one-liner, not a story.
    // (The deep dive too: on the fourth paid run it was built from six bare YouTube titles and padded from upload dates.)
    // A deep dive that also cites one keeps its other sources — the bare title is
    // taken out of it, and the figure guard and fact-check remove what relied on
    // it (seventh paid run: one bare Hacker News title sank two otherwise-good
    // deep dives). A story, or a deep dive with nothing else, is dropped.
    const bare = ids.filter((id) => wordCount(byId.get(id)!.text) < TITLE_ONLY_WORDS);
    if (bare.length && (!opt.multi || bare.length === ids.length)) return void log(path, "dropped", `cites ${bare[0]}, which is only a title — brief material, not a story`, s.headline);
    if (bare.length) {
      log(path, "trimmed", `title-only source(s) ${bare.join(", ")} taken out; what relied on them is removed by the figure guard and fact-check`, s.headline);
      ids = ids.filter((id) => !bare.includes(id));
    }
    const reused = !opt.multi ? reuse(ids[0], path) : opt.exclusive ? ids.map((id) => reuse(id, path)).find(Boolean) : undefined;
    if (reused) return void log(path, "dropped", reused, s.headline);
    if (!probing && retold.has(path)) return void log(path, "dropped", retold.get(path)!, s.headline);
    if (!opt.multi && !opt.lead && onWire.has(ids[0])) return void log(path, "dropped", ON_WIRE, s.headline);
    if (opt.exclude && ids.some((id) => opt.exclude!.includes(id))) return void log(path, "dropped", "cites the front lead's source (would re-tell the front page)", s.headline);
    const src = sourceText(ids);
    if (hasUnprintableScript(s.headline)) return void log(path, "dropped", "headline in a script the fonts can't print", s.headline);
    const badHeadlineFigures = unsupportedFigures(s.headline, src);
    if (badHeadlineFigures.length) return void log(path, "dropped", `headline figure(s) not in the source: ${badHeadlineFigures.join(", ")}`, s.headline);

    let dek = s.dek;
    if (dek && (hasUnprintableScript(dek) || unsupportedFigures(dek, src).length || foreignSource(dek, ids))) {
      log(path, "sentence-removed", "dek had an unsupported figure, another item's source, or unprintable script", dek);
      dek = undefined;
    }
    const paragraphs = s.paragraphs
      .map((p) => {
        // Once a paragraph turns to another outlet's reporting, the sentences
        // after it carry that report on without naming it — cut them too.
        let turned: string | undefined;
        return sentences(p)
          .filter((sent) => {
            if (turned) return !log(path, "sentence-removed", `continues ${turned}'s report (not a cited source)`, sent);
            const bad = unsupportedFigures(sent, src);
            const foreign = foreignSource(sent, ids);
            if (foreign) turned = foreign;
            const cutOff = quotesCutOff(sent, ids);
            if (bad.length) log(path, "sentence-removed", `figure(s) not in the source: ${bad.join(", ")}`, sent);
            else if (foreign) log(path, "sentence-removed", `names ${foreign}, which isn't a cited source`, sent);
            else if (cutOff) log(path, "sentence-removed", "quotes text the feed cut off mid-word", sent);
            else if (hasUnprintableScript(sent)) log(path, "sentence-removed", "script the fonts can't print", sent);
            return !bad.length && !foreign && !cutOff && !hasUnprintableScript(sent);
          })
          .join(" ");
      })
      .filter(Boolean);

    // Never much longer than what the source says (a short post makes a short item).
    const srcWords = ids.reduce((n, id) => n + wordCount(said(byId.get(id)!)), 0);
    // Leads: the source's length + a sentence — the lead's word target must never be met from elsewhere.
    const cap = opt.lead ? Math.max(40, srcWords + 15) : Math.max(40, Math.round(srcWords * 1.3) + 15);
    while (paragraphs.length && wordCount(paragraphs.join(" ")) > cap) {
      const last = sentences(paragraphs[paragraphs.length - 1]);
      const cut = last.pop()!;
      if (last.length) paragraphs[paragraphs.length - 1] = last.join(" ");
      else paragraphs.pop();
      log(path, "trimmed", `longer than its source supports (cap ${cap} words for a ${srcWords}-word source)`, cut);
    }
    if (!paragraphs.length) return void log(path, "dropped", "nothing left after removing unsupported sentences", s.headline);
    return { ...s, dek, paragraphs, sourceIds: ids };
  };

  const cleanBrief = (b: DraftBrief, path: string, page: Page): boolean => {
    const item = byId.get(b.sourceId);
    if (!item) return !log(path, "dropped", "unknown source id", b.text);
    if (!pageAllows(page, item)) return !log(path, "dropped", `source doesn't belong on ${page}`, b.text);
    const reused = reuse(b.sourceId, path);
    if (reused) return !log(path, "dropped", reused, b.text);
    if (!probing && retold.has(path)) return !log(path, "dropped", retold.get(path)!, b.text);
    if (onWire.has(b.sourceId)) return !log(path, "dropped", ON_WIRE, b.text);
    if (saysOnlyWhere(b.text, item)) return !log(path, "dropped", "says only where the item was posted, not what it's about", b.text);
    if (!probing && runInIsSourceName(b.lead, item)) {
      log(path, "run-in-removed", "run-in only repeats the source's name", b.lead);
      b.lead = "";
    }
    // "Apple Apple teased an October 28th event" (R000, 2026-10-26): the line already starts with it.
    if (!probing && b.lead && runInRepeatsText(b.lead, b.text)) {
      log(path, "run-in-removed", "run-in repeats the line's first words", b.lead);
      b.lead = "";
    }
    const text = `${b.lead} ${b.text}`;
    const foreign = foreignSource(text, [b.sourceId]);
    if (foreign) return !log(path, "dropped", `names ${foreign}, which isn't the cited source`, b.text);
    const bad = unsupportedFigures(text, said(item));
    if (bad.length) return !log(path, "dropped", `figure(s) not in the source: ${bad.join(", ")}`, b.text);
    if (hasUnprintableScript(text)) return !log(path, "dropped", "script the fonts can't print", b.text);
    return true;
  };

  const cleanQuote = (q: DraftQuote | undefined, path: string, page: Page): DraftQuote | undefined => {
    if (!q) return undefined;
    const item = byId.get(q.sourceId);
    // The author's own words only — not the linked-page metadata lines.
    const own = item?.text.split("\n").filter((l) => !l.startsWith("[Linked page:")).join("\n") ?? "";
    if (!item) return void log(path, "dropped", "unknown source id", q.quote);
    if (!pageAllows(page, item)) return void log(path, "dropped", `source doesn't belong on ${page}`, q.quote);
    if (wordCount(q.quote) > 30) return void log(path, "dropped", "longer than 30 words", q.quote);
    if (/(…|\.\.\.)\s*["”’']?\s*$/.test(q.quote)) return void log(path, "dropped", "ends in an ellipsis (cut-off text)", q.quote);
    if (hasUnprintableScript(q.quote)) return void log(path, "dropped", "script the fonts can't print", q.quote);
    if (PROFANITY.test(q.quote)) return void log(path, "dropped", "contains profanity", q.quote);
    if (!isVerbatim(q.quote, own)) return void log(path, "dropped", "not word for word in the source", q.quote);
    return q;
  };

  const required = (s: DraftStory | undefined, path: string, raw?: DraftStory): DraftStory => {
    if (s) return s;
    if (opts.lenient && raw) {
      // Left as drafted, for refill.ts to replace; the strict pass enforces it.
      missing.push(path as RequiredSlot);
      return raw;
    }
    throw new EditorialStageError(`guards: ${path} could not be printed (see guard log)`, usage);
  };

  // A source cited by several slots stays with the biggest one that can
  // actually print (so a slot dropped for, say, an invented figure doesn't
  // take the source down with it): leads, then stories (front first, as the
  // reader meets them), then one-line briefs. A story is kept the same way:
  // by the first of these slots to tell it; a slot that tells it again claims nothing.
  // The deep dive never retells the front lead's story: an item of that story
  // from another outlet is taken out of it (the outlet-name and figure guards
  // and the fact-check then remove what relied on it); a deep dive that's only
  // that story is dropped, for refill.
  if (d.page4.deepDive?.sourceIds?.length && d.front.lead?.sourceIds?.length) {
    const frontIds = new Set(d.front.lead.sourceIds);
    const frontStory = printedStory(d.front.lead.headline, d.front.lead.sourceIds.map((id) => byId.get(id)));
    const deepIds = d.page4.deepDive.sourceIds.filter((id) => byId.has(id));
    const out = deepIds.filter((id) => !frontIds.has(id) && sameStoryAs(frontStory, itemStories([byId.get(id)])[0]));
    if (out.length && out.length < deepIds.length) {
      d.page4.deepDive.sourceIds = d.page4.deepDive.sourceIds.filter((id) => !out.includes(id));
      log("page4.deepDive", "trimmed", `item(s) ${out.join(", ")} tell the front lead's story — taken out; what relied on them is removed by the outlet and figure guards and the fact-check`, d.page4.deepDive.headline);
    } else if (out.length) {
      retold.set("page4.deepDive", "tells the front lead's story");
    }
  }

  probing = true;
  const claimStory = (path: string, page: Page, st: DraftStory | undefined, opt: Parameters<typeof cleanStory>[3] = {}) => {
    const ok = cleanStory(st, path, page, opt);
    // A source a bigger slot owns: this slot is dropped anyway, and its story is that slot's.
    if (!ok || owner.has(ok.sourceIds[0]) || tellsAgain(path, ok.headline, ok.sourceIds)) return;
    for (const id of opt.exclusive ? ok.sourceIds : [ok.sourceIds[0]]) if (!owner.has(id)) owner.set(id, path);
  };
  const claimBrief = (path: string, page: Page, b: DraftBrief) => {
    if (!cleanBrief({ ...b }, path, page) || owner.has(b.sourceId) || tellsAgain(path, `${b.lead} ${b.text}`, [b.sourceId])) return;
    owner.set(b.sourceId, path);
  };
  // The deep dive claims second: all of its items, and each of their stories.
  const claimDeepDive = () => {
    if (retold.has("page4.deepDive")) return;
    const ok = cleanStory(d.page4.deepDive, "page4.deepDive", "page4", { multi: true, exclude: d.front.lead?.sourceIds ?? [] });
    if (!ok) return;
    for (const id of ok.sourceIds) if (!owner.has(id)) owner.set(id, "page4.deepDive");
    for (const story of itemStories(ok.sourceIds.map((id) => byId.get(id)))) told.push({ path: "page4.deepDive", story });
  };
  claimStory("front.lead", "front", d.front.lead, FRONT_LEAD);
  claimDeepDive();
  claimStory("page2.lead", "page2", d.page2.lead);
  claimStory("page3.lead", "page3", d.page3.lead);
  // On an X night page 2's stories claim their X posts before page 1's feed
  // does: page 1 can refill from web articles, page 2 can't (sixteenth paid
  // run: X posts used on page 1 left page 2 with 4 stories and 1 quick hit).
  // The front lead still claims first.
  const claimPageStories = (k: "page2" | "page3" | "page4") => d[k].stories.forEach((st, i) => claimStory(`${k}.stories[${i}]`, k, st));
  if (opts.xPage) claimPageStories("page2");
  d.front.feed.forEach((st, i) => claimStory(`front.feed[${i}]`, "front", st));
  claimStory("front.anchor", "front", d.front.anchor);
  for (const k of opts.xPage ? (["page3", "page4"] as const) : (["page2", "page3", "page4"] as const)) claimPageStories(k);
  d.front.inBrief.forEach((b, i) => claimBrief(`front.inBrief[${i}]`, "front", b));
  for (const k of ["page2", "page3"] as const) d[k].quickHits.forEach((b, i) => claimBrief(`${k}.quickHits[${i}]`, k, b));
  d.page4.moreThisWeek.forEach((b, i) => claimBrief(`page4.moreThisWeek[${i}]`, "page4", b));
  probing = false;

  const f = d.front;
  f.lead = required(cleanStory(f.lead, "front.lead", "front", FRONT_LEAD), "front.lead", f.lead);
  f.feed = f.feed.map((s, i) => cleanStory(s, `front.feed[${i}]`, "front")).filter((s): s is DraftStory => Boolean(s));
  f.anchor = cleanStory(f.anchor, "front.anchor", "front");
  f.stats = f.stats.filter((st, i) => {
    const item = byId.get(st.sourceId);
    const path = `front.stats[${i}]`;
    if (!item) return !log(path, "dropped", "unknown source id", st.value);
    const bad = unsupportedFigures(`${st.label} ${st.value} ${st.note}`, said(item));
    if (bad.length) return !log(path, "dropped", `figure(s) not in the source: ${bad.join(", ")}`, `${st.label}: ${st.value}`);
    return true;
  });
  f.inBrief = f.inBrief.filter((b, i) => cleanBrief(b, `front.inBrief[${i}]`, "front"));
  const leadSrc = sourceText(f.lead.sourceIds);
  f.shortVersion.items = f.shortVersion.items.filter((it, i) => {
    const bad = unsupportedFigures(it, leadSrc);
    if (bad.length || hasUnprintableScript(it)) return !log(`front.shortVersion[${i}]`, "dropped", bad.length ? `figure(s) not in the lead's source: ${bad.join(", ")}` : "script the fonts can't print", it);
    return true;
  });
  f.adQuote = cleanQuote(f.adQuote, "front.adQuote", "front");

  // Page leads the deep dive kept from printing, but that nothing can replace
  // (the strict pass): the lead keeps its story, and the deep dive gives up the
  // items telling it — a repeat is never worth losing the paper to the fallback.
  const yielded: { path: string; story: PrintedStory; ids: string[] }[] = [];
  const blockedByDeepDive = (path: string, st: DraftStory) =>
    st.sourceIds.some((id) => owner.get(id) === "page4.deepDive") || /\bpage4\.deepDive\b/.test(retold.get(path) ?? "");
  for (const key of ["page2", "page3"] as const) {
    const p = d[key];
    const raw = p.lead;
    const rawStories = p.stories;
    const path = `${key}.lead`;
    const lead = cleanStory(p.lead, path, key, { lead: true });
    p.stories = p.stories.map((s, i) => cleanStory(s, `${key}.stories[${i}]`, key)).filter((s): s is DraftStory => Boolean(s));
    if (lead) p.lead = lead;
    else {
      // A lead that can't be printed (e.g. its source was already used) is
      // replaced by the page's top surviving story, rather than failing the paper.
      let promoted = p.stories.shift();
      if (promoted) log(path, "dropped", "replaced by the page's first story", promoted.headline);
      else if (!opts.lenient) {
        // Last resort (strict pass, after refill): the drafted lead, or else a
        // drafted story, that only the deep dive kept from printing.
        const candidates = [{ st: raw, at: path, asLead: true }, ...rawStories.map((st, i) => ({ st, at: `${key}.stories[${i}]`, asLead: false }))];
        for (const c of candidates) {
          if (!c.st || !blockedByDeepDive(c.at, c.st)) continue;
          for (const id of c.st.sourceIds) if (owner.get(id) === "page4.deepDive") owner.set(id, c.at);
          retold.delete(c.at);
          const kept = cleanStory(c.st, c.at, key, c.asLead ? { lead: true } : {});
          if (!kept) continue;
          log(path, c.asLead ? "trimmed" : "dropped", `${c.asLead ? "kept" : `replaced by ${c.at}`}: nothing else can fill it, so the deep dive gives up the items telling its story`, kept.headline);
          yielded.push({ path, story: printedStory(kept.headline, kept.sourceIds.map((id) => byId.get(id))), ids: kept.sourceIds });
          promoted = kept;
          break;
        }
      }
      p.lead = required(promoted, path, raw);
    }
    p.quote = cleanQuote(p.quote, `${key}.quote`, key);
    p.quickHits = p.quickHits.filter((b, i) => cleanBrief(b, `${key}.quickHits[${i}]`, key));
  }

  const b = d.page4;
  if (yielded.length && b.deepDive) {
    const give = b.deepDive.sourceIds.filter((id) => yielded.some((y) => y.ids.includes(id) || sameStoryAs(y.story, itemStories([byId.get(id)])[0])));
    if (give.length && give.length < b.deepDive.sourceIds.length) {
      b.deepDive = { ...b.deepDive, sourceIds: b.deepDive.sourceIds.filter((id) => !give.includes(id)) };
      log("page4.deepDive", "trimmed", `item(s) ${give.join(", ")} taken out: ${yielded.map((y) => y.path).join(", ")} tells their story`, b.deepDive.headline);
    }
  }
  b.deepDive = required(cleanStory(b.deepDive, "page4.deepDive", "page4", { multi: true, exclude: f.lead.sourceIds }), "page4.deepDive", b.deepDive);
  b.stories = b.stories.map((s, i) => cleanStory(s, `page4.stories[${i}]`, "page4")).filter((s): s is DraftStory => Boolean(s));
  b.moreThisWeek = b.moreThisWeek.filter((x, i) => cleanBrief(x, `page4.moreThisWeek[${i}]`, "page4"));
  if (b.funFact) {
    const item = byId.get(b.funFact.sourceId);
    const bad = item ? unsupportedFigures(b.funFact.text, said(item)) : [];
    const printed = [f.lead, ...f.feed, f.anchor, d.page2.lead, d.page3.lead, ...d.page2.stories, ...d.page3.stories, b.deepDive, ...b.stories].find((st) => st?.sourceIds.includes(b.funFact!.sourceId));
    const why = !item ? "unknown source id" : bad.length ? `figure(s) not in the source: ${bad.join(", ")}` : hasUnprintableScript(b.funFact.text) ? "script the fonts can't print" : printed ? `its item is already printed ("${printed.headline}") — the fun fact would repeat it` : undefined;
    if (why) {
      log("page4.funFact", "dropped", why, b.funFact.text);
      b.funFact = undefined;
    }
  }
  return { draft: d, actions, missing };
}
