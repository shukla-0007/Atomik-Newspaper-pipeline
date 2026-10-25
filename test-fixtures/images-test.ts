// Tests for the paper's pictures (step 2e): where each source's picture is
// found (src/ingest/rss.ts, src/ingest/x.ts, src/lib/images.ts), which pass
// the print-quality check, where they're placed, and what's saved.
// Free — no network; the picture check runs in the real browser. Run: npm run test:images
import { chromium } from "playwright";
import type { Paper, StoryBlock } from "../src/render/v2/types.js";
import { feedImageUrl } from "../src/ingest/rss.js";
import { postImage } from "../src/ingest/x.js";
import { judgeImage, pageImageFrom, placeImages, samePicture, withoutImageData, type PrintImage } from "../src/lib/images.js";
import { stripHtml } from "../src/lib/text.js";
import { LayoutEngine } from "../src/render/v2/render.js";
import { figure } from "../src/render/v2/front.js";
import { keepSentences } from "../src/render/v2/fit.js";
import { arrangeForPrint, asBrief } from "../src/lib/arrange.js";
import { stylesheet } from "../src/render/v2/styles.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

// --- Feeds: the picture each feed format carries ---
const media = (attrs: Record<string, string>) => ({ $: attrs });
expect(
  feedImageUrl({ mediaContent: [media({ url: "https://a.test/small.jpg", width: "300" }), media({ url: "https://a.test/big.jpg", width: "1152" })] }) === "https://a.test/big.jpg",
  "media:content (Ars Technica): the largest offered"
);
expect(
  feedImageUrl({ mediaThumbnail: [media({ url: "https://ichef.bbci.co.uk/ace/standard/240/cpsprodpb/d7cd/live/x.jpg", width: "240" })] }) === "https://ichef.bbci.co.uk/ace/standard/976/cpsprodpb/d7cd/live/x.jpg",
  "BBC's 240px thumbnail is asked for at 976px"
);
expect(
  feedImageUrl({ content: '<p><img alt="x" src="https://platform.theverge.com/a.png?quality=90&#038;strip=all" /></p>' }) === "https://platform.theverge.com/a.png?quality=90&strip=all",
  "an <img> in the body (The Verge), with its encoded & undone"
);
expect(feedImageUrl({ enclosure: { url: "https://a.test/e.jpg", type: "image/jpeg" } }) === "https://a.test/e.jpg" && feedImageUrl({ enclosure: { url: "https://a.test/pod.mp3", type: "audio/mpeg" } }) === undefined, "an image enclosure is used; an audio one isn't");
expect(feedImageUrl({ mediaGroup: { "media:thumbnail": [media({ url: "https://i4.ytimg.com/vi/abc/hqdefault.jpg", width: "480" })] } }) === "https://i4.ytimg.com/vi/abc/hqdefault.jpg", "YouTube's media:group thumbnail");
expect(feedImageUrl({ content: "<p>No picture here</p>" }) === undefined && feedImageUrl({ mediaContent: [media({ url: "https://a.test/v.mp4", type: "video/mp4" })] }) === undefined, "no picture: none invented (a video file isn't one)");

// --- X: the post's own photo, a video's still, else its link card ---
const xm = new Map([
  ["p1", { mediaKey: "p1", type: "photo", url: "https://pbs.twimg.com/media/P1.jpg" }],
  ["v1", { mediaKey: "v1", type: "video", previewImageUrl: "https://pbs.twimg.com/ext/V1.jpg" }],
]);
const card = [{ expandedUrl: "https://www.example.com/story", images: [{ url: "https://pbs.twimg.com/card/small.jpg", width: 150 }, { url: "https://pbs.twimg.com/card/big.jpg", width: 1200 }] }];
expect(JSON.stringify(postImage("acct", ["p1"], xm, card)) === JSON.stringify({ url: "https://pbs.twimg.com/media/P1.jpg", credit: "@acct on X" }), "a photo post: its photo, credited to the account");
expect(postImage("acct", ["v1"], xm, [])?.url === "https://pbs.twimg.com/ext/V1.jpg", "a video post: its still");
expect(JSON.stringify(postImage("acct", [], xm, card)) === JSON.stringify({ url: "https://pbs.twimg.com/card/big.jpg", credit: "example.com" }), "a post sharing an article: the article's card image, credited to its site");
expect(postImage("acct", [], xm, [{ expandedUrl: "https://example.com/x" }]) === undefined, "a text-only post: no picture");

