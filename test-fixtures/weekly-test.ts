// Tests for the weekly paper and parallel runs (user decisions, 2026-10-02):
// the week's top-story signals (src/lib/weekRank.ts), the per-reader run
// context — stage timings and log prefixes (src/lib/runContext.ts) — the
// weekly date label, and the collected-items store in its local-file mode.
// Free — no API calls, no database. Run: npm run test:weekly
import { rm } from "node:fs/promises";
import type { Reader, SourceItem } from "../src/types/index.js";
import { engagementScore, keyWords, markCoverage, printedStory, sameStory, shortlist, signalsFor, storyMatcher } from "../src/lib/weekRank.js";
import { formatMs, prefixConsoleWithReader, timed, withReader } from "../src/lib/runContext.js";
import { splitForSelect } from "../src/editorial/v2/select.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const web = (id: string, publication: string, title: string, words = 50): SourceItem => ({ id, source: "rss", readerId: "R", url: `https://e.com/${id}`, author: "a", publication, publishedAt: "2026-09-30T10:00:00Z", title, text: Array.from({ length: words }, () => "word").join(" ") });
const post = (id: string, likes: number, reposts = 0, words = 20): SourceItem => ({ id, source: "x", readerId: "R", url: `https://x.com/a/status/${id}`, author: "@a", publication: "X", publishedAt: "2026-09-30T10:00:00Z", text: Array.from({ length: words }, () => "post").join(" "), engagement: { likes, reposts, replies: 0, quotes: 0 } });

// --- The same story across outlets ---
expect(sameStory(keyWords("OpenAI launches Dots to take on Meta's Muse"), keyWords("OpenAI unveils Dots, its answer to Meta Muse")), "two outlets' headlines on one launch are the same story");
expect(!sameStory(keyWords("OpenAI launches Dots to take on Meta's Muse"), keyWords("Pandora raises prices again")), "different stories aren't");
const items = [
  web("v", "The Verge", "OpenAI launches Dots to take on Meta's Muse"),
  web("t", "TechCrunch", "OpenAI unveils Dots, its answer to Meta Muse"),
  web("w", "Wired", "Dots: OpenAI's agent takes on Meta Muse"),
  web("b1", "BBC World News", "OpenAI Dots agent launched to rival Meta Muse"),
  web("b2", "BBC Technology", "OpenAI Dots: what the Meta Muse rival does"),
  web("p", "Engadget", "Pandora raises prices again"),
];
markCoverage(items);
expect(items[0].coverage === 4, `a story four outlets ran is "covered by 4" — two BBC feeds count once (got ${items[0].coverage})`);
expect(items[5].coverage === 1, "a story one outlet ran is covered by 1");
expect(signalsFor(items[0]) === "covered by 4 outlets this week" && signalsFor(items[5]) === "", "the models see the coverage; nothing is shown for a single outlet");

// --- The week's top posts and the shortlist ---
expect(engagementScore(post("e", 100, 10)) === 120, "engagement: likes, plus reposts and quotes counted double");
expect(signalsFor(post("s", 1234, 56)) === "1,234 likes, 56 reposts", "the models see a post's likes and reposts");
const reader = { readerCode: "R", name: "R", plusAddress: "", timeZone: "UTC", interests: ["robots"], topicsToSkip: [], tone: "", youtubeChannelIds: [] } as Reader;
const pool = [...items, post("quiet", 2), post("viral", 5000, 900), web("robot", "Ars", "A robots story nobody else ran")];
const top = shortlist(pool, reader, 3).map((i) => i.id);
expect(top.join() === "v,t,viral", `the shortlist keeps the most-covered story (its best two copies) and the most-shared post (got ${top.join(",")})`);
expect(!top.includes("quiet") && !top.includes("p"), "a quiet post and a one-outlet minor story fall off a short list");
const { kept } = splitForSelect([...Array.from({ length: 45 }, (_, i) => post(`x${i}`, i)), post("star", 99999)]);
expect(kept.length === 40 && kept[0].id === "star" && !kept.some((k) => k.id === "x0"), "a week of X: the 40 most-liked longer posts are kept, most-liked first");

