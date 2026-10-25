// Tests for "no half-written text" (user, 2026-10-25): the fit step ends a
// story on a whole sentence, reports a first sentence it could only cut at a
// word (with how many words fitted), and the checks every shortened rewrite
// must pass before it's printed (src/editorial/v2/shorten.ts). Free — no API
// calls (Chromium renders the page). Run: npm run test:shorten
import { readFile } from "node:fs/promises";
import type { FrontPage, Paper } from "../src/render/v2/types.js";
import { LayoutEngine } from "../src/render/v2/render.js";
import { fitFrontPage } from "../src/render/v2/fit.js";
import { rejectShortened } from "../src/editorial/v2/shorten.js";
import { allStories } from "../src/lib/pipeline.js";
import { arrangeForPrint, asBrief } from "../src/lib/arrange.js";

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
  const long = { headline: "More seed investors are asking founders to drop the…", paragraphs: ["More seed investors are asking founders to drop the TAM slide and lead with the first ten customers they personally sold to instead."], source: { label: "X · @vc" }, sourceIds: ["b"] };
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

console.log(failures ? `\n${failures} shorten test(s) FAILED` : "\nall shorten tests passed");
if (failures) process.exitCode = 1;
