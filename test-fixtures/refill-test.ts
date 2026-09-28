// Tests for the refill stage's code (src/editorial/v2/refill.ts): which gaps
// it asks for, and what it accepts back. Free — no API calls (the model's
// output is hand-built). Run: npm run test:refill
import type { SourceItem } from "../src/types/index.js";
import type { Draft, DraftStory } from "../src/editorial/v2/write.js";
import { findGaps, mergeRefill, promoteToDeepDive, promoteToFrontLead, refillPrompt, usedSourceIds, type RefillOutput } from "../src/editorial/v2/refill.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const long = Array.from({ length: 30 }, () => "The company said the product now serves more customers.").join(" ");
const web = (id: string, text = "A short web article with enough body text to count as a real story."): SourceItem => ({ id, source: "rss", readerId: "R000", url: `https://example.com/${id}`, author: "A", publication: "Example", publishedAt: "2026-09-25T00:00:00Z", title: `Title ${id}`, text });
const post = (id: string): SourceItem => ({ id, source: "x", readerId: "R000", url: `https://x.com/a/status/${id}`, author: "@a", publication: "X", publishedAt: "2026-09-25T00:00:00Z", text: "A post of a dozen or so words about a product launch today." });
const items = [web("w1", long), web("w2"), web("w3"), web("w4", long), web("w5"), web("w6"), web("w7"), post("x1"), post("x2")];
const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");
const st = (headline: string, ids: string[], n = 30): DraftStory => ({ kicker: "", headline, paragraphs: [words(n)], sourceIds: ids });

// Tonight's paper after the guards: page 3 was emptied down to a short promoted lead (the first paid run).
const draft: Draft = {
  front: { lead: st("Front lead", ["w1"], 150), feed: [st("F1", ["x1"])], wire: [], stats: [], anchor: st("Anchor", ["w2"]), shortVersion: { title: "", items: [] }, inBrief: [] },
  page2: { lead: st("P2 lead", ["x2"], 40), stories: [], quickHits: [] },
  page3: { lead: st("P3 short lead", ["w3"], 42), stories: [], quickHits: [] },
  page4: { deepDive: st("Deep", ["w1", "w2"], 440), stories: [], moreThisWeek: [] },
};

const used = usedSourceIds(draft);
expect(["w1", "w2", "w3", "x1", "x2"].every((id) => used.has(id)) && !used.has("w4"), "usedSourceIds: every printed story/lead/brief source, nothing else");
expect(!usedSourceIds(draft, ["page3.lead"]).has("w3"), "usedSourceIds: a slot left for refill doesn't count as using its source");

const { gaps, worthCalling } = findGaps(draft, [], items, { xPage: true });
const gap = (slot: string) => gaps.find((g) => g.slot === slot);
expect(worthCalling, "a half-empty page is worth a refill call");
expect(gap("page3.lead")?.count === 1, "a 42-word page lead with a substantial unused item gets a new lead requested");
expect(Boolean(gap("page3.stories")) && gap("page3.stories")!.count <= 4, "page 3 stories requested, capped by the unused web items available (4)");
expect(!gap("page2.stories") && !gap("page2.quickHits"), "no page-2 (X) gaps requested when no unused X posts are left");
expect(Boolean(gap("front.feed")) && Boolean(gap("front.inBrief")), "front feed short of 3 and In Brief short of 4 are requested");
expect(!gap("page4.stories"), "no back-page stories requested under a full deep dive");

// A nearly full paper: each slot is one or two short, with unused items that could fill them.
const briefs = (n: number, tag: string) => Array.from({ length: n }, (_, i) => ({ lead: "", text: "t", sourceId: `${tag}${i}` }));
const full: Draft = structuredClone(draft);
full.front.feed.push(st("F2", ["w5"]), st("F3", ["w6"]));
full.front.inBrief = briefs(3, "fb"); // 3 of 4
full.page3.lead = st("P3 long lead", ["w3"], 260);
full.page3.stories = [st("S1", ["w4"]), st("S2", ["w7"])]; // 2 of 3
full.page3.quote = { quote: "q", sourceId: "w3" };
full.page3.quickHits = briefs(11, "qh"); // 11 of 13
full.page4.moreThisWeek = briefs(11, "mw"); // 11 of 13
const small = findGaps(full, [], [...items, web("w8"), web("w9")], { xPage: true });
expect(small.gaps.length >= 3 && !small.worthCalling, `small shortfalls alone aren't worth a call (gaps: ${small.gaps.map((g) => g.slot).join(", ")})`);

