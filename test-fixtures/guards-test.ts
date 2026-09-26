// Regression test for the AI stage's code-level guards (src/editorial/v2/guards.ts):
// a hand-built "AI draft" full of deliberate violations, with hard assertions
// that each one is caught and that correctly-sourced content survives.
// Free — no API calls. Run: npm run test:guards
import { sampleXForReader } from "../src/ingest/sampleX.js";
import { applyGuards } from "../src/editorial/v2/guards.js";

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
    inBrief: [{ lead: "Quillstack", text: "raised $9.5M at a $60M valuation.", sourceId: X("s10").id }],
    adQuote: { quote: "The best growth channel right now is just being annoying and useful", sourceId: X("s02").id },
  },
  page2: {
    lead: s("Build logs are becoming job descriptions", ["A four-person team said its last two engineers applied before any job was posted. Both had followed the team's build log for months.", "यह हिंदी वाक्य है। The founder said they'd never write a normal job description again."], [X("s01").id]),
    stories: [
      s("Web story on the X page", ["The city opened a visa desk."], ["w2"]),
      s("Cold outreach benchmarks", ["Median reply rate was 8%; the top quartile beat 20%.", "Teams that dropped the pitch did best.", "This is a padded sentence that goes on and on about outreach strategy in general terms without adding anything the source said.", "Another padded sentence continues to elaborate on the broader implications for sales teams everywhere in the industry.", "A third padded sentence speculates about the future of outbound in the coming years across many markets.", "A fourth padded sentence repeats the general idea yet again for good measure and length."], [X("s04").id]),
    ],
    quote: { quote: "The best growth channel is being annoying and useful", sourceId: X("s02").id },
    quickHits: [{ lead: "", text: "Relay made multi-file refactors generally available", sourceId: X("s15").id }],
  },
  page3: { lead: s("Visa desk opens", ["The city opened a startup visa desk that processes founder applications in 30 days."], ["w2"]), stories: [s("Chip demand from data centres", ["Its CEO said demand from data centres drove the growth."], ["w1"]), s("Database hits 1.0", ["An open-source database released version 1.0 after four years, with 120 contributors."], ["w3"])], quickHits: [] },
  page4: { deepDive: s("Deep dive", ["The chipmaker reported $4.2 billion in revenue. The city expects 400 visa applications."], ["w1", "w2"]), stories: [], moreThisWeek: [], funFact: { text: "400 applications are expected.", sourceId: "w2" } },
};
const { draft: out, actions } = applyGuards(draft, byId, { xPage: true }, []);
const has = (path: string, reason: RegExp) => actions.some((a) => a.path === path && reason.test(a.reason));
const text = (st: any) => st.paragraphs.join(" ");

expect(!text(out.front.lead).includes("25%") && has("front.lead", /not in the source: 25/), "invented figure in a lead sentence is removed (incl. a figure that only appears in the source's date)");
expect(text(out.front.lead).includes("$4.2 billion"), "supported figures in the lead survive");
expect(has("front.feed[1]", /already used/), "a source reused in another slot is dropped");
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

console.log(failures ? `\n${failures} guard test(s) FAILED` : "\nall guard tests passed");
if (failures) process.exitCode = 1;
