import type { SourceItem } from "../../types/index.js";
import type { Draft, DraftBrief, DraftQuote, DraftStory } from "./write.js";
import { EditorialStageError, hasUnprintableScript, isVerbatim, sentences, unsupportedFigures, wordCount } from "./shared.js";
import type { ApiCallUsage } from "../../lib/usage.js";

// Deterministic checks on the written draft — the "nothing invented" rules
// that code can enforce exactly, before (and again after) the AI fact-check:
//   - every item cites real source ids; one each (the deep dive 1-6)
//   - pages stay true to their label: page 2 cites only X posts (or only web
//     on a thin-X night), page 3 only web articles
//   - a source is used once across the paper (deep dive, stats, quotes, short
//     version and fun fact excepted)
//   - every figure printed appears in the cited source; a prose sentence with
//     an unsupported figure is removed, a list item with one is dropped
//   - a story is never much longer than its source (sentences trimmed from the end)
//   - quotes are exact substrings of the author's own words
//   - nothing in a script the bundled fonts can't print
// Only REMOVALS, at whole-sentence or whole-item level — never a rewrite.
// Leads that don't survive make the stage fail, so the pipeline falls back.

export interface GuardAction {
  path: string;
  action: "dropped" | "trimmed" | "sentence-removed";
  reason: string;
  detail?: string;
}

type Page = "front" | "page2" | "page3" | "page4";

