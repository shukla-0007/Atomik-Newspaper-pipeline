// Tests for "no half-written text" (user, 2026-10-25): the fit step ends a
// story on a whole sentence, reports a first sentence it could only cut at a
// word (with how many words fitted), and the checks every shortened rewrite
// must pass before it's printed (src/editorial/v2/shorten.ts). Free — no API
// calls (Chromium renders the page). Run: npm run test:shorten
import { readFile } from "node:fs/promises";
import type { FrontPage, Paper } from "../src/render/v2/types.js";
import { LayoutEngine } from "../src/render/v2/render.js";
import { fitFrontPage } from "../src/render/v2/fit.js";
import { askedWords, rejectShortened } from "../src/editorial/v2/shorten.js";
import { allStories } from "../src/lib/pipeline.js";
import { arrangeForPrint, asBrief, dropBriefsRetellingDeepDive } from "../src/lib/arrange.js";
import type { SourceItem } from "../src/types/index.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

// --- The checks on a rewrite ---
const original = "Entrackr's roundup for Oct 19–24 counts 15 Indian startups raising $133.9 million across 4 growth-stage deals, 10 early-stage deals and 1 undisclosed round.";
expect(rejectShortened(original, "Entrackr counts 15 Indian startups raising $133.9 million this week.", 14) === undefined, "a shorter sentence using only the original's facts passes");
expect(/more than 12/.test(rejectShortened(original, "Entrackr's roundup counts 15 Indian startups raising $133.9 million across 14 deals this week.", 12) ?? ""), "too long for the box: refused");
expect(/figure/.test(rejectShortened(original, "Entrackr counts 16 Indian startups raising $133.9 million.", 14) ?? ""), "a figure not in the original (16): refused");
expect(/name/.test(rejectShortened(original, "Entrackr and YourStory count 15 Indian startups raising $133.9 million.", 14) ?? ""), "a name not in the original (YourStory): refused");
expect(/ellipsis/.test(rejectShortened(original, "Entrackr counts 15 Indian startups raising $133.9 million…", 14) ?? ""), "an ellipsis: refused");
expect(/one sentence/.test(rejectShortened(original, "Entrackr counts 15 startups. They raised $133.9 million.", 14) ?? ""), "two sentences: refused");
expect(/complete sentence/.test(rejectShortened(original, "Entrackr counts 15 Indian startups raising $133.9 million", 14) ?? ""), "no full stop: refused");
expect(rejectShortened(original, "", 14) === "empty", "an empty answer: refused");

// --- The fit step ---
const engine = await LayoutEngine.open();
try {
  const sample = JSON.parse(await readFile("test-fixtures/layout/front-sample.json", "utf-8")) as FrontPage;
  const giant = Array.from({ length: 14 }, (_, i) => `clause ${i} keeps this one sentence going`).join(", ") + ".";
  const many = Array.from({ length: 12 }, (_, i) => `Sentence number ${i} adds a little more to the story.`);
  sample.feed[0].paragraphs = [giant];
  sample.feed[1].paragraphs = [many.join(" ")];
  const { chosen } = await fitFrontPage(engine, sample);
  const cut = chosen.actions.find((a) => a.module === "front.feed.0");
  expect(cut?.action === "cut-sentence" && cut.headline === sample.feed[0].headline && (cut.keptWords ?? 0) >= 4, `a first sentence too long for its card is reported with its headline and the words that fitted (got ${JSON.stringify(cut)})`);
  const kept = chosen.page.feed.find((s) => s.headline === sample.feed[1].headline);
  const text = kept?.paragraphs.join(" ") ?? "";
  expect(Boolean(text) && !text.includes("…") && /\.$/.test(text), `several sentences: whole sentences are kept, never a clause with "…" (got "${text.slice(-60)}")`);
} finally {
  await engine.close();
}

// --- A story without a picture, as a one-liner: never a cut-off headline ---
{
  const short = { headline: "Async standups worked for us until we hit 25…", paragraphs: ["Async standups worked until we hit 25 people. Then we added one call."], source: { label: "X · @ops" }, sourceIds: ["a"] };
  const long = { headline: "More seed investors are asking founders to drop the…", paragraphs: ["More seed investors are asking founders to drop the TAM slide entirely and lead instead with the first ten customers they personally sold to, and what each of them paid."], source: { label: "X · @vc" }, sourceIds: ["b"] };
  expect(asBrief(short).text === "Async standups worked until we hit 25 people.", "a cut-off headline gives way to the story's whole first sentence when it's short");
  const p = {
    front: { lead: { headline: "L", paragraphs: [] }, feed: [], wire: [], inBrief: [], stats: [] },
    page2: { lead: { headline: "L2", paragraphs: [] }, stories: [long, short], quickHits: [] },
    page3: { lead: { headline: "L3", paragraphs: [] }, stories: [], quickHits: [] },
    page4: { deepDive: { headline: "D", paragraphs: [] }, stories: [], moreThisWeek: [] },
  } as unknown as Paper;
  arrangeForPrint(p);
  expect(p.page2.quickHits.map((b) => b.text).join("|") === "Async standups worked until we hit 25 people.", `one that would still end "…" is left out (got ${p.page2.quickHits.map((b) => b.text).join("|")})`);
}

