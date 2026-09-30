// Tests for the picture desk (src/editorial/v2/pictures.ts): reading the web
// search answer, the free photo sources, the picture editor's answer, and
// the desk end to end with its outside calls replaced — no API calls, no
// network. Run: npm run test:pictures
import type Anthropic from "@anthropic-ai/sdk";
import type { SourceItem } from "../src/types/index.js";
import type { Paper, StoryBlock } from "../src/render/v2/types.js";
import type { LayoutEngine } from "../src/render/v2/render.js";
import type { PrintImage, PictureSlot } from "../src/lib/images.js";
import { pictureSlots } from "../src/lib/images.js";
import { choicesFrom, leadsFrom, parseCommons, parsePexels, parsePixabay, pictureDesk, type Candidate, type DeskDeps } from "../src/editorial/v2/pictures.js";
import { costForCall } from "../src/lib/usage.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

// --- The search answer ---
const searchResult = (urls: string[]) => ({ type: "web_search_tool_result", tool_use_id: "s1", content: urls.map((url) => ({ type: "web_search_result", url, title: `T ${url}`, encrypted_content: "x", page_age: null })) });
const report = (input: object) => ({ type: "tool_use", id: "t1", name: "report_leads", input });
const blocks = [searchResult(["https://reuters.com/a", "https://www.theverge.com/story", "https://ft.com/b"]), report({ articles: ["https://reuters.com/a", "https://invented.example/c", "https://theverge.com/story/"], subject: "Jensen Huang", topic: "data centre" })] as unknown as Anthropic.ContentBlock[];
const leads = leadsFrom(blocks, ["https://www.theverge.com/story"]);
expect(leads.articles.map((a) => a.url).join() === "https://reuters.com/a", "only links that came back from a real search are used — an invented link and the story's own link are dropped");
expect(leads.subject === "Jensen Huang" && leads.topic === "data centre" && leads.articles[0].title === "T https://reuters.com/a", "the subject and topic are kept, with each article's title from the search");
const noReport = leadsFrom([searchResult(["https://a.test/1", "https://b.test/2", "https://c.test/3", "https://d.test/4"])] as unknown as Anthropic.ContentBlock[], []);
expect(noReport.articles.length === 3 && noReport.subject === "" && noReport.topic === "", "no report: the first three search results, and no subject or topic");

// --- Wikimedia Commons ---
const page = (index: number, title: string, licence: string, mime = "image/jpeg") => ({
  index,
  title,
  imageinfo: [{ thumburl: `https://upload.wikimedia.org/${index}.jpg`, thumbwidth: 1280, thumbheight: 853, mime, extmetadata: { LicenseShortName: { value: licence }, Artist: { value: '<a href="x">Jane Doe</a>' }, ImageDescription: { value: "<p>Jensen Huang at <b>Computex</b></p>" } } }],
});
const commonsJson = { query: { pages: { a: page(2, "File:Jensen Huang 2024.jpg", "CC BY-SA 4.0"), b: page(1, "File:Huang NC.jpg", "CC BY-NC 2.0"), c: page(3, "File:Logo.svg", "CC0", "image/svg+xml"), d: page(0, "File:Old photo.jpg", "Public domain") } } };
const commons = parseCommons(commonsJson);
expect(commons.map((c) => c.url).join() === "https://upload.wikimedia.org/0.jpg,https://upload.wikimedia.org/2.jpg", "Commons: public domain and CC BY-SA kept (in search order); non-commercial and SVG left out");
expect(commons[1].credit === "Jane Doe / CC BY-SA 4.0, Wikimedia Commons" && commons[1].context === 'file "Jensen Huang 2024": Jensen Huang at Computex', "credited with the author and licence; its file name and description say what it shows");

// --- Pexels ---
const pex = parsePexels({ photos: [{ width: 4000, height: 2667, photographer: "Ana Lee", alt: "Rows of servers", src: { large2x: "https://images.pexels.com/1.jpg", large: "https://images.pexels.com/1s.jpg" } }, { width: 10, height: 10 }] });
expect(pex.length === 1 && pex[0].url === "https://images.pexels.com/1.jpg" && pex[0].credit === "Ana Lee / Pexels" && pex[0].context === "stock photo: Rows of servers", "Pexels: the large picture, credited to the photographer, marked as stock");