// --- Article pages: the preview image they declare ---
expect(pageImageFrom('<html><head><meta content="https://a.test/og.jpg" property="og:image"></head></html>', "https://a.test/post") === "https://a.test/og.jpg", "og:image, attributes in either order");
expect(pageImageFrom('<head><meta property="og:image" content="https:&#x2f;&#x2f;earendil.com&#x2f;og.png"></head>', "https://earendil.com/p") === "https://earendil.com/og.png", "an entity-encoded address (seen on a real page) is decoded");
expect(pageImageFrom('<head><meta property="og:image" content="/img/cover.jpg"></head>', "https://blog.test/post/1") === "https://blog.test/img/cover.jpg", "a relative address is resolved against the page");
expect(pageImageFrom('<head><meta name="twitter:image" content="https://a.test/tw.jpg"></head>', "https://a.test/") === "https://a.test/tw.jpg", "twitter:image when there's no og:image");
expect(pageImageFrom("<head><title>none</title></head><body><meta property=\"og:image\" content=\"https://a.test/body.jpg\"></body>", "https://a.test/") === undefined, "only the <head> counts; none = no picture");

// --- The print-quality check ---
const pic = (width: number, height: number, flatShare = 0.1) => ({ width, height, flatShare });
expect(judgeImage(pic(1200, 675), "https://a.test/photo.jpg") === undefined, "a normal landscape photo passes");
expect(judgeImage(pic(240, 135), "https://a.test/p.jpg")?.startsWith("too small") === true, "too small to print (BBC's 240px thumbnail) is rejected");
expect(judgeImage(pic(800, 1200), "https://a.test/p.jpg")?.startsWith("wrong shape") === true && judgeImage(pic(2000, 500), "https://a.test/p.jpg")?.startsWith("wrong shape") === true, "portraits and thin strips (they crop badly into the slots) are rejected");
expect(judgeImage(pic(1200, 800), "https://techcrunch.com/wp-content/uploads/2018/04/tc-logo-2018.png")?.includes("logo") === true, "a logo (TechCrunch's homepage image) is rejected");
expect(judgeImage(pic(1200, 630, 0.95), "https://a.test/og.png")?.includes("flat graphic") === true, "a text-only share card (95% one colour, measured on a real one) is rejected");
expect(judgeImage(pic(1152, 648, 0.65), "https://cdn.arstechnica.net/https.jpg") === undefined, "a publisher's illustration on a plain background (65%, a real Ars Technica one) passes");
expect(judgeImage(pic(1200, 675, 0.65), "https://pbs.twimg.com/media/S.jpg")?.includes("flat graphic") === true, "on X, where screenshots of text are common, the same flatness is rejected");

// --- The browser reads, measures and re-encodes real picture bytes ---
const browser = await chromium.launch();
const shot = async (html: string) => {
  const tab = await browser.newPage({ viewport: { width: 1200, height: 675 } });
  await tab.setContent(html);
  const png = await tab.screenshot({ type: "png" });
  await tab.close();
  return png;
};
const photoLike = await shot(`<body style="margin:0"><canvas id=c width=1200 height=675></canvas><script>const x=c.getContext("2d");for(let i=0;i<4000;i++){x.fillStyle="hsl("+(i*37%360)+","+(40+i%50)+"%,"+(20+i%60)+"%)";x.fillRect((i*97)%1200,(i*53)%675,40,30);}</script></body>`);
const flat = await shot(`<body style="margin:0;background:#fff"><h1 style="font:bold 60px sans-serif;margin:200px">Just a title card</h1></body>`);
await browser.close();
const engine = await LayoutEngine.open();
const a = await engine.prepareImage(photoLike, "image/png", 1000);
const b = await engine.prepareImage(flat, "image/png", 1000);
const broken = await engine.prepareImage(Buffer.from("not a picture"), "image/jpeg", 1000);
const reread = a && (await engine.prepareImage(Buffer.from(a.dataUrl.split(",")[1], "base64"), "image/jpeg", 1000));
await engine.close();
expect(a?.width === 1200 && a.height === 675 && judgeImage(a, "https://a.test/a.png") === undefined, `a varied picture is read at its real size and passes (${Math.round((a?.flatShare ?? 0) * 100)}% one colour)`);
expect(!!a && a.dataUrl.startsWith("data:image/jpeg;base64,") && reread?.width === 1000 && reread.height === 563, "it's re-encoded as a JPEG at print size (1200px wide -> 1000px, same shape) to embed");
expect(!!b && b.flatShare > 0.8 && judgeImage(b, "https://a.test/b.png")?.includes("flat graphic") === true, `a title card on white is caught as a flat graphic (${Math.round((b?.flatShare ?? 0) * 100)}%)`);
expect(broken === undefined, "bytes that aren't a picture: none (never a broken image in the PDF)");

