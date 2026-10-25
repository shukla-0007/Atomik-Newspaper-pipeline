// Tests for the edition's links page (src/render/v2/links.ts,
// src/lib/linksSite.ts): numbering, the page itself, the settings gate.
// Free — no network, nothing deployed. Run: npm run test:links
import type { SourceItem } from "../src/types/index.js";
import type { Paper, StoryBlock } from "../src/render/v2/types.js";
import { isNumbered, linksPageHtml, numberPaper } from "../src/render/v2/links.js";
import { deployFailure, deployLinksSite, feedbackPageUrl, linksSettings, linksSlug } from "../src/lib/linksSite.js";
import { frontPageHtml, qrSvg } from "../src/render/v2/front.js";
import { backPageHtml, sectionPageHtml } from "../src/render/v2/inside.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const item = (id: string, publication: string, url = `https://example.com/${id}`): SourceItem => ({ id, source: "rss", readerId: "R000", url, author: "A", publication, publishedAt: "2026-09-29T00:00:00Z", title: id, text: "t" });
const xPost: SourceItem = { id: "x1", source: "x", readerId: "R000", url: "https://x.com/acct/status/1", author: "@acct", publication: "X", publishedAt: "2026-09-29T00:00:00Z", text: "t" };
const items = [item("a", "TechCrunch"), item("b", "Wired"), item("c", "The Verge", 'https://example.com/c?q="<x>"'), item("d", "Ars Technica"), xPost];
const byId = new Map(items.map((i) => [i.id, i]));
const st = (headline: string, ids: string[]): StoryBlock => ({ headline, paragraphs: ["p"], sourceIds: ids });

const paper = (): Paper => ({
  front: {
    variant: "classic",
    masthead: { title: "ATOMIK NEWS", tagline: "", editionLabel: "", readerName: "R", sourceCount: 0, volume: "", dateLabel: "WEDNESDAY, SEPTEMBER 30, 2026", slogan: "" },
    stats: [{ label: "ARR", value: "$70B", note: "", sourceIds: ["a"] }],
    lead: st("Front lead", ["a", "b", "x1"]),
    feed: [st("Feed story", ["x1"])],
    wire: [{ company: "Acme", amount: "$5M", meta: "Seed", note: "n", source: "TechCrunch", sourceIds: ["a"] }],
    anchor: st("Anchor", ["c"]),
    inBrief: [{ lead: "Brief", text: "text", sourceIds: ["d"] }, { lead: "Unsourced", text: "no ids" }],
    footer: { left: "" },
  },
  page2: { label: "From your X feed", lead: st("P2 lead", ["x1"]), stories: [], quickHits: [] },
  page3: { label: "Around the web", lead: st("P3 lead", ["b"]), stories: [st("S1", ["c"]), st("S2", ["d"])], quickHits: [] },
  page4: { deepDive: st("Deep", ["a", "b", "c", "d"]), worthWatching: [], stories: [], moreThisWeek: [], feedback: { headline: "", text: "" }, colophon: "" },
});

const p = paper();
expect(!isNumbered(p), "a paper starts un-numbered (the links page is off unless configured)");
numberPaper(p);
const f = p.front;
expect(
  [f.stats[0].ref, f.lead.ref, f.anchor!.ref, f.inBrief[0].ref, f.feed[0].ref, f.wire[0].ref].join() === "1,2,3,4,5,6" && f.inBrief[1].ref === undefined,
  "page 1 is numbered in reading order — lead, cards, In Brief, then the feed column and the VC Wire; an item with no source gets no number"
);
expect(p.page3.lead.ref === 1 && p.page3.stories[1].ref === 3 && p.page4.deepDive.ref === 1, "numbers restart on each page");
p.page3.stories.splice(0, 1); // as if the fit dropped S1
numberPaper(p);
expect(p.page3.stories[0].ref === 2, "renumbering after the fit closes the gap a dropped item leaves");