// --- Pixabay (Pexels paused new API keys, 2026-09-30) ---
const pix = parsePixabay({ hits: [{ largeImageURL: "https://pixabay.com/get/abc_1280.jpg", imageWidth: 5000, imageHeight: 3333, user: "sam_k", tags: "server, data center, rack" }, { imageWidth: 10 }] });
expect(pix.length === 1 && pix[0].url === "https://pixabay.com/get/abc_1280.jpg" && pix[0].width === 1280 && pix[0].height === 853, "Pixabay: the 1280px picture (open to every API key), its size scaled to match");
expect(pix[0].credit === "sam_k / Pixabay" && pix[0].context === "stock photo: server, data center, rack", "credited to the contributor and Pixabay, marked as stock, its tags as the description");

// --- The picture editor's answer ---
const cand = (id: string): Candidate => ({ id, kind: "own", img: pic(id), context: "" });
const cands = new Map([["front-lead", [cand("front-lead:a"), cand("front-lead:b")]], ["anchor", [cand("anchor:a")]], ["feed-1", [cand("feed-1:a")]]]);
const ch = choicesFrom({ choices: [{ slot: "front-lead", candidate: "front-lead:b", reason: "clear news photo" }, { slot: "anchor", candidate: "feed-1:a", reason: "wrong slot" }] }, cands);
expect(ch.find((c) => c.slot === "front-lead")?.candidate === "front-lead:b", "a valid choice is kept");
expect(ch.find((c) => c.slot === "anchor")?.candidate === undefined, "a candidate from another slot is refused (no picture)");
expect(ch.find((c) => c.slot === "feed-1")?.candidate === undefined && /no answer/.test(ch.find((c) => c.slot === "feed-1")!.reason), "a slot the editor skipped gets no picture, and says why");

// The nineteenth run: page-2 answers approved pictures in their reasons but placed none (the id didn't match).
const c4 = new Map([["p2-story-2", [cand("p2-story-2:a"), cand("p2-story-2:b")]], ["p2-story-5", [cand("p2-story-5:a")]], ["p2-story-3", [cand("p2-story-3:a")]], ["p2-story-4", [cand("p2-story-4:a")]]]);
const loose = choicesFrom({ choices: [
  { slot: "p2-story-2", candidate: "Candidate p2-story-2:b (own source)", reason: "relevant and clear" },
  { slot: "p2-story-5", candidate: "a", reason: "named in its source" },
  { slot: "p2-story-3", candidate: "none — text-heavy", reason: "a title card" },
  { slot: "p2-story-4", candidate: "the second one", reason: "?" },
] }, c4);
const pick = (s: string) => loose.find((c) => c.slot === s)!;
expect(pick("p2-story-2").candidate === "p2-story-2:b", "an id inside longer text is read");
expect(pick("p2-story-5").candidate === "p2-story-5:a", "a bare letter is read as that slot's candidate");
expect(pick("p2-story-3").candidate === undefined && pick("p2-story-3").raw === undefined, '"none" with an explanation is none (and not flagged)');
expect(pick("p2-story-4").candidate === undefined && pick("p2-story-4").raw === "the second one", "anything else is no picture, and what the editor wrote is kept for diagnosis");
expect(choicesFrom({ choices: [{ slot: "p2-story-2", candidate: "p2-story-2:ab", reason: "" }] }, c4)[0].candidate === undefined, "a longer id isn't mistaken for a shorter one");

// --- Cost: web searches are billed per search ---
expect(Math.abs(costForCall({ stage: "s", model: "claude-haiku-4-5", inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, webSearches: 3 }) - 0.03) < 1e-9, "each web search adds $0.01 to the call's cost");