// --- Placement: where the Figma design has pictures, never the same one twice ---
// A pseudo-random fingerprint per picture: two differ in ~32 of 64 cells.
const fp = (id: string) => {
  let h = [...id].reduce((s, c) => Math.imul(s ^ c.charCodeAt(0), 16777619), 2166136261);
  return Array.from({ length: 64 }, (_, i) => ((h = Math.imul(h ^ (i + 1), 16777619)) >>> 15) & 1).join("");
};
const img = (id: string, width = 1200): PrintImage => ({ src: `data:image/jpeg;base64,${id}`, width, height: Math.round(width * 0.56), credit: `Outlet ${id}`, sourceUrl: `https://img.test/${id}.jpg`, fingerprint: fp(id) });
const st = (headline: string, ids: string[]): StoryBlock => ({ headline, paragraphs: ["p"], sourceIds: ids });
const paper = (): Paper => ({
  front: {
    variant: "classic",
    masthead: { title: "ATOMIK NEWS", tagline: "", editionLabel: "", readerName: "R", sourceCount: 0, volume: "", dateLabel: "", slogan: "" },
    stats: [],
    lead: st("Lead", ["small", "lead"]),
    feed: [st("F1", ["f1"]), st("F2", ["f2"]), st("F3", ["none"])],
    wire: [],
    anchor: st("Anchor", ["small"]),
    inBrief: [],
    footer: { left: "" },
  },
  page2: { label: "", lead: st("P2 lead", ["none"]), stories: [st("S1", ["s1"]), st("S2", ["none"]), st("S3", ["s3"]), st("S4", ["s4"])], quickHits: [] },
  page3: { label: "", lead: st("P3 lead", ["p3"]), stories: [st("T1", ["p3"]), st("T2", ["t2"]), st("T3", ["t3"])], quickHits: [] },
  page4: { deepDive: st("Deep", ["none", "deep"]), worthWatching: [], stories: [], moreThisWeek: [], feedback: { headline: "", text: "" }, colophon: "" },
});
const images = new Map(["lead", "f1", "f2", "s1", "s3", "s4", "p3", "t2", "t3", "deep"].map((id) => [id, img(id)]));
images.set("small", img("small", 600));
const p = paper();
const notes = placeImages(p, images);
const src = (s: StoryBlock | undefined) => s?.image?.sourceUrl?.replace(/^https:\/\/img\.test\/|\.jpg$/g, "");
expect(src(p.front.lead) === "lead" && src(p.front.anchor) === "small", "a lead takes the first of its items with a picture big enough (a 600px one goes to the anchor instead)");
expect(src(p.page4.deepDive) === "deep", "the deep dive: from any of its items");
expect(p.front.feed.map(src).join() === "f1,f2," , "every feed story with a picture gets it (up to 3; user decision 2026-10-01: about 15-18 pictures)");
expect(p.page2.stories.map(src).join() === "s1,,s3,s4", "each inside-page story with a picture gets it");
expect(src(p.page3.lead) === "p3" && p.page3.stories.map(src).join() === ",t2,t3", "a picture is never printed twice (T1 shares the lead's item, so it gets none)");
expect(p.page2.lead.image === undefined && notes.length === 11, "a story whose items have no picture gets none; 11 pictures in all here");
expect(p.front.lead.image?.alt === "Lead" && p.front.lead.image?.credit === "Outlet lead" && p.front.lead.image?.src?.startsWith("data:") === true, "each carries its credit, alt text and embedded data");
const again = structuredClone(p);
placeImages(again, new Map());
expect(storyCount(again) === 0, "placing again starts from scratch (no stale pictures)");