// --- One story, printed once (twenty-fifth paid run: 3-4 stories per paper printed twice) ---
{
  const filler = Array.from({ length: 30 }, (_, n) => web(`f${n}`, "Filler Daily", `Unrelated item ${n} about something else entirely`));
  // An event all over the week's X: its common words don't make two medals one story.
  const games = Array.from({ length: 10 }, (_, n) => ({ ...post(`g${n}`, 10), text: `India women team gold medal update ${n}` }));
  const mitPieces = [web("mit1", "MIT Technology Review", "Who pays when AI agents go wrong"), web("mit2", "MIT Technology Review", "The robot vacuum that maps your home")];
  const sameStoryAs = storyMatcher([...filler, ...games, ...mitPieces]);
  const piece = (printed: string, ...sources: SourceItem[]) => printedStory(printed, sources);
  const verge = web("ar1", "The Verge", "Google releases Gemini 4 Argon, its most powerful model yet");
  const engadget = web("ar2", "Engadget", "Google's first Gemini 4 model is called Argon");
  expect(sameStoryAs(piece("Google ships Gemini 4 Argon", verge), piece("Gemini 4 Argon: trained for knowledge work and coding.", engadget))?.includes("argon") === true, "two outlets' copies of one launch are the same story");
  expect(!sameStoryAs(piece("India's women's hockey team wins gold"), piece("First-ever gold in women's recurve team")), "words common in the week's items (an event's women, team, gold) don't make two medals one story");
  expect(!sameStoryAs(piece("Salesforce buys Listen Labs for $2B"), piece("AMD buys World Labs for $8.2B")), "news verbs don't make two acquisitions one story");
  const gt = (id: string) => ({ ...post(id, 10), author: "@garrytan", url: `https://x.com/garrytan/status/${id}` });
  expect(!sameStoryAs(piece("Garry Tan: that woman is a generated agent", gt("gt1")), piece("Garry Tan recommends CFO.ai, a finance agent", gt("gt2"))), "two posts from one account aren't one story because both name the account");
  expect(!sameStoryAs(piece("MIT Technology Review on AI liability", mitPieces[0]), piece("MIT Technology Review tests a robot vacuum", mitPieces[1])), "an outlet's name doesn't make two of its pieces one story");
}

// --- A week-sized pool (2026-10-25, R002: 1,733 items, "Tesla" in 27 and "SpaceX" in 35 — over the
// old 1.5% limit, so the Tesla–SpaceX merger printed twice). Moderately common words count when three are shared. ---
{
  const filler = Array.from({ length: 370 }, (_, n) => web(`wf${n}`, "Filler Daily", `Unrelated item ${n} about something else entirely`));
  const muskWeek = Array.from({ length: 10 }, (_, n) => web(`m${n}`, `Outlet ${n}`, `Tesla SpaceX week note ${n}`));
  const indiaWeek = Array.from({ length: 10 }, (_, n) => web(`i${n}`, `Desk ${n}`, `Indian startups weekly ${n}`));
  const sameStoryAs = storyMatcher([...filler, ...muskWeek, ...indiaWeek]);
  const piece = (printed: string) => printedStory(printed, []);
  expect(sameStoryAs(piece("Tesla and SpaceX discussing a merger"), piece("Tesla–SpaceX: Musk calls a merger a good idea"))?.length === 3, "a big week-long story is caught when three telling words are shared (tesla, spacex, merger), even though two of them are in 10 of 390 items");
  expect(!sameStoryAs(piece("$10.9b raised by Indian startups to Oct 15"), piece("$133.9M across 15 Indian startups")), "two different funding stories don't join on two moderately common words (indian, startups)");
  expect(Boolean(sameStoryAs(piece("Claude Duet"), piece("Claude  duet"))), "the same words exactly are one story, however few (2026-10-26: two Hacker News links titled \"Claude Duet\")");
}

// --- Adverts are never printed (2026-10-03) ---
{
  const { isSponsored } = await import("../src/lib/text.js");
  const base = { title: "A headline", text: "Body text." };
  expect(isSponsored({ ...base, author: "MIT Technology Review Insights" }) && isSponsored({ ...base, text: "Close the gap SPONSORED POST: How agentic AI helps." }) && isSponsored({ ...base, text: "The VMware Exit PARTNER CONTENT: VergeIO says…" }), "an outlet's own advert markers are recognised (Insights author, SPONSORED POST:, PARTNER CONTENT:)");
  expect(!isSponsored({ ...base, text: 'Lawyers cited "an unprecedented environment for state sponsored violence".' }) && !isSponsored({ ...base, author: "Jacob Kastrenakes" }), "reporting that mentions sponsorship isn't an advert");
}

