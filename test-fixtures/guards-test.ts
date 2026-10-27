// Regression test for the AI stage's code-level guards (src/editorial/v2/guards.ts):
// a hand-built "AI draft" full of deliberate violations, with hard assertions
// that each one is caught and that correctly-sourced content survives.
// Free — no API calls. Run: npm run test:guards
import { sampleXForReader } from "../src/ingest/sampleX.js";
import { sourceLineForItems } from "../src/render/v2/brand.js";
import { applyGuards, PROFANITY, runInRepeatsText } from "../src/editorial/v2/guards.js";
import { brokenSections, jsonProblems, normalizeDraft, UnusableWriteError, writeWithRepair, writeWithRetry, type SectionKey } from "../src/editorial/v2/write.js";
import { factCheckModelFor, listVerdicts, removalOnly } from "../src/editorial/v2/factcheck.js";
import { EditorialStageError, itemForModel, MAX_ITEM_WORDS, textForModel, wordCount } from "../src/editorial/v2/shared.js";
import { topUpHeadlines } from "../src/editorial/v2/index.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const reader: any = { readerCode: "R000", name: "Test Reader", interests: ["startups"], topicsToSkip: [], tone: "direct" };
const x = await sampleXForReader(reader);
const X = (id: string) => x.find((i: any) => i.url.endsWith("/" + id))!;
const web = [
  { id: "w1", source: "rss", readerId: "R000", url: "https://example.com/w1", author: "Jane Doe", publication: "Example News", publishedAt: "2026-09-25T10:00:00Z", title: "Chipmaker posts record quarter", text: "The chipmaker reported revenue of $4.2 billion for the quarter, up 18% from a year earlier. Its CEO said demand from data centres drove the growth. The company expects the next quarter to be similar." },
  { id: "w2", source: "rss", readerId: "R000", url: "https://example.com/w2", author: "John Roe", publication: "Example News", publishedAt: "2026-09-25T11:00:00Z", title: "City launches startup visa desk", text: "The city opened a startup visa desk that will process founder applications in 30 days. Officials said 400 applications are expected in the first year." },
  { id: "w3", source: "rss", readerId: "R000", url: "https://example.com/w3", author: "Ann Lee", publication: "Other Daily", publishedAt: "2026-09-25T12:00:00Z", title: "Open-source database hits 1.0", text: "An open-source database project released version 1.0 after four years of development. Its maintainers said 120 contributors took part." },
  // The deep dive's own items (since 2026-10-26 the deep dive's items are printed nowhere else).
  { id: "w4", source: "rss", readerId: "R000", url: "https://example.com/w4", author: "Kim Park", publication: "Example News", publishedAt: "2026-09-25T13:00:00Z", title: "Robotics startup expands its warehouse fleet", text: "A robotics startup said its warehouse fleet grew to 300 robots this year. It plans to hire 45 engineers." },
  { id: "w5", source: "rss", readerId: "R000", url: "https://example.com/w5", author: "Raj Mehta", publication: "Other Daily", publishedAt: "2026-09-25T14:00:00Z", title: "Logistics firm rolls out autonomous carts", text: "A logistics firm reported that 12 of its warehouses now use autonomous carts. It said picking times fell by a third." },
];
const byId = new Map([...x, ...web].map((i: any) => [i.id, i]));
const s = (headline: string, paragraphs: string[], ids: string[], kicker = "Test") => ({ kicker, headline, paragraphs, sourceIds: ids });
const draft: any = {
  front: {
    lead: s("Chipmaker posts a record quarter", ["The chipmaker reported $4.2 billion in quarterly revenue, up 18%. Analysts expect 25% growth next year.", "Demand from data centres drove it."], ["w1"]),
    feed: [
      s("Solo founder raises pre-seed", ["A solo founder closed a $2.1M pre-seed with 140 paying customers."], [X("s05").id]),
      s("Duplicate of the lead", ["Revenue was $4.2 billion."], ["w1"]),
      s("Invented source", ["Something happened."], ["nope"]),
    ],
    wire: [
      { company: "Lumenpath", amount: "$38M", meta: "Series B · Harbor Ventures", note: "AI document review for insurance claims.", sourceId: X("s08").id },
      { company: "Northwind Robotics", amount: "$20M", meta: "Seed", note: "Warehouse robots.", sourceId: X("s09").id },
    ],
    stats: [{ label: "Reply rate, top quartile", value: "20%", note: "across 40 teams", sourceId: X("s03").id }, { label: "Made up", value: "99%", note: "of founders", sourceId: X("s03").id }],
    anchor: s("City visa desk", ["The city opened a startup visa desk processing applications in 30 days."], ["w2"]),
    shortVersion: { title: "The short version", items: ["Revenue hit $4.2 billion.", "Up 18% year on year.", "Next year: 50% growth."] },
    inBrief: [
      { lead: "Quillstack", text: "raised $9.5M at a $60M valuation.", sourceId: X("s10").id },
      { lead: "Database", text: "An open-source database hit version 1.0.", sourceId: "w3" }, // w3 is also a page-3 story
    ],
    adQuote: { quote: "The best growth channel right now is just being annoying and useful", sourceId: X("s02").id },
  },
  page2: {
    lead: s("Build logs are becoming job descriptions", ["A four-person team said its last two engineers applied before any job was posted. Both had followed the team's build log for months.", "यह हिंदी वाक्य है। The founder said they'd never write a normal job description again."], [X("s01").id]),
    stories: [
      s("Web story on the X page", ["The city opened a visa desk."], ["w2"]),
      s("Cold outreach benchmarks", ["Median reply rate was 8%; the top quartile beat 20%.", "Teams that dropped the pitch did best.", "This is a padded sentence that goes on and on about outreach strategy in general terms without adding anything the source said.", "Another padded sentence continues to elaborate on the broader implications for sales teams everywhere in the industry.", "A third padded sentence speculates about the future of outbound in the coming years across many markets.", "A fourth padded sentence repeats the general idea yet again for good measure and length."], [X("s04").id]),
    ],
    quote: { quote: "The best growth channel is being annoying and useful", sourceId: X("s02").id },
    quickHits: [{ lead: X("s15").author.slice(1), text: "Relay made multi-file refactors generally available", sourceId: X("s15").id }], // run-in = the account name
  },
  page3: { lead: s("Visa desk opens with 99 staff", ["The city opened a startup visa desk that processes founder applications in 30 days."], ["w2"]), stories: [s("Chip demand from data centres", ["Its CEO said demand from data centres drove the growth."], ["w1"]), s("Database hits 1.0", ["An open-source database released version 1.0 after four years, with 120 contributors."], ["w3"])], quickHits: [] },
  page4: { deepDive: s("Deep dive", ["A robotics startup said its warehouse fleet grew to 300 robots. A logistics firm said 12 warehouses now use autonomous carts."], ["w4", "w5"]), stories: [], moreThisWeek: [], funFact: { text: "Across 40 teams, the top quartile beat a 20% reply rate.", sourceId: X("s03").id } }, // s03 is only in a stat
};
const { draft: out, actions } = applyGuards(draft, byId, { xPage: true }, []);
const has = (path: string, reason: RegExp) => actions.some((a) => a.path === path && reason.test(a.reason));
const text = (st: any) => st.paragraphs.join(" ");