// The same press photo from two sites (first free test, 2026-09-30: one Amazon photo on pages 3 and 4).
const flip = (s: string, n: number) => [...s].map((c, i) => (i < n ? (c === "1" ? "0" : "1") : c)).join("");
expect(samePicture(fp("x"), flip(fp("x"), 6)) && !samePicture(fp("x"), flip(fp("x"), 7)), "fingerprints: up to 6 of 64 cells differing is the same picture, 7 isn't");
const dup = paper();
const dupImages = new Map([["lead", img("lead")], ["s1", { ...img("s1"), sourceUrl: "https://other-site.test/press.jpg", fingerprint: flip(fp("lead"), 3) }], ["s3", img("s3")]]);
placeImages(dup, dupImages);
expect(src(dup.front.lead) === "lead" && dup.page2.stories[0].image === undefined && dup.page2.stories[2].image?.sourceUrl === "https://img.test/s3.jpg", "the same picture at another address isn't printed twice — the next story with a different one gets a picture instead");
const unique = new Set([p.front.lead, ...p.front.feed, p.front.anchor, p.page2.lead, ...p.page2.stories, p.page3.lead, ...p.page3.stories, p.page4.deepDive].map((s) => s?.image?.sourceUrl).filter(Boolean));
expect(unique.size === 11, "all 11 placed pictures are different");

const many = paper();
many.page2.stories = ["m1", "m2", "m3", "m4", "m5"].map((id) => st(id.toUpperCase(), [id]));
const manyImages = new Map(["m1", "m2", "m3", "m4", "m5"].map((id) => [id, img(id)]));
placeImages(many, manyImages);
expect(many.page2.stories.map(src).join() === "m1,m2,m3,m4,m5", "every inside-page story with a picture gets it (user decision, 2026-10-01: at least 15 of 20 stories)");

const saved = withoutImageData(p);
expect(saved.front.lead.image?.src === "https://img.test/lead.jpg" && p.front.lead.image?.src?.startsWith("data:") === true, "saved papers keep each picture's address, not its data; the paper being printed is untouched");

