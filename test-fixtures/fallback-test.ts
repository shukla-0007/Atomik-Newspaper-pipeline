// Tests for the fallback edition's story choice (src/editorial/paperMock.ts).
// Free — no API calls. Run: npm run test:fallback
import type { Reader, SourceItem } from "../src/types/index.js";
import { buildMockPaper } from "../src/editorial/paperMock.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const reader: Reader = { readerCode: "R000", name: "Test", plusAddress: "", timeZone: "Asia/Kolkata", interests: ["AI"], topicsToSkip: [], tone: "plain", youtubeChannelIds: [] };
const text = (n: number) => Array.from({ length: Math.ceil(n / 10) }, (_, i) => `Sentence ${i} about the AI product launch goes here today.`).join(" ");
let hour = 23;
const web = (id: string, words: number): SourceItem => ({ id, source: "rss", readerId: "R000", url: `https://example.com/${id}`, author: "A", publication: "Example", publishedAt: `2026-09-28T${String(hour--).padStart(2, "0")}:00:00Z`, title: `AI story ${id}`, text: text(words) });

// The eighth paid run's fallback (2026-09-28): the newest item was a 35-word event advert.
const items = [web("advert", 35), web("short", 60), web("long", 180), web("longer", 400), ...Array.from({ length: 12 }, (_, i) => web(`s${i}`, 40))];
const paper = buildMockPaper(reader, items, { date: "2026-09-29", fallback: true });
expect(paper.front.lead.sourceIds?.[0] === "long", `front lead is the top-ranked item with enough text for a lead, not the first 30-word item (got ${paper.front.lead.sourceIds?.[0]})`);
expect(paper.page4.deepDive.sourceIds?.[0] === "longer", "the deep dive still gets the longest remaining item");

const thin = buildMockPaper(reader, [web("a", 35), web("b", 70), web("c", 50)], { date: "2026-09-29", fallback: true });
expect(thin.front.lead.sourceIds?.[0] === "b", "with no lead-length item, the front lead is the longest one");

// The 23rd paid run (2026-10-01): the AI stage failed (out of credit) on a
// night X worked, and the fallback printed no X at all, with page 2 saying
// "Your personal sources were unavailable tonight" — untrue.
// Each account's post in its own words: identical text from several accounts is one story (2026-10-26).
const post = (id: string, handle: string): SourceItem => ({ id, source: "x", readerId: "R000", url: `https://x.com/${handle}/status/${id}`, author: `@${handle}`, publishedAt: `2026-09-28T${String(hour--).padStart(2, "0")}:00:00Z`, text: text(40).replaceAll("the AI product launch", `the ${handle} product launch`) });
const posts = Array.from({ length: 8 }, (_, i) => post(`x${i}`, `acct${i}`));
const handles = (p: typeof paper) => JSON.stringify(p).match(/@acct\d/g) ?? [];

const aiFailed = buildMockPaper(reader, [...items, ...posts], { date: "2026-10-01", fallback: true });
expect(aiFailed.page2.label === "From your X feed", `AI-stage fallback keeps the X page (got "${aiFailed.page2.label}")`);
expect(aiFailed.page2.lead.sourceIds?.[0]?.startsWith("x") === true, "page 2 leads with an X post");
expect(aiFailed.page2.lead.source?.label === `X · ${posts.find((p) => p.id === aiFailed.page2.lead.sourceIds?.[0])?.author}`, `the post is credited to its @handle (got "${aiFailed.page2.lead.source?.label}")`);
expect(handles(aiFailed).length >= 4, `@handles are printed across the paper (found ${handles(aiFailed).length})`);
expect(!JSON.stringify(aiFailed).includes("personal sources were unavailable"), "it doesn't claim the reader's sources were unavailable");
expect(aiFailed.front.lead.kicker === "This week's edition · from your sources", `front kicker says it's from the reader's sources (got "${aiFailed.front.lead.kicker}")`);

const srcFailed = buildMockPaper(reader, [...items, ...posts], { date: "2026-10-01", fallback: true, sourcesFailed: true });
expect(handles(srcFailed).length === 0, "when the reader's own sources failed, no X is used");
expect(srcFailed.page2.intro === "Your personal sources were unavailable this week — from shared feeds instead", "…and page 2 says so");
expect(srcFailed.front.lead.kicker === "This week's edition · shared sources", "…and the front kicker says shared sources");

const thinX = buildMockPaper(reader, [...items, ...posts.slice(0, 2)], { date: "2026-10-01", fallback: true });
expect(thinX.page2.intro.startsWith("Not enough from your X feed this week"), `a thin X night in an AI-stage fallback is described as such (got "${thinX.page2.intro}")`);

// Raw post text printed links as unreadable strings (same night).
const linky: SourceItem = { ...post("xl", "linky"), text: `${text(40)} https://x.com/linky/status/123/photo/1` };
const withLink = buildMockPaper(reader, [...items, linky, ...posts], { date: "2026-10-01", fallback: true });
expect(!JSON.stringify([withLink.front, withLink.page2]).match(/"[^"]*https?:\/\/x\.com[^"]*"/g)?.some((m) => !m.startsWith('"https')), "a post's bare links aren't printed in its text");

const replyOnly: SourceItem = { ...post("xr", "replier"), text: "@_allanguo @LiuLawrence45 Oh also @jesslynteojy:)" };
const withReply = buildMockPaper(reader, [...items, replyOnly, ...posts], { date: "2026-10-01", fallback: true });
expect(![withReply.page2.lead, ...withReply.page2.stories, ...withReply.front.feed].some((st) => st.sourceIds?.includes("xr")), "a reply that's only @mentions isn't printed as a story");

// A feed summary cut off mid-word with a link line (The Verge, same night).
const cut: SourceItem = { ...web("cut", 0), text: `${text(110)} The people in question here are Goog … Read the full story at The Verge.` };
const withCut = buildMockPaper(reader, [cut], { date: "2026-10-01", fallback: true });
const leadText = withCut.front.lead.paragraphs.join(" ");
expect(!/Read the full story|Goog/.test(leadText) && leadText.endsWith("today."), `a feed's cut-off ending and link line aren't printed (ends "${leadText.slice(-30)}")`);

// A lead's space is sized for a photo: a substantial item with a picture comes first.
const withPic = buildMockPaper(reader, items, { date: "2026-10-01", fallback: true, pictured: (id) => id === "short" || id === "s3" || id === "longer" });
expect(withPic.front.lead.sourceIds?.[0] === "longer", `the front lead prefers a lead-length item with a picture (got ${withPic.front.lead.sourceIds?.[0]})`);

// One story, once (2026-10-02): two outlets' copies of one story print once.
const copyA: SourceItem = { ...web("copyA", 120), publication: "The Verge", title: "Google releases Gemini 4 Argon, its most powerful model" };
const copyB: SourceItem = { ...web("copyB", 120), publication: "Engadget", title: "Google's first Gemini 4 model is called Argon" };
const once = new Set(JSON.stringify(buildMockPaper(reader, [...items, copyA, copyB], { date: "2026-10-02", fallback: true })).match(/"copy[AB]"/g) ?? []);
expect(once.size === 1, `two outlets' copies of one story print once (printed: ${[...once].join(", ")})`);

console.log(failures ? `\n${failures} fallback test(s) FAILED` : "\nall fallback tests passed");
if (failures) process.exitCode = 1;