const out: RefillOutput = {
  stories: [
    { slot: "page3.lead", kicker: "", headline: "New P3 lead", dek: "", paragraphs: [words(260)], sourceIds: ["w4"] },
    { slot: "page3.stories", kicker: "", headline: "Uses a front source", dek: "", paragraphs: ["Text."], sourceIds: ["w2"] },
    { slot: "page3.stories", kicker: "", headline: "Good story", dek: "", paragraphs: ["Text."], sourceIds: ["w5"] },
    { slot: "page3.stories", kicker: "", headline: "Reuses a refill source", dek: "", paragraphs: ["Text."], sourceIds: ["w4"] },
    { slot: "page2.stories", kicker: "", headline: "Unrequested slot", dek: "", paragraphs: ["Text."], sourceIds: ["w6"] },
    { slot: "page3.stories", kicker: "", headline: "Invented id", dek: "", paragraphs: ["Text."], sourceIds: ["nope"] },
  ],
  briefs: [{ slot: "front.inBrief", lead: "", text: "A brief.", sourceId: "w7" }],
};
const merged = mergeRefill(draft, [], gaps, out, items);
const m = merged.draft;
const ignored = (h: string) => merged.notes.some((n) => n.action === "ignored" && n.detail.startsWith(h));
expect(m.page3.lead.headline === "New P3 lead" && m.page3.stories[0]?.headline === "P3 short lead", "a new page lead goes on top; the old short lead moves down to the stories");
expect(m.page3.stories.some((s) => s.headline === "Good story"), "a story from an unused item is added");
expect(ignored("Uses a front source") && ignored("Reuses a refill source") && ignored("Invented id"), "refill can't use a source already in the paper, reuse its own, or cite an unknown id");
expect(ignored("Unrequested slot") && m.page2.stories.length === 0, "output for a slot that wasn't requested is ignored");
expect(m.front.inBrief.length === 1, "a brief for a requested slot is added");

const deepOut: RefillOutput = { stories: [{ slot: "page4.deepDive", kicker: "", headline: "Re-tells the front", dek: "", paragraphs: ["Text."], sourceIds: ["w1", "w4"] }, { slot: "page4.deepDive", kicker: "", headline: "New deep dive", dek: "", paragraphs: ["Text."], sourceIds: ["w2", "w4"] }], briefs: [] };
const deep = mergeRefill(draft, ["page4.deepDive"], [{ slot: "page4.deepDive", count: 1, why: "" }], deepOut, items);
expect(deep.draft.page4.deepDive.headline === "New deep dive" && deep.notes.some((n) => n.action === "ignored" && n.detail.startsWith("Re-tells the front")), "a refilled deep dive may reuse items already in the paper, but never the front lead's");

const bareItem: SourceItem = { ...web("yt1"), source: "youtube", text: "" };
const bareOut: RefillOutput = { stories: [{ slot: "page4.deepDive", kicker: "", headline: "Built from a bare title", dek: "", paragraphs: ["Text."], sourceIds: ["w4", "yt1"] }], briefs: [] };
const bareDeep = mergeRefill(draft, ["page4.deepDive"], [{ slot: "page4.deepDive", count: 1, why: "" }], bareOut, [...items, bareItem]);
expect(bareDeep.draft.page4.deepDive.headline === "Built from a bare title" && bareDeep.draft.page4.deepDive.sourceIds.join() === "w4", "a refilled deep dive's title-only source is taken out; its other sources stand");
const onlyBare = mergeRefill(draft, ["page4.deepDive"], [{ slot: "page4.deepDive", count: 1, why: "" }], { stories: [{ slot: "page4.deepDive", kicker: "", headline: "Only a bare title", dek: "", paragraphs: ["Text."], sourceIds: ["yt1"] }], briefs: [] }, [...items, bareItem]);
expect(onlyBare.notes.some((n) => n.action === "ignored" && n.detail.startsWith("Only a bare title")), "a refilled deep dive built only on a title-only item is rejected");