// --- The desk end to end, outside calls replaced ---
function pic(id: string, width = 1200): PrintImage {
  let h = [...id].reduce((s, c) => Math.imul(s ^ c.charCodeAt(0), 16777619), 2166136261);
  const fingerprint = Array.from({ length: 64 }, (_, i) => ((h = Math.imul(h ^ (i + 1), 16777619)) >>> 15) & 1).join("");
  return { src: `data:image/jpeg;base64,${id}`, width, height: Math.round(width * 0.56), credit: `Credit ${id}`, sourceUrl: `https://img.test/${id}.jpg`, fingerprint };
}
const item = (id: string): SourceItem => ({ id, source: "rss", readerId: "R000", url: `https://news.test/${id}`, author: "A", publication: "Outlet", publishedAt: "2026-10-01T00:00:00Z", title: `Title ${id}`, text: "word ".repeat(40) });
const st = (headline: string, ids: string[]): StoryBlock => ({ headline, paragraphs: ["A story long enough to be worth a picture, with more than twelve words in it."], sourceIds: ids });
const paper = (): Paper => ({
  front: { variant: "classic", masthead: { title: "", tagline: "", editionLabel: "", readerName: "", sourceCount: 0, volume: "", dateLabel: "", slogan: "" }, stats: [], lead: st("Lead", ["lead"]), feed: [st("F1", ["f1"]), st("F2", ["f2"])], wire: [], anchor: st("Anchor", ["anc"]), inBrief: [], footer: { left: "" } },
  page2: { label: "", lead: st("P2 lead", ["p2l"]), stories: [st("S1", ["s1"]), st("S2", ["s2"]), st("S3", ["s3"]), st("S4", ["s4"])], quickHits: [] },
  page3: { label: "", lead: st("P3 lead", ["p3l"]), stories: [], quickHits: [] },
  page4: { deepDive: st("Deep", ["deep"]), worthWatching: [], stories: [], moreThisWeek: [], feedback: { headline: "", text: "" }, colophon: "" },
});
const ids = ["lead", "f1", "f2", "anc", "p2l", "s1", "s2", "s3", "s4", "p3l", "deep"];
const byId = new Map(ids.map((id) => [id, item(id)]));
// Own pictures: the lead, the anchor, all four page-2 stories and the deep dive. None for f1, f2, p2l, p3l.
const own = new Map(["lead", "anc", "s1", "s2", "s3", "s4", "deep"].map((id) => [id, pic(id)]));
const searched: string[] = [];
const judged: string[] = [];
const deps = (judge: DeskDeps["judgePage"]): DeskDeps => ({
  findLeads: async (slot: PictureSlot) => {
    searched.push(slot.key);
    return { leads: { articles: [{ url: `https://other.test/${slot.key}`, title: `Coverage of ${slot.story.headline}` }], subject: slot.key === "p3-lead" ? "Some Person" : "", topic: "" }, usage: { stage: `pictures:search:${slot.key}`, model: "claude-haiku-4-5", inputTokens: 1000, outputTokens: 100, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, webSearches: 1 } };
  },
  judgePage: judge,
  articleImage: async (url) => `${url}/og.jpg`,
  prepare: async (url) => pic(url.replace(/\W+/g, "-")),
  commons: async () => [{ url: "https://upload.wikimedia.org/p.jpg", width: 1280, height: 853, credit: "Jane / CC BY 4.0, Wikimedia Commons", context: 'file "Some Person 2024"' }],
  stock: async () => [],
});
// The editor: approves the first candidate everywhere, except "none" for feed-2 and the page-2 lead.
const approveFirst: DeskDeps["judgePage"] = async (page, slots, candidates) => {
  judged.push(page);
  const choices = slots.map((s) => ({ slot: s.key, candidate: ["feed-2", "p2-lead"].includes(s.key) ? undefined : candidates.get(s.key)![0]?.id, reason: "test" }));
  return { choices, usage: { stage: `pictures:judge:${page}`, model: "claude-sonnet-5-5", inputTokens: 5000, outputTokens: 300, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 } };
};
const engine = {} as LayoutEngine;
const p1 = paper();
const r1 = await pictureDesk(p1, byId, own, engine, deps(approveFirst));
const srcOf = (s: StoryBlock | undefined) => s?.image?.sourceUrl ?? "";
expect(searched.sort().join() === "deep-dive,feed-1,feed-2,front-lead,p2-lead,p3-lead", "searched where the story's own pictures fall short: slots with none, and big slots with fewer than two");
expect(!searched.includes("anchor") && !searched.includes("p2-story-1"), "a small slot with its own picture isn't searched (no search bill)");
expect(srcOf(p1.front.lead) === "https://img.test/lead.jpg" && srcOf(p1.front.feed[0]).includes("other-test-feed-1"), "the editor's choices are placed: the lead's own picture, another outlet's picture for a feed story");
expect(p1.front.feed[1].image === undefined && p1.page2.lead.image === undefined, "\"none\" means no picture, even when candidates exist");
expect(p1.page2.stories.filter((s) => s.image).length === 4, "every approved page-2 story gets its picture (user decision, 2026-10-01: at least 15 of 20 stories)");
expect(p1.page3.lead.image !== undefined && judged.sort().join() === "1,2,3,4", "one editor call per page");
expect(r1.usage.filter((u) => u.stage.startsWith("pictures:search")).length === 6 && r1.usage.filter((u) => u.stage.startsWith("pictures:judge")).length === 4, "every call's usage is reported (6 searches, 4 editor calls)");
console.log("    placed:", r1.placed.join(" · "));
expect(r1.audit.some((a) => a.action === "none" && a.slot === "feed-2" && a.reason === "test") && r1.placed.length === 9, "the audit records each decision and its reason; 9 pictures placed (lead, feed 1, anchor, four page-2 stories, page-3 lead, deep dive)");