// --- Picture cards: every story carries a picture (user decisions, 2026-10-01) ---
{
  const pic = (h: string, label = "Outlet"): StoryBlock => ({ headline: h, paragraphs: ["Text."], sourceIds: [h], source: { label }, image: { src: `data:${h}`, alt: h } });
  const bare = (h: string, label = "Outlet"): StoryBlock => ({ headline: h, paragraphs: ["Text."], sourceIds: [h], source: { label } });
  const q = paper();
  q.front.feed = [pic("F1", "X · @one"), bare("F2", "X · @two")];
  q.front.anchor = pic("A");
  q.front.inBrief = [{ lead: "", text: "old brief", sourceIds: ["ob"] }];
  q.page2.stories = [pic("X1", "X · @a"), bare("X2", "X · @b"), pic("X3", "X · @c")];
  q.page2.quickHits = [];
  q.page2.label = "From your X feed";
  q.page2.intro = "Posts from the accounts you follow · last 24 hours";
  q.page3.stories = [...Array.from({ length: 14 }, (_, i) => pic(`W${i}`)), bare("N1"), bare("N2")];
  q.page4.stories = [pic("B1"), bare("B2"), pic("B3")];
  const notes = arrangeForPrint(q);
  const heads = (l: { headline: string }[] | undefined) => (l ?? []).map((x) => x.headline).join();
  expect(q.front.inBrief[0].text === "F2" && q.front.inBrief[0].source === "@two" && q.front.inBrief[1].text === "old brief", "a feed story without a picture becomes a headline at the top of In brief, credited to its @handle");
  expect(q.page2.quickHits[0].text === "X2" && q.page3.quickHits.slice(0, 2).map((b) => b.text).join() === "N1,N2" && q.page4.moreThisWeek[0].text === "B2", "a page 2/3/4 story without a picture becomes a headline at the top of that page's list");
  expect(heads(q.front.stories) === "A,W0,W1,W2,W3,W4" && q.front.anchor === undefined, "the front page's cards: the anchor, then page 3's top pictured stories");
  expect(heads(q.front.feed) === "F1,W12,W13", `the feed (one pictured X post) is topped up from the bottom of page 3 when page 2 has none to spare (got ${heads(q.front.feed)})`);
  expect(heads(q.page2.stories) === "X1,X3,W8" && heads(q.page2.rail) === "W9,W10,W11" && heads(q.page3.stories) === "W5,W6,W7" && heads(q.page3.rail) === "", `page 2 is topped up from the bottom of page 3's list (its first row, then picture cards in the rail); page 3 keeps at least three, its best (got ${heads(q.page2.stories)} | ${heads(q.page2.rail)} / ${heads(q.page3.stories)})`);
  expect(q.page2.intro === "Posts from the accounts you follow, with pictured stories from the sites you read · last 24 hours", `page 2's intro says it's topped up with web stories (got "${q.page2.intro}")`);
  const cards = [...q.front.feed, ...(q.front.stories ?? []), ...q.page2.stories, ...(q.page2.rail ?? []), ...q.page3.stories, ...(q.page3.rail ?? []), ...(q.page4.stories ?? [])];
  expect(cards.every((c) => c.image?.src) && notes.length > 0, "after arranging, every story card has a picture (and the log says what moved)");
  expect(asBrief(bare("Y", "The Verge · Jay Peters")).source === "The Verge", "a web story's headline is credited to its outlet, not the writer");

  // The feed is topped up from page 2 when it's short (page 2 keeps two).
  const r = paper();
  r.front.feed = [];
  r.page2.stories = [pic("X1"), pic("X2"), pic("X3"), pic("X4")];
  r.page3.stories = [];
  arrangeForPrint(r);
  expect(heads(r.front.feed) === "X3,X4" && heads(r.page2.stories) === "X1,X2", "an empty feed takes page 2's lower-ranked pictured stories; page 2 keeps its top two");
}

// --- The fit keeps leading sentences ---
{
  const s: StoryBlock = { headline: "H", paragraphs: ["One. Two. Three.", "Four, which is longer; and more. Five."] };
  keepSentences(s, 4);
  expect(s.paragraphs.join(" | ") === "One. Two. Three. | Four, which is longer; and more.", "keeps the first sentences across paragraphs");
  keepSentences(s, 4, 3);
  expect(s.paragraphs.join(" | ") === "One. Two. Three. | Four, which is…", "a last sentence cut at a clause keeps its opening words and ends with …");
}

// --- Rendering: colour, credited ---
const fig = figure({ src: "data:image/jpeg;base64,x", alt: "A", credit: "Wired" });
expect(fig.includes('<span class="credit">Image: Wired</span>'), "each picture is credited under it");
expect(!/grayscale/.test(stylesheet()), "pictures print in colour (user decision, 2026-09-30)");
expect(/\.figure \{[^}]*break-inside: avoid/.test(stylesheet()), "a picture never splits from its credit across columns (seen on page 4 of the first test)");

// --- Captions aren't article text ---
const verge = '<figure><img src="x.jpg"><figcaption>Anyone else getting vibes? | Photographer: Tierney L.</figcaption></figure><p>Meta launched a new agent.</p><p>Since the launch <figcaption><cite>Image: Samsung</cite></figcaption>it grew.</p>';
expect(stripHtml(verge) === "Meta launched a new agent. Since the launch it grew.", "a picture's caption and credit are left out of the story text (The Verge's feed, 2026-09-30)");

function storyCount(q: Paper): number {
  return [q.front.lead, ...q.front.feed, q.front.anchor, q.page2.lead, ...q.page2.stories, q.page3.lead, ...q.page3.stories, q.page4.deepDive].filter((s) => s?.image).length;
}

console.log(failures ? `\n${failures} images test(s) FAILED` : "\nall images tests passed");
if (failures) process.exitCode = 1;