// Last resort when no deep dive passes the guards (paid runs, 2026-09-27).
const promo: Draft = structuredClone(draft);
promo.page3.stories = [st("Short p3", ["w5"], 20), st("Longest", ["w6"], 45)];
promo.page4.stories = [st("From the front lead's source", ["w1"], 80)];
const pr = promoteToDeepDive(promo);
expect(pr?.page4.deepDive.headline === "Longest" && pr.page4.deepDive.kicker === "Deep dive" && pr.page3.stories.length === 1, "the longest written story on pages 2-4 moves into the deep-dive slot (and leaves its page)");
expect(promoteToDeepDive({ ...structuredClone(draft), page2: { ...draft.page2, stories: [] }, page3: { ...draft.page3, stories: [] }, page4: { ...draft.page4, stories: [st("Front source only", ["w1"])] } }) === undefined, "never a story from the front lead's source; nothing to promote -> undefined (the paper falls back)");

// A thin front lead (ninth paid run, 2026-09-28: cut to 55 words from a 44-word item).
const thinFront: Draft = structuredClone(draft);
thinFront.front.lead = st("Thin front lead", ["w1"], 55);
thinFront.front.shortVersion = { title: "Old lead in brief", items: ["a", "b", "c", "d"] };
const tf = findGaps(thinFront, [], items, { xPage: true });
expect(tf.worthCalling && tf.gaps.find((g) => g.slot === "front.lead")?.count === 1, "a front lead under 100 words gets a new one requested when a substantial unused item exists");
expect(!findGaps(thinFront, [], items.filter((i) => i.id !== "w4"), { xPage: true }).gaps.some((g) => g.slot === "front.lead"), "no new front lead requested when no unused item could fill one");
const tfOut: RefillOutput = { stories: [{ slot: "front.lead", kicker: "", headline: "Substantial new lead", dek: "", paragraphs: [words(150)], sourceIds: ["w4"] }], briefs: [], frontTakeaways: ["One.", "Two.", "Three.", "Four."] };
const tfm = mergeRefill(thinFront, [], tf.gaps, tfOut, items).draft;
expect(tfm.front.lead.headline === "Substantial new lead" && tfm.front.feed[0]?.headline === "Thin front lead", "the new front lead goes on top; the thin one moves to the top of the feed");
expect(tfm.front.shortVersion.items.join() === "One.,Two.,Three.,Four." && tfm.front.shortVersion.title === "", "the short version is replaced with takeaways from the new lead's item");

// What refill is shown: the whole paper, not only headlines (ninth paid run: it repeated three VC-wire companies).
const shown: Draft = structuredClone(draft);
shown.front.wire = [{ company: "SiMa.ai", amount: "$150M", meta: "Series C", note: "", sourceId: "w5" }];
shown.front.stats = [{ label: "Instinct valuation", value: "$10B", note: "", sourceId: "w6" }];
shown.page3.quickHits = [{ lead: "Modulate", text: "raises $25M for voice models", sourceId: "w7" }];
const prompt = refillPrompt({ readerCode: "R000", name: "T", plusAddress: "", timeZone: "Asia/Kolkata", interests: [], topicsToSkip: [], tone: "plain", youtubeChannelIds: [] }, shown, [], gaps, items, { xPage: true });
expect(["VC wire: SiMa.ai — $150M", "Stat: Instinct valuation — $10B", "Brief: Modulate raises $25M for voice models", "- Front lead"].every((t) => prompt.includes(t)), "refill is shown the VC wire, stats and briefs already printed, as well as the headlines");

// A front lead that couldn't print at all (tenth paid run: it cited three short items).
const noFront: Draft = structuredClone(draft);
noFront.front.lead = st("Unprintable roundup", ["w5", "w6", "w7"], 120);
expect(!usedSourceIds(noFront, ["front.lead"]).has("w5"), "usedSourceIds: an unprintable front lead's items are free for refill");
const nf = findGaps(noFront, ["front.lead"], items, { xPage: true });
expect(nf.worthCalling && nf.gaps.find((g) => g.slot === "front.lead")?.why === "the drafted lead couldn't be printed", "an unprintable front lead gets a replacement requested");
const nfm = mergeRefill(noFront, ["front.lead"], nf.gaps, { stories: [{ slot: "front.lead", kicker: "", headline: "Replacement lead", dek: "", paragraphs: ["Text."], sourceIds: ["w4"] }], briefs: [], frontTakeaways: ["a", "b", "c"] }, items).draft;
expect(nfm.front.lead.headline === "Replacement lead" && !nfm.front.feed.some((f) => f.headline === "Unprintable roundup"), "the replacement takes the slot; the unprintable lead isn't moved to the feed");
expect(refillPrompt({ readerCode: "R000", name: "T", plusAddress: "", timeZone: "", interests: [], topicsToSkip: [], tone: "", youtubeChannelIds: [] }, noFront, ["front.lead"], nf.gaps, items, { xPage: true }).includes("couldn't be printed — write a new one") , "refill is told the front lead must be rewritten");