expect(!text(out.front.lead).includes("25%") && has("front.lead", /not in the source: 25/), "invented figure in a lead sentence is removed (incl. a figure that only appears in the source's date)");
expect(text(out.front.lead).includes("$4.2 billion"), "supported figures in the lead survive");
expect(has("front.feed[1]", /already used in front\.lead/), "a source reused in another slot is dropped");
expect(has("front.inBrief[1]", /already used in page3\.stories\[1\]/) && out.page3.lead.sourceIds[0] === "w3", "a shared source stays with the bigger slot: the front one-liner is dropped, not the page-3 story");
expect(Boolean(out.front.anchor), "a page lead dropped for another reason (headline figure) doesn't take its source away from the front anchor");
expect(out.page2.quickHits[0]?.lead === "" && has("page2.quickHits[0]", /repeats the source's name/), "a brief run-in that only repeats the account name is removed");
expect(has("front.feed[2]", /valid source/), "an item citing an unknown source id is dropped");
expect(out.front.wire.map((w: any) => w.company).join() === "Lumenpath", "wire: invented amount dropped, sourced one kept");
expect(out.front.stats.map((s: any) => s.value).join() === "20%", "stats: invented figure dropped, sourced one kept");
expect(out.front.shortVersion.items.length === 2 && !out.front.shortVersion.items.some((i: string) => i.includes("50%")), "short version: takeaway with a figure not in the lead's source dropped");
expect(Boolean(out.front.adQuote), "a verbatim quote survives");
expect(!out.page2.quote && has("page2.quote", /word for word/), "a reworded quote is dropped");
expect(!text(out.page2.lead).includes("हिंदी") && has("page2.lead", /script/), "text in a script the fonts can't print is removed");
expect(has("page2.stories[0]", /doesn't belong on page2/), "a web article cited on the X page is dropped");
expect(has("page2.stories[1]", /longer than its source/) && text(out.page2.stories[0]).split(/\s+/).length <= 42, "a story padded beyond its short source is trimmed to the cap");
expect(out.page3.lead.headline === "Database hits 1.0" && has("page3.lead", /replaced by the page's first story/), "an unprintable page lead is replaced by the page's first surviving story");
expect(out.page4.deepDive.sourceIds.length === 2 && Boolean(out.page4.funFact), "deep dive (2 sources) and a sourced fun fact survive");

// Fun fact must be new; no profanity in pull quotes (user decisions, 2026-09-28).
const repeatFact = structuredClone(draft);
repeatFact.page4.funFact = { text: "The fleet grew to 300 robots.", sourceId: "w4" }; // w4 is in the deep dive
const rf = applyGuards(repeatFact, byId, { xPage: true }, []);
expect(!rf.draft.page4.funFact && rf.actions.some((a) => a.path === "page4.funFact" && /already printed/.test(a.reason)), "a fun fact from an item already printed as a story or in the deep dive is dropped");
const swear = structuredClone(draft);
swear.front.adQuote = { quote: "The best growth channel right now is just being annoying and useful", sourceId: X("s02").id };
const s02 = byId.get(X("s02").id) as any;
const swearById = new Map(byId);
swearById.set(s02.id, { ...s02, text: `${s02.text} Nobody knows what the fuck's going on with growth.` });
swear.front.adQuote = { quote: "Nobody knows what the fuck's going on with growth.", sourceId: s02.id };
const sw = applyGuards(swear, swearById, { xPage: true }, []);
expect(!sw.draft.front.adQuote && sw.actions.some((a) => a.path === "front.adQuote" && /profanity/.test(a.reason)), "a verbatim quote with profanity isn't printed as a pull quote");
const mild = { ...swear, front: { ...swear.front, adQuote: { quote: "The best growth channel right now is just being annoying and useful", sourceId: s02.id } } };
expect(Boolean(applyGuards(mild, swearById, { xPage: true }, []).draft.front.adQuote), "a clean quote from the same source still prints");
const caught = ["fucking", "Bullshit", "pissed off", "what the fuck's"].filter((w) => PROFANITY.test(w));
const innocent = ["Scunthorpe", "assess", "passion", "shiitake", "Dickens", "therapist", "bass", "Pissarro", "cocktail"].filter((w) => PROFANITY.test(w));
expect(caught.length === 4 && innocent.length === 0, `profanity check: strong words caught, ordinary words that contain them aren't (wrongly caught: ${innocent.join(", ") || "none"})`);
expect(out.front.inBrief.length === 1, "a brief whose figures are in its source survives");

let threw = false;
try {
  const bare: any = structuredClone(draft);
  bare.page3 = { lead: bare.page3.lead, stories: [], quickHits: [] };
  applyGuards(bare, byId, { xPage: true }, []);
} catch {
  threw = true;
}
expect(threw, "a page with nothing printable fails the stage (so the pipeline falls back)");

const leadWins: any = structuredClone(draft);
leadWins.page3.lead.headline = "Visa desk opens";
const lw = applyGuards(leadWins, byId, { xPage: true }, []);
expect(lw.draft.page3.lead.headline === "Visa desk opens" && !lw.draft.front.anchor && lw.actions.some((a) => a.path === "front.anchor" && /already used in page3\.lead/.test(a.reason)), "a page lead keeps its source over the front anchor (first paid run: page 3 was emptied the other way round)");

const titleOnly: any = structuredClone(draft);
titleOnly.page3.stories.push(s("Padded from a bare title", ["A write-up is circulating on Hacker News."], ["w5"]));
const to = applyGuards(titleOnly, new Map([...byId, ["w5", { ...web[0], id: "w5", url: "https://example.com/w5", title: "Details revealed of how agents hacked a site", text: "" }]]), { xPage: true }, []);
expect(to.actions.some((a) => /only a title/.test(a.reason)) && !to.draft.page3.stories.some((x: any) => x.headline === "Padded from a bare title"), "a story written from a title-only item (bare HN link) is dropped — brief material only");

// Third paid run: a Verge-only front lead ended with a BBC item's news; a quote ran into a feed's cut-off.
const bbc = { ...web[0], id: "bbc1", url: "https://example.com/bbc1", author: "", publication: "BBC World News", title: "Bots hit agency sites", text: "OpenAI said its bots accessed public data from several agency sites during test exercises, the BBC reported." };
const cut = { ...web[0], id: "cut1", url: "https://example.com/cut1", publication: "Example News", title: "Labels sue again", text: "The labels say training a new model on an infringing model's outputs launders it, passing the value of the copied reco…" };
const pool = new Map<string, any>([...byId, [bbc.id, bbc], [cut.id, cut]]);
const mixed: any = structuredClone(draft);
mixed.front.lead.paragraphs.push("Separately, the BBC reports that OpenAI bots accessed agency sites. OpenAI said the bots accessed public data during test exercises.", "Example News said so in its report.");
mixed.page2.stories.push(s("Standups", ["Async standups broke at 25 people, and @launchlab says launches need 20 accounts."], [X("s24").id]));
mixed.page3.stories.push(s("Labels sue again", ["The labels filed another suit.", 'They call it "passing the value of the copied reco…"'], ["cut1"]));
mixed.page3.quote = { quote: "passing the value of the copied reco…", sourceId: "cut1" };
const mx = applyGuards(mixed, pool, { xPage: true }, []);
const mxText = (p: any) => (p ? p.paragraphs.join(" ") : "");
expect(!mxText(mx.draft.front.lead).includes("BBC") && mx.actions.some((a) => a.path === "front.lead" && /names BBC/.test(a.reason)), "a sentence reporting another item's outlet ('the BBC reports') is removed from a single-source story");
expect(!mxText(mx.draft.front.lead).includes("test exercises"), "…and so is the rest of that paragraph, which carries the other outlet's report on without naming it");
expect(mxText(mx.draft.front.lead).includes("Example News said so"), "naming the story's own outlet is fine");
const standups = mx.draft.page2.stories.find((x: any) => x.headline === "Standups");
expect(!standups || !mxText(standups).includes("@launchlab"), "a post's story can't report another account's post (@handle)");
const labels = mx.draft.page3.stories.find((x: any) => x.headline === "Labels sue again");
expect(Boolean(labels) && !mxText(labels).includes("reco…") && !mx.draft.page3.quote, "quoting a feed summary's cut-off tail is removed (sentence and pull quote)");

const padded: any = structuredClone(draft);
padded.front.lead.paragraphs = [Array.from({ length: 12 }, () => "Demand from data centres drove the growth.").join(" ")];
const pd = applyGuards(padded, byId, { xPage: true }, []);
const srcW = `${web[0].title} ${web[0].text}`.split(/\s+/).length;
expect(mxText(pd.draft.front.lead).split(/\s+/).length <= srcW + 15, `a lead is capped at its source's length + 15 words (${srcW} + 15)`);

expect(factCheckModelFor("front.lead") === "claude-sonnet-5" && factCheckModelFor("page4.deepDive") === "claude-sonnet-5" && factCheckModelFor("page3.stories[2]") === "claude-haiku-4-5", "long pieces are fact-checked by Sonnet 5, short items by Haiku");

// Fourth paid run: a 14,179-word transcript; a deep dive built from bare YouTube titles; a fact-check that added text.
const transcript = { ...web[0], text: Array.from({ length: 2000 }, (_, i) => `Sentence number ${i} of the long interview goes here.`).join(" ") };
const capped = textForModel(transcript);
expect(capped.split(/\s+/).length <= MAX_ITEM_WORDS + 12 && /text cut here — the full piece is [\d,]+ words/.test(capped) && /here\. \[text cut/.test(capped), `an oversized item is cut at a sentence end near ${MAX_ITEM_WORDS} words, and marked`);
expect(textForModel(web[0]) === web[0].text, "a normal-length item is untouched");

const yt = { ...web[0], id: "yt1", url: "https://example.com/yt1", source: "youtube", publication: "Google for Developers", author: "Google for Developers", title: "Understand the Gemma 4 model family", text: "" };
const titleDeep: any = structuredClone(draft);
titleDeep.page4.deepDive.sourceIds = ["w4", "yt1"];
const td = applyGuards(titleDeep, new Map<string, any>([...byId, [yt.id, yt]]), { xPage: true, lenient: true }, []);
expect(!td.missing.includes("page4.deepDive") && td.draft.page4.deepDive.sourceIds.join() === "w4" && td.actions.some((a) => a.path === "page4.deepDive" && /title-only source/.test(a.reason)), "a deep dive's title-only source is taken out; its other sources stand");
const allBare: any = structuredClone(draft);
allBare.page4.deepDive.sourceIds = ["yt1"];
const ab = applyGuards(allBare, new Map<string, any>([...byId, [yt.id, yt]]), { xPage: true, lenient: true }, []);
expect(ab.missing.includes("page4.deepDive"), "a deep dive built only on title-only items can't print — left for refill");
expect(itemForModel(yt).includes("[TITLE ONLY") && !itemForModel(web[0]).includes("TITLE ONLY"), "title-only items are marked as such in what the models see");
expect(itemForModel(web[0] as any).includes(` · ${wordCount(web[0].text)} words`), `each item shows its length in what the models see (${itemForModel(web[0] as any).split("\n")[0]})`);

const orig = { kicker: "", headline: "H", paragraphs: ["One founder said the CFO paid for herself in month one. Clean books matter."], sourceIds: ["x"] };
const longer = { ...orig, paragraphs: ["One founder said the CFO paid for herself in month one by catching a mistake that would have shown up in diligence. Clean books matter."] };
const shorter = { ...orig, paragraphs: ["Clean books matter."] };
expect(JSON.stringify(removalOnly(orig, shorter)?.paragraphs) === JSON.stringify(shorter.paragraphs), "a fact-check revision that only removes is accepted as is");
const softened = { ...orig, paragraphs: ["One founder said the CFO paid for herself. Clean books matter."] };
expect(JSON.stringify(removalOnly(orig, softened)?.paragraphs) === JSON.stringify(softened.paragraphs), "a sentence with words cut out (softened) is accepted");
expect(JSON.stringify(removalOnly(orig, longer)?.paragraphs) === JSON.stringify(["Clean books matter."]), "a revision that adds text keeps only the sentences already in the original");
expect(removalOnly(orig, { ...orig, paragraphs: ["Entirely new, much longer text that the checker wrote itself from scratch here."] }) === undefined, "a revision with nothing of the original left is rejected");

const retell: any = structuredClone(draft);
retell.page4.deepDive.sourceIds = ["w1", "w2"];
let retellThrew = false;
try {
  applyGuards(retell, byId, { xPage: true }, []);
} catch {
  retellThrew = true;
}
const retellLenient = applyGuards(retell, byId, { xPage: true, lenient: true }, []);
expect(retellThrew && retellLenient.missing.includes("page4.deepDive"), "a deep dive citing the front lead's source can't print: strict fails, lenient leaves it for refill");
// Eleventh paid run (2026-09-28): every VC-wire company was repeated as a story or brief.
const wireRep = structuredClone(draft);
wireRep.front.wire = [{ company: "Chipmaker", amount: "$4.2 billion", meta: "Quarter", note: "", sourceId: "w1" }, { company: "Lumenpath", amount: "$38M", meta: "Series B · Harbor Ventures", note: "AI document review for insurance claims.", sourceId: X("s08").id }];
wireRep.page2.stories.push(s("Lumenpath raises $38M", ["Lumenpath raised $38M."], [X("s08").id]));
wireRep.front.inBrief.push({ lead: "Lumenpath", text: "raised $38M in a Series B.", sourceId: X("s08").id });
const wr = applyGuards(wireRep, byId, { xPage: true }, []);
expect(wr.draft.front.wire.map((w: any) => w.company).join() === "Lumenpath" && wr.actions.some((a) => a.path === "front.wire[0]" && /lead story/.test(a.reason)), "a wire line whose item is a lead is dropped — the lead keeps it");
expect(!wr.draft.page2.stories.some((x: any) => x.headline === "Lumenpath raises $38M") && !wr.draft.front.inBrief.some((b: any) => b.lead === "Lumenpath") && wr.actions.filter((a) => /on the VC wire/.test(a.reason)).length === 2, "a story or brief whose item is on the VC wire is dropped — the wire keeps it");
const where = structuredClone(draft);
const hn = { id: "hn1", source: "rss", readerId: "R000", url: "https://news.ycombinator.com/item?id=1", author: "someone", publication: "Hacker News", publishedAt: "2026-09-25T10:00:00Z", title: "Pirating the Pirates", text: "" };
const hn2 = { ...hn, id: "hn2", title: "Coding Is Not Solved" };
where.page3.quickHits = [{ lead: "Pirating the Pirates", text: "On the Hacker News front page.", sourceId: "hn1" }, { lead: "Coding", text: "\"Coding Is Not Solved\" — on the Hacker News front page.", sourceId: "hn2" }];
const wh = applyGuards(where, new Map<string, any>([...byId, [hn.id, hn], [hn2.id, hn2]]), { xPage: true }, []);
expect(wh.draft.page3.quickHits.length === 1 && wh.draft.page3.quickHits[0].sourceId === "hn2" && wh.actions.some((a) => a.path === "page3.quickHits[0]" && /only where/.test(a.reason)), "a brief that only says where the item was posted is dropped; one that names the subject stays");

// Multi-source front lead (user decision, 2026-09-29): up to 4 items on the same story, used nowhere else.
const roundup = structuredClone(draft);
roundup.front.wire.push({ company: "Chipmaker", amount: "$4.2 billion", meta: "Quarter", note: "", sourceId: "w1" });
roundup.front.lead = s("Three items, one lead", ["The chipmaker reported $4.2 billion in quarterly revenue, Example News reports.", "The city opened a startup visa desk.", "Other Daily adds that an open-source database released version 1.0."], ["w1", "w2", "w3"]);
roundup.page4.deepDive.sourceIds = ["w2", "w4"]; // w2 is one of the front lead's items
const ru = applyGuards(roundup, byId, { xPage: true, lenient: true }, []);
expect(!ru.missing.includes("front.lead") && !ru.actions.some((a) => a.path === "front.lead") && ru.draft.front.lead.sourceIds.join() === "w1,w2,w3" && ru.draft.front.lead.paragraphs.length === 3, "a front lead may cite 3 items on one story, crediting outlets that are among its sources — printed as written");
expect(!ru.draft.front.anchor && ru.actions.some((a) => a.path === "front.anchor" && /already used in front\.lead/.test(a.reason)) && ru.actions.some((a) => a.path === "page3.stories[1]" && /already used in front\.lead/.test(a.reason)), "every item the front lead cites is its own: a story elsewhere citing any of them is dropped");
expect(ru.missing.includes("page4.deepDive") && ru.actions.some((a) => a.path === "page4.deepDive" && /front lead's source/.test(a.reason)), "the deep dive can't use any of the front lead's items");
expect(!ru.draft.front.wire.some((w: any) => w.company === "Chipmaker"), "a wire line whose item is one of the front lead's is dropped");
const five = structuredClone(draft);
five.front.lead = s("Five items", ["The chipmaker reported $4.2 billion in quarterly revenue."], ["w1", "w2", "w3", X("s01").id, X("s02").id]);
let fiveThrew = false;
try { applyGuards(structuredClone(five), byId, { xPage: true }, []); } catch { fiveThrew = true; }
expect(fiveThrew && applyGuards(five, byId, { xPage: true, lenient: true }, []).missing.includes("front.lead"), "a front lead citing more than 4 items can't print: strict fails, lenient leaves it for refill");
// Page 2 has first claim on X posts on an X night (sixteenth paid run).
const xShare = structuredClone(draft);
xShare.page2.stories.push(s("Solo founder's pre-seed", ["A solo founder closed a $2.1M pre-seed with 140 paying customers."], [X("s05").id])); // s05 is also front.feed[0]
const xs = applyGuards(xShare, byId, { xPage: true }, []);
expect(xs.draft.page2.stories.some((x: any) => x.sourceIds[0] === X("s05").id) && xs.actions.some((a) => a.path === "front.feed[0]" && /already used in page2\.stories/.test(a.reason)), "an X post on both page 1's feed and page 2 stays on page 2 (page 1 can refill from the web)");
const webShare = structuredClone(draft);
webShare.front.feed = [s("City visa desk", ["The city opened a startup visa desk."], ["w2"])];
webShare.front.anchor = undefined;
webShare.page2 = { ...webShare.page2, lead: s("Chip lead", ["The chipmaker reported $4.2 billion in quarterly revenue."], ["w1"]), stories: [s("Visa desk again", ["The city opened a startup visa desk."], ["w2"])] };
const ws = applyGuards(webShare, byId, { xPage: false, lenient: true }, []);
expect(ws.draft.front.feed.length === 1 && ws.actions.some((a) => a.path === "page2.stories[0]" && /already used in front\.feed/.test(a.reason)), "on a web night the order is unchanged: page 1's feed keeps a shared article");
const withX = sourceLineForItems([X("s01"), web[0]] as any);
expect(withX.label === `${X("s01").author} · Example News`, `an X post in a multi-source line is credited to its @handle, not "X" (${withX.label})`);
const line = sourceLineForItems([web[0], web[1], web[2]] as any);
expect(line.label === "Example News · Other Daily" && line.url === web[0].url, `a multi-source lead's source line lists each outlet once; the QR goes to the first item (${line.label})`);

// Shape check on the write tool's (non-strict) input.
const st = (h: string, id = "w1") => ({ kicker: "", headline: h, paragraphs: ["P."], sourceIds: [id] });
const shaped = normalizeDraft({
  front: {
    lead: st("Lead"),
    feed: JSON.stringify([st("Feed as a JSON string")]), // nested value returned as a string
    wire: [{ company: "", amount: "$1M", meta: "", note: "", sourceId: "w1" }], // no company
    stats: "not a list",
    shortVersion: { title: "T", items: ["a", 3, "b"] },
    inBrief: [{ lead: "", text: "Fine", sourceId: "w2" }, { text: "No source" }],
  },
  page2: { stories: [st("Promoted", "w2"), st("Second", "w3")], quickHits: [] }, // no lead
  page3: { lead: st("P3 lead"), stories: [{ headline: "No paragraphs", sourceIds: ["w3"] }], quickHits: [] },
  page4: { deepDive: st("Deep"), stories: [], moreThisWeek: [] },
});
expect(shaped.draft?.front.feed[0]?.headline === "Feed as a JSON string", "shape check: a nested list returned as a JSON string is recovered");
expect(shaped.draft?.front.wire.length === 0 && shaped.draft?.front.stats.length === 0, "shape check: malformed wire/stats entries are dropped");
expect(shaped.draft?.front.inBrief.length === 1 && shaped.draft?.front.shortVersion.items.join() === "a,b", "shape check: malformed brief and non-string takeaway dropped");
expect(shaped.draft?.page2.lead.headline === "Promoted" && shaped.draft?.page2.stories.length === 1, "shape check: a missing page lead is replaced by the first story");
expect(shaped.draft?.page3.stories.length === 0 && shaped.issues.some((i) => i.startsWith("page3.stories[0]")), "shape check: a story without paragraphs is dropped and reported");
expect(normalizeDraft({ front: {}, page2: {}, page3: {}, page4: {} }).draft === undefined, "shape check: no front lead / deep dive = no draft (stage fails, fallback)");
// Seventeenth paid run: page 3 came back as a JSON string with the outer object's comma stuck on the end — twice.
const p3json = JSON.stringify({ lead: st("P3 lead"), stories: [st("S1", "w2")], quickHits: [] });
const trailing = normalizeDraft({ front: { lead: st("Lead") }, page2: { lead: st("P2", "w2") }, page3: `${p3json},`, page4: { deepDive: st("Deep") } });
expect(trailing.draft?.page3.lead.headline === "P3 lead" && trailing.draft.page3.stories.length === 1, "a section returned as a JSON string with trailing junk (\"},\") is still read");
const broken = normalizeDraft({ front: { lead: st("Lead") }, page2: { lead: st("P2", "w2") }, page3: '{"lead":{"headline":"cut off', page4: { deepDive: st("Deep") } });
expect(!broken.draft && broken.issues.some((i) => /^page3: a string that doesn't read as an object/.test(i)), "a section string that can't be read is reported as such (not as 'no usable lead')");
const noLead = normalizeDraft({ front: { feed: [], wire: [] }, page2: {}, page3: {}, page4: {} });
expect(noLead.issues.some((i) => i === "front.lead: required (front missing — has: feed, wire)"), "shape check: a missing front lead says what the front did hold");

// Strict reading of the raw tool JSON (eighth paid run, 2026-09-28: the front lead vanished silently).
const twice = '{"front":{"lead":{"headline":"H"}},"page2":{"lead":{}},"front":{"feed":[{"a":1,"a":2}]}}';
const probs = jsonProblems(twice);
expect(probs.length === 2 && probs[0].startsWith('"front" is written twice') && probs[1].startsWith('"front.feed[0].a" is written twice'), `raw JSON: keys written twice are named with their path (${probs.join(" | ")})`);
expect(jsonProblems('{"a":"x, \\"y\\": {","b":[{"c":1},{"c":2}]}').length === 0, "raw JSON: clean JSON (commas, braces and escaped quotes inside strings, same key in sibling objects) has no problems");
expect(jsonProblems('{"a":"say "hi""}')[0]?.startsWith("tool JSON is not valid"), "raw JSON: invalid JSON is reported");

// List fact-check verdicts (twelfth paid run: an all-but-empty Haiku answer dropped all 11 "More from this week" briefs).
const empty = listVerdicts(3, [[]]);
expect(empty.supported.every(Boolean) && empty.unchecked.join() === "0,1,2", "list check: items with no verdict are kept and reported as unchecked, not dropped");
const lvRetry = listVerdicts(3, [[{ index: 0, supported: false }], [{ index: 0, supported: true }, { index: 1, supported: false }, { index: 2, supported: true }]]);
expect(lvRetry.supported.join() === "true,false,true" && lvRetry.unchecked.length === 0, "list check: the retry's verdicts complete (and override) the first answer's");
const odd = listVerdicts(2, [[{ index: 5, supported: false }, { index: -1, supported: false }, { index: 1, supported: false }]]);
expect(odd.supported.join() === "true,false" && odd.unchecked.join() === "0", "list check: verdicts for indexes outside the list are ignored");

// One more writer call when its output is unusable (user decision, 2026-09-28).
const attempts: string[] = [];
const retried: string[] = [];
const flaky = async (stage: string) => {
  attempts.push(stage);
  if (stage === "write") throw new UnusableWriteError("write: front.lead: required", []);
  return "paper";
};
const got = await writeWithRetry(flaky, (e) => retried.push(e.message));
expect(got === "paper" && attempts.join() === "write,write-retry" && retried.length === 1, "retry: an unusable output gets exactly one more call, labelled write-retry");
let secondThrew = false;
await writeWithRetry(async () => { throw new UnusableWriteError("bad", []); }, () => {}).catch((e) => (secondThrew = e instanceof UnusableWriteError));
expect(secondThrew, "retry: a second unusable output fails the stage (fallback edition)");
let refusalCalls = 0;
await writeWithRetry(async () => { refusalCalls++; throw new EditorialStageError("write: the model refused", []); }, () => {}).catch(() => {});
expect(refusalCalls === 1, "retry: a refusal or other error is not retried");

// Section-first repair (the 17th and 20th paid runs each lost the paper to ONE broken section).
{
  const okStory = { kicker: "K", headline: "H", paragraphs: ["P."], sourceIds: ["a1"] };
  const okFront = { lead: okStory, feed: [], wire: [], stats: [], anchor: okStory, shortVersion: { title: "", items: [] }, inBrief: [] };
  const okPage = { lead: okStory, stories: [], quickHits: [] };
  const okBack = { deepDive: okStory, stories: [], moreThisWeek: [] };
  // The 20th run's shape: a section written as a string whose JSON is broken inside
  // (a story closed, then the next story's keys with no new "{").
  const brokenFront = '{"lead": {"kicker": "AI", "headline": "A", "paragraphs": ["x"], "sourceIds": ["a1"]}, "feed": [{"headline": "B", "paragraphs": ["y"], "sourceIds": ["b1"]}, "kicker": "Chips", "headline": "C"}]}';
  const b1 = brokenSections({ front: brokenFront, page2: okPage, page3: okPage, page4: okBack });
  expect(b1?.broken.join() === "front", "repair: a section written as broken text is found — only that one");
  // The 17th run's shape: a complete object in a string with a stray trailing comma — readable, so not broken.
  const trailing = JSON.stringify(okPage) + ",";
  expect(brokenSections({ front: okFront, page2: okPage, page3: trailing, page4: okBack }) === undefined, "repair: a section string that still reads as an object isn't broken (nothing to repair)");
  expect(brokenSections({ front: okFront, page2: okPage, page3: { stories: [] }, page4: { stories: [] } })?.broken.join() === "page3,page4", "repair: a page with no usable lead or stories, and a back page with no deep dive, are both found");
  expect(brokenSections("not an object") === undefined && brokenSections({ front: "x", page2: "x", page3: "x", page4: "x" }) === undefined, "repair: nothing to keep (not an object, or every section broken) — the whole paper is written again");

  const failWith = (input: unknown) => new UnusableWriteError("write: page3: a string that doesn't read as an object", [], { writeInput: input });
  const calls: string[] = [];
  let repairedWith: SectionKey[] = [];
  const got = await writeWithRepair(
    async (stage) => { calls.push(stage); throw failWith({ front: okFront, page2: okPage, page3: "{broken", page4: okBack }); },
    async (_e, broken) => { repairedWith = broken; return "repaired"; },
    { onProblem: () => calls.push("problem") }
  );
  expect(got === "repaired" && repairedWith.join() === "page3" && calls.join() === "write,problem", "repair: only the broken section is rewritten — the whole paper isn't written again");
  calls.length = 0;
  const got2 = await writeWithRepair(
    async (stage) => { calls.push(stage); if (stage === "write") throw failWith({ front: okFront, page2: okPage, page3: "{broken", page4: okBack }); return "full retry"; },
    async () => { throw new Error("the rewrite failed too"); },
    { onProblem: () => {}, onRepairFailed: () => calls.push("repair-failed") }
  );
  expect(got2 === "full retry" && calls.join() === "write,repair-failed,write-retry", "repair: if the rewrite fails, the whole paper is written once more (the last resort)");
  calls.length = 0;
  let repairCalled = false;
  const got3 = await writeWithRepair(
    async (stage) => { calls.push(stage); if (stage === "write") throw failWith(undefined); return "full retry"; },
    async () => { repairCalled = true; return "no"; },
    { onProblem: () => {} }
  );
  expect(got3 === "full retry" && !repairCalled, "repair: output that can't be split into sections goes straight to the full retry");
  let refusalRuns = 0;
  await writeWithRepair(async () => { refusalRuns++; throw new EditorialStageError("write: the model refused", []); }, async () => "no", { onProblem: () => {} }).catch(() => {});
  expect(refusalRuns === 1, "repair: a refusal is neither repaired nor retried");
}

// One story, once (twenty-fifth paid run, 2026-10-02: 3-4 stories per paper
// printed twice — a story and, from another outlet, the same news as a headline).
{
  const outlet = (id: string, publication: string, title: string, text: string) => ({ id, source: "rss", readerId: "R000", url: `https://example.com/${id}`, author: "", publication, publishedAt: "2026-09-25T10:00:00Z", title, text });
  const ar1 = outlet("ar1", "The Verge", "Google releases Gemini 4 Argon, its most powerful model yet", "Google released Gemini 4 Argon, which it calls its most powerful model, trained for knowledge work and coding.");
  const ar2 = outlet("ar2", "Engadget", "Google's first Gemini 4 model is called Argon", "Gemini 4 Argon is trained for knowledge work, cybersecurity defense and creative writing.");
  const ar3 = outlet("ar3", "Wired", "Gemini 4 Argon arrives for coding work", "Argon, the first Gemini 4 model, is aimed at coding.");
  const bose = outlet("bose", "Engadget", "Bose's first wired earbuds since 2015 add noise cancellation", "Bose launched wired earbuds with noise cancellation, its first wired pair since 2015.");
  const withArgon = new Map<string, any>([...byId, ...[ar1, ar2, ar3, bose].map((i) => [i.id, i] as [string, any])]);

  const twice: any = structuredClone(draft);
  twice.page3.stories.push(s("Google ships Gemini 4 Argon", ["Google released Gemini 4 Argon, which it calls its most powerful model."], ["ar1"]));
  twice.page3.quickHits = [
    { lead: "Gemini 4 Argon", text: "Trained for knowledge work, cybersecurity defense and creative writing.", sourceId: "ar2" },
    { lead: "Bose", text: "Its first wired earbuds since 2015, now with noise cancellation.", sourceId: "bose" },
    { lead: "Argon", text: "The first Gemini 4 model is aimed at coding.", sourceId: "ar3" },
  ];
  twice.page3.quote = { quote: "which it calls its most powerful model", sourceId: "ar1" };
  const tw = applyGuards(twice, withArgon, { xPage: true }, []);
  const left = tw.draft.page3.quickHits.map((b: any) => b.sourceId).join();
  expect(tw.draft.page3.stories.some((x: any) => x.sourceIds[0] === "ar1") && left === "bose", `the same story from other outlets is dropped from the headlines — the story keeps it, a different story stays (left: ${left})`);
  expect(tw.actions.some((a) => a.path === "page3.quickHits[0]" && /same story as page3\.stories\[\d+\] \(.*argon/.test(a.reason)) && tw.actions.some((a) => a.path === "page3.quickHits[2]" && /same story as page3\.stories\[\d+\]/.test(a.reason)), "the guard log names the slot that keeps the story and the words they share; a third copy is matched to the story, not to a dropped copy");
  expect(tw.draft.page3.quote?.sourceId === "ar1", "a quote may still come from the story's own source");

  const leadTwice: any = structuredClone(draft);
  leadTwice.front.lead = s("Google ships Gemini 4 Argon", ["Google released Gemini 4 Argon, which it calls its most powerful model."], ["ar1"]);
  leadTwice.page3.lead = s("Gemini 4 Argon is out", ["Gemini 4 Argon is trained for knowledge work, cybersecurity defense and creative writing."], ["ar2"]);
  const lt = applyGuards(leadTwice, withArgon, { xPage: true }, []);
  expect(lt.draft.front.lead.sourceIds[0] === "ar1" && lt.draft.page3.lead.sourceIds[0] !== "ar2" && lt.actions.some((a) => a.path === "page3.lead" && /same story as front\.lead/.test(a.reason)), "a page lead retelling the front lead's story is replaced by the page's first story");
}

// Unused headlines fill short lists: page 3's quick hits first (twenty-fifth
// run: page 3 ~190mm short), then page 4's "More this week" (nineteenth run: 65mm short).
{
  const it = (id: string, title: string, source: "rss" | "x" = "rss"): SourceItem => ({ id, source, readerId: "R000", url: `https://n.test/${id}`, author: "A", publication: "Outlet", publishedAt: "2026-10-01T00:00:00Z", title, text: "t" });
  const printedItem = it("p1", "Amazon unveils a thinner Fire TV Stick 4K");
  const pool = [
    printedItem,
    it("dup", "Amazon's thinner Fire TV Stick 4K arrives with a new remote"),
    it("wire", "EliseAI raises $350M as its valuation doubles"),
    it("askhn", "Ask HN: Who is hiring? (October 2026)"),
    { ...it("ad", "Redefining enterprise intelligence with autonomous AI"), author: "MIT Technology Review Insights" },
    { ...it("ad2", "Build the right AI factory for your needs"), text: "Build the right AI factory for your needs SPONSORED FEATURE: HPE and NVIDIA help organizations." },
    it("ok1", "Tinder adds group hangouts as an alternative to one-on-one dates"),
    it("xpost", "An X post that should never be a headline here", "x"),
    it("short", "Too short"),
    it("ok2", "NRC issues first US construction permit for the BWRX-300 reactor"),
    it("ok3", "Valve delays the Steam Frame headset to next spring"),
  ];
  const byIdTop = new Map(pool.map((i) => [i.id, i]));
  const blank = (page3Hits: number) =>
    ({
      front: { variant: "classic", masthead: {}, stats: [], lead: { headline: "Fire TV Stick 4K drops the power brick", paragraphs: ["p"], sourceIds: ["p1"] }, feed: [], wire: [{ company: "EliseAI", meta: "", note: "", sourceIds: ["w0"] }], inBrief: [], footer: { left: "" } },
      page2: { label: "", lead: { headline: "L2", paragraphs: [] }, stories: [], quickHits: [] },
      page3: { label: "", lead: { headline: "L3", paragraphs: [] }, stories: [], quickHits: Array.from({ length: page3Hits }, (_, n) => ({ lead: "", text: `Hit ${n}`, sourceIds: [`h${n}`] })) },
      page4: { deepDive: { headline: "Deep", paragraphs: [] }, worthWatching: [], stories: [], moreThisWeek: [], feedback: { headline: "", text: "" }, colophon: "" },
    }) as unknown as Paper;
  const short = blank(7); // the list stops at 10 (2026-10-25; it was 20)
  const added = topUpHeadlines(short, pool, byIdTop);
  const ids = (list: { sourceIds?: string[] }[]) => list.map((b) => b.sourceIds![0]).filter((id) => !id.startsWith("h")).join();
  expect(added.page3 === 3 && ids(short.page3.quickHits) === "ok1,ok2,ok3" && added.page4 === 0, `page 3's quick hits are topped up first, to 10 — not a headline already printed, not the same story from another outlet, not a VC Wire company, not an X post, not a stub, not a job thread, not an advert (added ${ids(short.page3.quickHits)})`);
  const full = blank(10);
  const more = topUpHeadlines(full, pool, byIdTop);
  expect(more.page3 === 0 && ids(full.page4.moreThisWeek) === "ok1,ok2,ok3", "a full page 3 leaves the unused headlines to page 4's More this week");
  expect(short.page3.quickHits[7].text === "Tinder adds group hangouts as an alternative to one-on-one dates" && short.page3.quickHits[7].lead === "", "the headline is printed word for word (nothing written, nothing to fact-check)");
}


// ---- One owner per story, the deep dive included (2026-10-26, Status item 68) ----
// R000/R100 printed page leads and cards retelling the deep dive, which the guards used to exempt.
const sid = (m: Record<string, string>) => new Map<string, any>([...byId].map(([id, it]) => [id, { ...it, storyId: m[id] ?? `s:${id}` }]));
const own: any = structuredClone(draft);
own.page3.stories.push(s("Robot fleet grows", ["A robotics startup said its warehouse fleet grew to 300 robots this year."], ["w4"]));
const ow = applyGuards(own, byId, { xPage: true }, []);
expect(!ow.draft.page3.stories.some((x: any) => x.headline === "Robot fleet grows") && ow.actions.some((a) => /already used in page4\.deepDive/.test(a.reason)), "a card citing one of the deep dive's items is dropped — the deep dive keeps it");
expect(ow.draft.page4.deepDive.sourceIds.join() === "w4,w5", "…and the deep dive keeps all its items");

// Another outlet's copy of a deep-dive story (same story id, different item and words).
const copyItem = { id: "w6", source: "rss", readerId: "R000", url: "https://other.example/w6", author: "Lee", publication: "Third Post", publishedAt: "2026-09-25T15:00:00Z", title: "Automation spreads through distribution centres", text: "A robotics company now runs 300 robots across its sites, the company said. It plans to hire 45 engineers." };
const withCopy = sid({ w4: "s:robots", w6: "s:robots" });
withCopy.set("w6", { ...copyItem, storyId: "s:robots" });
const pl: any = structuredClone(draft);
pl.page3.lead = s("Automation spreads", ["A robotics company now runs 300 robots across its sites, the company said."], ["w6"]);
pl.page3.stories = [s("Database hits 1.0", ["An open-source database released version 1.0 after four years, with 120 contributors."], ["w3"])];
pl.front.inBrief = pl.front.inBrief.filter((b: any) => b.sourceId !== "w3");
const plr = applyGuards(pl, withCopy, { xPage: true }, []);
expect(plr.draft.page3.lead.headline === "Database hits 1.0" && plr.actions.some((a) => a.path === "page3.lead" && /page4\.deepDive/.test(a.reason)), "a page lead retelling the deep dive (same story id, another outlet) is replaced by the page's first story");

// Strict pass, nothing to replace it: the lead keeps its story, the deep dive gives up the item.
const lone: any = structuredClone(pl);
lone.page3.stories = [];
const lo = applyGuards(lone, withCopy, { xPage: true }, []);
expect(lo.draft.page3.lead.sourceIds.join() === "w6" && lo.draft.page4.deepDive.sourceIds.join() === "w5" && lo.actions.some((a) => a.path === "page4.deepDive" && /taken out: page3\.lead/.test(a.reason)), "strict, nothing can replace a page lead the deep dive blocks: the lead stays and the deep dive gives up that story (no fallback over a repeat)");
const loLenient = applyGuards(lone, withCopy, { xPage: true, lenient: true }, []);
expect(loLenient.missing.includes("page3.lead"), "…while the lenient pass leaves that lead for refill instead");

// A deep-dive item telling the front lead's story from another outlet is taken out; the rest stands.
const fl = sid({ w1: "s:chip", w5: "s:chip" });
const fld = applyGuards(draft, fl, { xPage: true, lenient: true }, []);
expect(fld.draft.page4.deepDive.sourceIds.join() === "w4" && fld.actions.some((a) => a.path === "page4.deepDive" && /front lead's story/.test(a.reason)) && !fld.missing.includes("page4.deepDive"), "a deep-dive item of the front lead's story (same story id) is taken out of the deep dive; its other items stand");
const flAll = sid({ w1: "s:chip", w4: "s:chip", w5: "s:chip" });
const fla = applyGuards(draft, flAll, { xPage: true, lenient: true }, []);
expect(fla.missing.includes("page4.deepDive"), "a deep dive that only retells the front lead's story is left for refill");

// A one-liner sharing a story id with a card, with no words in common, is a repeat.
const brief: any = structuredClone(draft);
brief.page2.quickHits.push({ lead: "", text: "Shipments of the new accelerator begin next month.", sourceId: X("s05").id });
const bm = sid({ [X("s05").id]: "s:chip", w1: "s:chip" });
const br = applyGuards(brief, bm, { xPage: true }, []);
expect(!br.draft.page2.quickHits.some((b: any) => b.text.startsWith("Shipments")) && br.actions.some((a) => /tells the same story as front\.lead \(story s:chip\)/.test(a.reason)), "a one-liner whose item shares the front lead's story id is dropped, even with no words in common");

// "Apple Apple teased…" (R000, 2026-10-26): a run-in the line already starts with.
const dup: any = structuredClone(draft);
dup.page3.quickHits = [{ lead: "Database", text: "Database 1.0 shipped after four years.", sourceId: "w3" }];
dup.front.inBrief = dup.front.inBrief.filter((b: any) => b.sourceId !== "w3");
dup.page3.stories = dup.page3.stories.filter((x: any) => !x.sourceIds.includes("w3"));
const du = applyGuards(dup, byId, { xPage: true, lenient: true }, []);
expect(du.draft.page3.quickHits[0]?.lead === "" && du.actions.some((a) => /repeats the line's first words/.test(a.reason)), "a brief's run-in that its text already starts with is removed");
expect(runInRepeatsText("Anthropic", "Anthropic's charter drew attention.") && !runInRepeatsText("Apple", "Applebee's opened a store.") && !runInRepeatsText("Arc", "The Browser Company sunsets Arc."), "runInRepeatsText: a whole word or possessive only");

console.log(failures ? `\n${failures} guard test(s) FAILED` : "\nall guard tests passed");
if (failures) process.exitCode = 1;