export function applyGuards(draft: Draft, byId: Map<string, SourceItem>, opts: { xPage: boolean }, usage: ApiCallUsage[]): { draft: Draft; actions: GuardAction[] } {
  const d: Draft = structuredClone(draft);
  const actions: GuardAction[] = [];
  const used = new Set<string>();
  const log = (path: string, action: GuardAction["action"], reason: string, detail?: string) => actions.push({ path, action, reason, detail });

  const pageAllows = (page: Page, item: SourceItem) => {
    if (page === "page2") return opts.xPage ? item.source === "x" : item.source !== "x";
    if (page === "page3") return item.source !== "x";
    return true;
  };
  // Figures are checked against what the source SAYS (title + text) — not the
  // header line the model also sees, whose date ("2026-09-25") would otherwise
  // make an invented "25%" look supported. (Found by the guards test.)
  const said = (item: SourceItem) => `${item.title ?? ""}\n${item.text}`;
  const sourceText = (ids: string[]) => ids.map((id) => said(byId.get(id)!)).join("\n");

  // Returns the cleaned story, or undefined if it can't be printed.
  const cleanStory = (s: DraftStory | undefined, path: string, page: Page, opt: { multi?: boolean; dedupe?: boolean } = {}): DraftStory | undefined => {
    if (!s) return undefined;
    const ids = [...new Set((s.sourceIds ?? []).filter((id) => byId.has(id)))];
    const [min, max] = opt.multi ? [1, 6] : [1, 1];
    if (ids.length < min || ids.length > max) return void log(path, "dropped", `needs ${min === max ? "exactly 1" : `${min}-${max}`} valid source(s), has ${ids.length}`, s.headline);
    if (ids.some((id) => !pageAllows(page, byId.get(id)!))) return void log(path, "dropped", `cites a source that doesn't belong on ${page}`, s.headline);
    if (opt.dedupe !== false && !opt.multi && used.has(ids[0])) return void log(path, "dropped", "source already used elsewhere in the paper", s.headline);
    const src = sourceText(ids);
    if (hasUnprintableScript(s.headline)) return void log(path, "dropped", "headline in a script the fonts can't print", s.headline);
    const badHeadlineFigures = unsupportedFigures(s.headline, src);
    if (badHeadlineFigures.length) return void log(path, "dropped", `headline figure(s) not in the source: ${badHeadlineFigures.join(", ")}`, s.headline);

    let dek = s.dek;
    if (dek && (hasUnprintableScript(dek) || unsupportedFigures(dek, src).length)) {
      log(path, "sentence-removed", "dek had an unsupported figure or unprintable script", dek);
      dek = undefined;
    }
    const paragraphs = s.paragraphs
      .map((p) =>
        sentences(p)
          .filter((sent) => {
            const bad = unsupportedFigures(sent, src);
            if (bad.length) log(path, "sentence-removed", `figure(s) not in the source: ${bad.join(", ")}`, sent);
            else if (hasUnprintableScript(sent)) log(path, "sentence-removed", "script the fonts can't print", sent);
            return !bad.length && !hasUnprintableScript(sent);
          })
          .join(" ")
      )
      .filter(Boolean);

    // Never much longer than what the source says (a short post makes a short item).
    const srcWords = ids.reduce((n, id) => n + wordCount(`${byId.get(id)!.title ?? ""} ${byId.get(id)!.text}`), 0);
    const cap = Math.max(40, Math.round(srcWords * 1.3) + 15);
    while (paragraphs.length && wordCount(paragraphs.join(" ")) > cap) {
      const last = sentences(paragraphs[paragraphs.length - 1]);
      const cut = last.pop()!;
      if (last.length) paragraphs[paragraphs.length - 1] = last.join(" ");
      else paragraphs.pop();
      log(path, "trimmed", `longer than its source supports (cap ${cap} words for a ${srcWords}-word source)`, cut);
    }
    if (!paragraphs.length) return void log(path, "dropped", "nothing left after removing unsupported sentences", s.headline);
    if (!opt.multi && opt.dedupe !== false) used.add(ids[0]);
    return { ...s, dek, paragraphs, sourceIds: ids };
  };

  const cleanBrief = (b: DraftBrief, path: string, page: Page, dedupe = true): boolean => {
    const item = byId.get(b.sourceId);
    if (!item) return !log(path, "dropped", "unknown source id", b.text);
    if (!pageAllows(page, item)) return !log(path, "dropped", `source doesn't belong on ${page}`, b.text);
    if (dedupe && used.has(b.sourceId)) return !log(path, "dropped", "source already used elsewhere", b.text);
    const text = `${b.lead} ${b.text}`;
    const bad = unsupportedFigures(text, said(item));
    if (bad.length) return !log(path, "dropped", `figure(s) not in the source: ${bad.join(", ")}`, b.text);
    if (hasUnprintableScript(text)) return !log(path, "dropped", "script the fonts can't print", b.text);
    if (dedupe) used.add(b.sourceId);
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
    if (hasUnprintableScript(q.quote)) return void log(path, "dropped", "script the fonts can't print", q.quote);
    if (!isVerbatim(q.quote, own)) return void log(path, "dropped", "not word for word in the source", q.quote);
    return q;
  };

  const required = (s: DraftStory | undefined, path: string): DraftStory => {
    if (!s) throw new EditorialStageError(`guards: ${path} could not be printed (see guard log)`, usage);
    return s;
  };

  // Reading order matters: a source goes to the first slot that uses it.
  const f = d.front;
  f.lead = required(cleanStory(f.lead, "front.lead", "front"), "front.lead");
  f.feed = f.feed.map((s, i) => cleanStory(s, `front.feed[${i}]`, "front")).filter((s): s is DraftStory => Boolean(s));
  f.anchor = cleanStory(f.anchor, "front.anchor", "front");
  f.wire = f.wire.filter((w, i) => {
    const item = byId.get(w.sourceId);
    const path = `front.wire[${i}]`;
    if (!item) return !log(path, "dropped", "unknown source id", w.company);
    const bad = unsupportedFigures(`${w.company} ${w.amount} ${w.meta} ${w.note}`, said(item));
    if (bad.length) return !log(path, "dropped", `figure(s) not in the source: ${bad.join(", ")}`, w.company);
    if (hasUnprintableScript(`${w.company} ${w.meta} ${w.note}`)) return !log(path, "dropped", "script the fonts can't print", w.company);
    return true;
  });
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

  for (const key of ["page2", "page3"] as const) {
    const p = d[key];
    const lead = cleanStory(p.lead, `${key}.lead`, key);
    p.stories = p.stories.map((s, i) => cleanStory(s, `${key}.stories[${i}]`, key)).filter((s): s is DraftStory => Boolean(s));
    if (lead) p.lead = lead;
    else {
      // A lead that can't be printed (e.g. its source was already used) is
      // replaced by the page's top surviving story, rather than failing the paper.
      const promoted = p.stories.shift();
      if (promoted) log(`${key}.lead`, "dropped", "replaced by the page's first story", promoted.headline);
      p.lead = required(promoted, `${key}.lead`);
    }
    p.quote = cleanQuote(p.quote, `${key}.quote`, key);
    p.quickHits = p.quickHits.filter((b, i) => cleanBrief(b, `${key}.quickHits[${i}]`, key));
  }

  const b = d.page4;
  b.deepDive = required(cleanStory(b.deepDive, "page4.deepDive", "page4", { multi: true }), "page4.deepDive");
  b.stories = b.stories.map((s, i) => cleanStory(s, `page4.stories[${i}]`, "page4")).filter((s): s is DraftStory => Boolean(s));
  b.moreThisWeek = b.moreThisWeek.filter((x, i) => cleanBrief(x, `page4.moreThisWeek[${i}]`, "page4"));
  if (b.funFact) {
    const item = byId.get(b.funFact.sourceId);
    const bad = item ? unsupportedFigures(b.funFact.text, said(item)) : [];
    if (!item || bad.length || hasUnprintableScript(b.funFact.text)) {
      log("page4.funFact", "dropped", !item ? "unknown source id" : bad.length ? `figure(s) not in the source: ${bad.join(", ")}` : "script the fonts can't print", b.funFact.text);
      b.funFact = undefined;
    }
  }
  return { draft: d, actions };
}