// --- Stage timings and log prefixes ---
{
  const lines: string[] = [];
  const realLog = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  prefixConsoleWithReader();
  const { result, timings } = await withReader("R007", async () => {
    await timed("write", async () => new Promise((r) => setTimeout(r, 30)));
    await timed("write", async () => new Promise((r) => setTimeout(r, 30)));
    await timed("select", async () => undefined);
    console.log("hello\nworld");
    return 42;
  });
  console.log("outside");
  console.log = realLog;
  expect(result === 42 && timings.map((t) => t.stage).join() === "write,select", "a reader's stages are recorded in order");
  expect((timings[0]?.ms ?? 0) >= 55, `repeats of a stage add up (write: ${Math.round(timings[0]?.ms ?? 0)}ms for two 30ms parts)`);
  expect(lines.some((l) => l === "[R007] hello\n[R007] world") && lines.includes("outside"), "log lines inside a reader's work carry its code (each line); others don't");
  // Two readers at once keep their own timings.
  const both = await Promise.all(["A", "B"].map((code) => withReader(code, () => timed(`stage-${code}`, async () => new Promise((r) => setTimeout(r, 10))))));
  expect(both[0].timings.map((t) => t.stage).join() === "stage-A" && both[1].timings.map((t) => t.stage).join() === "stage-B", "readers running in parallel don't mix their timings");
}
expect(formatMs(4200) === "4.2s" && formatMs(41_000) === "41s" && formatMs(385_480) === "6m 25s", "times read as 4.2s, 41s, 6m 25s");

// --- The weekly date label ---
process.env.RSS_LOOKBACK_HOURS = "168";
const { editionDateLabel } = await import("../src/render/v2/brand.js");
expect(editionDateLabel("2026-10-05") === "Week of September 28 – October 4, 2026", `a Monday paper covers Monday to Sunday before it (got "${editionDateLabel("2026-10-05")}")`);
expect(editionDateLabel("2026-10-12") === "Week of October 5 – 11, 2026" && editionDateLabel("2027-01-04") === "Week of December 28 – January 3, 2027", "one month is named once; a week across new year names the end's year");
process.env.RSS_LOOKBACK_HOURS = "24";
expect(editionDateLabel("2026-10-05") === "Monday, October 5, 2026", "a daily edition keeps its date");
delete process.env.RSS_LOOKBACK_HOURS;

// --- The collected-items store (local file mode) ---
{
  const savedUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  const { loadCollected, purgeCollected, saveCollected } = await import("../src/ingest/collected.js");
  await rm("data/collected/items.json", { force: true });
  const day = (d: number) => new Date(Date.UTC(2026, 8, 20 + d, 12));
  const a = { ...web("a", "The Verge", "Monday story"), publishedAt: day(0).toISOString() };
  const b = { ...web("b", "Wired", "Thursday story"), publishedAt: day(3).toISOString() };
  const first = await saveCollected([a], day(1)); // collected Tuesday
  const second = await saveCollected([b], day(4)); // collected Friday
  const again = await saveCollected([{ ...b, text: "updated" }], day(4.2));
  expect(first.added === 1 && second.added === 1 && again.added === 0 && again.total === 1, "collecting the same item again updates it rather than adding it twice");
  const week = await loadCollected(day(1));
  expect(week.map((i) => i.id).join() === "b" && week[0].text === "updated" && week[0].readerId === "", "loading the week returns items published since then, latest version, shared (no reader)");
  const purged = await purgeCollected(24, day(4.5));
  expect(purged === 1 && (await loadCollected(day(-10))).map((i) => i.id).join() === "b", "items collected before the retention window are deleted; newer ones stay");
  await rm("data/collected/items.json", { force: true });
  if (savedUrl !== undefined) process.env.DATABASE_URL = savedUrl;
}

console.log(failures ? `\n${failures} weekly test(s) FAILED` : "\nall weekly tests passed");
if (failures) process.exitCode = 1;