const html = linksPageHtml(p, byId);
const sect = (n: number) => html.split(`id="p${n}"`)[1]?.split("<section")[0] ?? "";
expect(["p1", "p2", "p3", "p4"].every((id) => html.includes(`id="${id}"`) && html.includes(`href="#${id}"`)), "all four pages on one page, one section each, with a jump link to each");
expect(sect(1).includes("Front lead") && ["https://example.com/a", "https://example.com/b", "https://x.com/acct/status/1"].every((u) => sect(1).includes(`href="${u}"`)), "a multi-source item links every one of its sources");
expect(sect(1).includes(">@acct</a>"), "an X post is credited to its @handle");
expect(sect(4).split("<li>").length - 1 === 1 && ["a", "b", "c", "d"].every((id) => sect(4).includes(`example.com/${id}`)), "the deep dive's entry links all four of its sources");
expect(sect(4).includes(">TechCrunch — a</a><br>") && !sect(3).includes("<br>"), "several sources: one per line with the article's title (two from one outlet can be told apart); one source: just the outlet");
expect(html.includes("&quot;&lt;x&gt;&quot;") && !html.includes('"<x>"'), "URLs and text are escaped");
expect(html.includes('name="robots" content="noindex, nofollow"') && !html.includes(">R<"), "not indexed by search engines; the reader's name isn't on it");

// One QR code per page, all opening the same links page (user decision, 2026-09-30).
const withSources = (): Paper => {
  const q = paper();
  const src = (u: string) => ({ label: "Outlet", url: `https://example.com/${u}` });
  q.front.lead.source = src("lead");
  q.front.anchor!.source = src("anchor");
  q.page2.lead.source = src("p2");
  q.page3.lead.source = src("p3");
  q.page4.deepDive.source = src("deep");
  q.page4.feedback.url = "https://example.com/feedback";
  return q;
};
const renderAll = async (q: Paper) => [await frontPageHtml(q.front), await sectionPageHtml(q.front, q.page2, 2), await sectionPageHtml(q.front, q.page3, 3), await backPageHtml(q.front, q.page4)];
const svgs = (h: string) => h.match(/<svg[\s\S]*?<\/svg>/g) ?? [];
const on = withSources();
on.front.masthead.linksUrl = "https://atomik-newspaper-links-deploy.pages.dev/2026-09-30-abc";
numberPaper(on);
const onPages = await renderAll(on);
// Since 2026-10-25 (user): each page's code opens that page's section of the links page, and the feedback box has its own code.
const footerQrs = onPages.map((h) => svgs(h.slice(h.indexOf('class="page-footer"')))[0]);
const expectedQrs = await Promise.all([1, 2, 3, 4].map((n) => qrSvg(`${on.front.masthead.linksUrl}#p${n}`)));
expect(onPages.slice(0, 3).every((h) => svgs(h).length === 1) && svgs(onPages[3]).length === 2, "links page on: one QR code on pages 1-3; page 4 also has the feedback box's");
expect(footerQrs.every((q, i) => q === expectedQrs[i].match(/<svg[\s\S]*?<\/svg>/)?.[0]), "each page's footer code opens its own section of the links page (#p1-#p4)");
expect(svgs(onPages[3]).includes((await qrSvg("https://example.com/feedback")).match(/<svg[\s\S]*?<\/svg>/)![0]), "the feedback box's code opens the paper's feedback page directly");
expect(onPages.every((h) => h.includes("Read more: scan for the full stories on this page.")) && linksPageHtml(on, byId).includes('href="https://example.com/feedback"'), "the footer says the code is for reading more, and what the numbers mean; the links page keeps the feedback link too");
const offPages = await renderAll(withSources());
expect(svgs(offPages[0]).length === 0 && svgs(offPages[3]).length === 1 && !offPages[0].includes("qr-links"), "links page off (test runs): no footer QR, and only the feedback QR (picture cards carry no per-story QR codes)");