// --- A demoted story is its first whole sentence, not its headline (2026-10-26) ---
{
  const story = { headline: "Ambition can't be taught", paragraphs: ["Tr1ckastley writes that ambition can't be taught and that families often don't understand founders. More follows."], source: { label: "X · @tr1ckastley" }, sourceIds: ["t"] };
  expect(asBrief(story).text === "Tr1ckastley writes that ambition can't be taught and that families often don't understand founders.", "a demoted story's one-liner is its first whole sentence, which says who said what");
  const wordy = { ...story, paragraphs: [`${Array.from({ length: 30 }, (_, i) => `word${i}`).join(" ")}.`] };
  expect(asBrief(wordy).text === "Ambition can't be taught", "a first sentence over 25 words: the headline stays");
}

// --- One-liners retelling the deep dive are left out (2026-10-26) ---
{
  const it = (id: string, title: string): SourceItem => ({ id, source: "rss", readerId: "R", url: `https://n.test/${id}`, author: "A", publication: "Outlet", publishedAt: "2026-10-20T00:00:00Z", title, text: title });
  const pool = [
    it("d1", "OpenAI races to raise $30B before Anthropic's IPO"),
    it("d2", "Anthropic commits 5% of its shares to a public benefit fund"),
    it("o1", "Anthropic pledges 5% of its shares to its public benefit fund"),
    it("o2", "Zerodha opens US stock investing on Kite"),
    ...Array.from({ length: 20 }, (_, n) => it(`f${n}`, `Unrelated filler item ${n} about something else`)),
  ];
  const brief = (text: string, id: string) => ({ lead: "", text, sourceIds: [id] });
  const p = {
    front: { inBrief: [brief("Anthropic pledges 5% of its shares to its public benefit fund.", "o1"), brief("Zerodha opens US stock investing on Kite.", "o2")] },
    page2: { quickHits: [] },
    page3: { quickHits: [brief("OpenAI is raising about $30B.", "d1")] },
    page4: { deepDive: { headline: "OpenAI races a $30B round against Anthropic's IPO", paragraphs: ["x."], sourceIds: ["d1", "d2"] }, moreThisWeek: [] },
  } as unknown as Paper;
  const dropped = dropBriefsRetellingDeepDive(p, pool);
  expect(dropped.length === 2 && p.front.inBrief.map((b) => b.sourceIds![0]).join() === "o2" && p.page3.quickHits.length === 0, `a one-liner retelling a deep-dive story (another outlet's copy) or citing a deep-dive item goes; others stay (dropped: ${dropped.join(" | ")})`);
}

// --- Shortening asks for a little less than fits ---
expect(askedWords(23) === 20 && askedWords(10) === 9 && askedWords(4) === 4, "asked 3 words under a long limit, 1 under a short one, never under 4");

// --- Every story, rails included (what the shortening step can find) ---
{
  const s = (headline: string) => ({ headline, paragraphs: ["x."] });
  const p = {
    front: { lead: s("L"), feed: [s("F")], stories: [s("FS")], anchor: undefined },
    page2: { lead: s("L2"), stories: [s("S2")], rail: [s("R2")] },
    page3: { lead: s("L3"), stories: [], rail: [s("R3")] },
    page4: { deepDive: s("D"), stories: [s("B")] },
  } as unknown as Parameters<typeof allStories>[0];
  expect(allStories(p).map((x) => x.headline).join() === "L,FS,F,L2,S2,R2,L3,R3,D,B", "every printed story is found, rail cards included");
}

// R000, 2026-10-26: "Indiana" was refused as a new name, though the story's headline has it.
const sent = "With X-energy and AEP, the plant would deliver up to 960 megawatts of carbon-free power for the grid and Amazon data centers.";
const rewrite = "The Indiana plant would deliver up to 960 megawatts for the grid and Amazon.";
expect(rejectShortened(sent, rewrite, 16)?.startsWith("name(s) not in the original") === true && rejectShortened(sent, rewrite, 16, "Amazon funds a new nuclear plant in Indiana") === undefined, "a name from the story's own headline may be used in the rewrite");
expect(rejectShortened(sent, "The Ohio plant would deliver up to 960 megawatts for the grid and Amazon.", 16, "Amazon funds a new nuclear plant in Indiana") !== undefined, "…but not a name from nowhere");

console.log(failures ? `\n${failures} shorten test(s) FAILED` : "\nall shorten tests passed");
if (failures) process.exitCode = 1;