// Last resort: a page lead moves to the front.
const pf: Draft = structuredClone(draft);
pf.page2.lead = st("Short P2 lead", ["x2"], 40);
pf.page2.stories = [st("P2 story", ["x1"])];
pf.page3.lead = st("Long P3 lead", ["w3"], 260);
pf.page3.stories = [st("P3 story", ["w5"]), st("P3 story 2", ["w6"])];
pf.front.shortVersion = { title: "Old", items: ["a", "b", "c"] };
const pfr = promoteToFrontLead(pf);
expect(pfr?.front.lead.headline === "Long P3 lead" && pfr.page3.lead.headline === "P3 story" && pfr.page3.stories.length === 1 && pfr.front.shortVersion.items.length === 0, "promoteToFrontLead: the longer page lead moves up, its page's first story becomes its lead, the stale short version is cleared");
const inDeep: Draft = structuredClone(pf);
inDeep.page4.deepDive = st("Deep", ["w3", "w4"], 440);
expect(promoteToFrontLead(inDeep)?.front.lead.headline === "Short P2 lead", "promoteToFrontLead: never a page lead whose item is in the deep dive");
const nothing: Draft = structuredClone(pf);
nothing.page2.stories = [];
nothing.page3.stories = [];
expect(promoteToFrontLead(nothing) === undefined, "promoteToFrontLead: a page with no story to take its place keeps its lead -> undefined (the paper falls back)");

// Eleventh paid run (2026-09-28): a worse replacement lead, one long item promised to two pages, wire repeats.
const worse = mergeRefill(draft, [], gaps, { stories: [{ slot: "page3.lead", kicker: "", headline: "Shorter blurb", dek: "", paragraphs: [words(24)], sourceIds: ["w5"] }], briefs: [] }, items);
expect(worse.draft.page3.lead.headline === "P3 short lead" && worse.notes.some((n) => n.action === "ignored" && n.detail.startsWith("Shorter blurb — not longer")), "a replacement page lead no longer than the current one is ignored");
const padded = mergeRefill(draft, [], gaps, { stories: [{ slot: "page3.lead", kicker: "", headline: "Padded from a short item", dek: "", paragraphs: [words(200)], sourceIds: ["w5"] }], briefs: [] }, items);
expect(padded.draft.page3.lead.headline === "P3 short lead", "…judged by what its source supports: 200 words written from a 16-word item count as 31 (the guards would cut the rest)");
const bothPages: Draft = structuredClone(draft);
bothPages.page2 = { lead: st("Thin P2", ["w2"], 40), stories: [], quickHits: [] };
bothPages.page3 = { lead: st("Thin P3", ["w3"], 40), stories: [], quickHits: [] };
const oneLong = findGaps(bothPages, [], items, { xPage: false }); // w4 is the only substantial unused item
expect(oneLong.gaps.filter((g) => g.slot === "page2.lead" || g.slot === "page3.lead").length === 1, `one substantial unused item (w4) is promised to one page lead only (asked: ${oneLong.gaps.filter((g) => g.slot.endsWith(".lead")).map((g) => g.slot).join(", ")})`);
const wired: Draft = structuredClone(draft);
wired.front.wire = [{ company: "Acme", amount: "$5M", meta: "Seed", note: "", sourceId: "w5" }];
expect(usedSourceIds(wired).has("w5"), "usedSourceIds: an item on the VC wire counts as used, so refill can't repeat it as a story or brief");

console.log(failures ? `\n${failures} refill test(s) FAILED` : "\nall refill tests passed");
if (failures) process.exitCode = 1;