const saved = { ...process.env };
for (const k of ["LINKS_BASE_URL", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_PAGES_PROJECT"]) delete process.env[k];
expect(linksSettings() === undefined, "no settings: the links page is off");
process.env.LINKS_BASE_URL = "https://atomik-links.pages.dev/";
expect(linksSettings() === undefined, "partly set up: still off (no QR code may point at a page that won't be deployed)");
Object.assign(process.env, { CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_PAGES_PROJECT: "atomik-links" });
expect(linksSettings()?.baseUrl === "https://atomik-links.pages.dev", "fully set up: on (trailing slash trimmed)");
process.env.LINKS_BASE_URL = "http://insecure.example";
expect(linksSettings() === undefined, "a non-https address is refused");
process.env = saved;

const slugs = new Set(Array.from({ length: 50 }, () => linksSlug("2026-09-30")));
expect(slugs.size === 50 && [...slugs].every((x) => /^2026-09-30-[a-z0-9]{12}$/.test(x)), "page names: the date plus 12 random lowercase letters/digits, never repeated");

// Deploys (user decision, 2026-10-01: the eighteenth run's failed; a second try worked). A fake runner, nothing deployed.
const settings = { baseUrl: "https://s.pages.dev", apiToken: "secret-token", accountId: "acc", project: "proj" };
const calls: { args: string[]; token?: string }[] = [];
const runner = (outcomes: (Error | undefined)[]) => async (_file: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => {
  calls.push({ args, token: opts.env.CLOUDFLARE_API_TOKEN });
  const o = outcomes[calls.length - 1];
  if (o) throw o;
};
const fail = (fields: object) => Object.assign(new Error("Command failed: npx --yes wrangler@4 pages deploy"), fields);
calls.length = 0;
const quiet = console.warn;
console.warn = () => {};
const once = await deployLinksSite(settings, runner([fail({ stderr: "" }), undefined]));
expect(once === undefined && calls.length === 2, "a failed deploy is tried once more, and the second try succeeding is a success");
expect(calls.every((c) => c.token === "secret-token" && !c.args.join(" ").includes("secret-token")), "the token goes in the environment, never on the command line");
calls.length = 0;
const twice = await deployLinksSite(settings, runner([fail({ killed: true, signal: "SIGTERM" }), fail({ stderr: "line 1\n✘ [ERROR] Authentication error [code: 10000]\n" })]));
console.warn = quiet;
expect(calls.length === 2 && twice === "attempt 1: stopped after 180s without finishing; attempt 2: line 1 | ✘ [ERROR] Authentication error [code: 10000]", "two failures: each attempt's real reason — a timeout said in words (it prints nothing), else Wrangler's last lines");
expect(deployFailure(fail({ stderr: "", stdout: "Uploading...\nDeployment failed" })) === "Uploading... | Deployment failed", "no error output: the last lines Wrangler printed instead");


// --- Feedback on each paper (user decision, 2026-10-24) ---
{
  const slug = "2026-10-26-abcdefghijkl";
  expect(feedbackPageUrl({ baseUrl: "https://atomik.vercel.app/l", host: "website" }, slug) === `https://atomik.vercel.app/feedback/${slug}`, "website-hosted links pages: the paper's feedback form sits next to them (/l/<slug> -> /feedback/<slug>)");
  expect(feedbackPageUrl({ baseUrl: "https://atomik.vercel.app/l/", host: "website" }, slug) === `https://atomik.vercel.app/feedback/${slug}`, "a trailing slash on LINKS_BASE_URL makes no difference");
  expect(feedbackPageUrl({ baseUrl: "https://atomik-links.pages.dev", host: "cloudflare" }, slug) === undefined, "Cloudflare-hosted links pages have no feedback form (the website has it)");
}

console.log(failures ? `\n${failures} links test(s) FAILED` : "\nall links tests passed");
if (failures) process.exitCode = 1;