// A page whose editor call fails keeps its stories' own pictures (never an unchecked found one).
const failPage2: DeskDeps["judgePage"] = async (page, slots, candidates) => {
  if (page === "2") throw new Error("boom");
  return approveFirst(page, slots, candidates);
};
const p2 = paper();
const r2 = await pictureDesk(p2, byId, own, engine, deps(failPage2));
expect(p2.page2.lead.image === undefined && p2.page2.stories.filter((s) => s.image).every((s) => s.image!.sourceUrl.startsWith("https://img.test/")), "a failed page: only its stories' own pictures (the lead's found picture isn't used unchecked)");
expect(r2.audit.some((a) => a.action === "judge-failed" && a.page === "2"), "the failure is recorded");

// Round 2 (the nineteenth run's anchor printed a bare Google logo it never looked past):
// a pick the editor flags as weak — or "none" on an unsearched slot — gets a search and a second look.
searched.length = 0;
const rounds: string[] = [];
const flagAnchor: DeskDeps["judgePage"] = async (page, slots, candidates) => {
  rounds.push(`${page}:${slots.map((s) => s.key).join("+")}`);
  const choices = slots.map((s) => {
    const list = candidates.get(s.key)!;
    if (s.key === "anchor") {
      const found = list.find((c) => c.kind !== "own"); // second look: the found photo
      return found ? { slot: s.key, candidate: found.id, reason: "a real photo" } : { slot: s.key, candidate: list[0].id, weak: true, reason: "only a logo" };
    }
    if (s.key === "p2-story-1") return { slot: s.key, candidate: undefined, reason: "unrelated" };
    return { slot: s.key, candidate: list[0]?.id, reason: "ok" };
  });
  return { choices, usage: { stage: `pictures:judge:${page}`, model: "claude-sonnet-5-5", inputTokens: 100, outputTokens: 10, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 } };
};
const p3 = paper();
const r3 = await pictureDesk(p3, byId, own, engine, deps(flagAnchor));
expect(searched.includes("anchor") && searched.includes("p2-story-1"), "second round: the weak pick (a logo) and an unsearched \"none\" are searched");
expect(rounds.includes("1:anchor") && rounds.includes("2:p2-story-1"), "and looked at again — only those slots, one call per page");
expect(srcOf(p3.front.anchor).includes("other-test-anchor") && r3.audit.some((a) => a.slot === "anchor" && a.action === "chosen"), "the anchor gets the photo found in the second round instead of the logo");

// Skipped stories are asked about again (the twenty-second run's anchor and a feed story went without pictures only because the answer left them out).
const asked: string[] = [];
const skipsAnchorOnce: DeskDeps["judgePage"] = async (page, slots, candidates) => {
  asked.push(slots.map((s) => s.key).join("+"));
  const firstTime = asked.filter((a) => a.includes("anchor")).length === 1;
  const choices = slots.filter((s) => !(s.key === "anchor" && firstTime && slots.length > 1)).map((s) => ({ slot: s.key, candidate: candidates.get(s.key)![0]?.id, reason: "ok" }));
  return { choices: choicesFrom({ choices }, new Map(slots.map((s) => [s.key, candidates.get(s.key)!]))), usage: { stage: `pictures:judge:${page}`, model: "claude-sonnet-5-5", inputTokens: 1, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 } };
};
const p4 = paper();
const r4 = await pictureDesk(p4, byId, own, engine, deps(skipsAnchorOnce));
expect(asked.includes("anchor") && p4.front.anchor?.image !== undefined, "a story the editor's answer skipped is asked about again, alone, and gets its picture");
expect(r4.audit.some((a) => a.action === "re-asked" && (a.slots as string[]).join() === "anchor" && a.answered === 1), "the re-ask is recorded in the audit");

// The plan itself.
const plan = pictureSlots(paper());
expect(plan[0].key === "front-lead" && plan.filter((s) => s.big).length === 4 && plan.length === 11, "the plan: four big slots first (leads, deep dive), then every story in the paper (11 here)");

console.log(failures ? `\n${failures} pictures test(s) FAILED` : "\nall pictures tests passed");
if (failures) process.exitCode = 1;
