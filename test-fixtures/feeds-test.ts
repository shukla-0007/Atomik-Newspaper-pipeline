// Tests for the feed list and feed-item cleanup. Free — no network.
// Run: npm run test:feeds
import { sharedFeeds } from "../src/ingest/config.js";
import { splitCredit } from "../src/ingest/rss.js";
import { clampHeadline } from "../src/editorial/paperMock.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

delete process.env.EXTRA_RSS_FEEDS;
const base = sharedFeeds().map((f) => f.label);
expect(["BBC World News", "The Verge", "Hacker News", "TechCrunch", "Ars Technica", "Wired", "Engadget", "Techmeme", "The Register", "BBC Technology", "MIT Technology Review"].every((l) => base.includes(l)), "the shared list keeps BBC World and adds the global tech group (11 feeds)");
process.env.EXTRA_RSS_FEEDS = "Nieman Lab|https://www.niemanlab.org/feed/, TechCrunch|https://techcrunch.com/feed/";
const withExtra = sharedFeeds();
expect(withExtra.some((f) => f.label === "Nieman Lab") && withExtra.filter((f) => f.url === "https://techcrunch.com/feed/").length === 1, "EXTRA_RSS_FEEDS adds feeds from .env, without duplicating a built-in one");
process.env.EXTRA_RSS_FEEDS = "Broken entry";
let threw = false;
try {
  sharedFeeds();
} catch {
  threw = true;
}
expect(threw, "a malformed EXTRA_RSS_FEEDS entry fails loudly");
delete process.env.EXTRA_RSS_FEEDS;

// Real Techmeme item (2026-09-26).
const t = splitCredit(
  'Meta says its rejection of ads promoting the new documentary about Elon Musk "was an error and the ads are being restored"; YouTube is also allowing the ads (Anthony Ha/TechCrunch)',
  "Anthony Ha / TechCrunch : Meta says its rejection of ads promoting the new documentary about Elon Musk “was an error and the ads are being restored”; YouTube is also allowing the ads — At least two companies appear to be reversing their stance."
);
expect(t.credit === "Anthony Ha/TechCrunch" && !t.title!.includes("(Anthony"), "an aggregator's credit moves out of the title into the author field");
expect(t.text === "At least two companies appear to be reversing their stance.", "the text drops the credit prefix and the repeated headline, keeping the summary");
const plain = splitCredit("Apple ships a thing (finally)", "Body.");
expect(plain.title === "Apple ships a thing (finally)" && plain.credit === undefined && plain.text === "Body.", "an ordinary title with brackets is left alone");

expect(clampHeadline("Short headline") === "Short headline", "a normal headline is untouched");
expect(clampHeadline("Sources: Automattic CEO Matt Mullenweg announces a new board and new advisers; board members include two founders of IRL and the author of the Silo book series") === "Sources: Automattic CEO Matt Mullenweg announces a new board and new advisers", "an over-long title is cut at its first natural break (removal only)");
const noBreak = clampHeadline("word ".repeat(40).trim());
expect(noBreak.length <= 91 && noBreak.endsWith("…"), "a long title with no break is cut at a word and marked");

console.log(failures ? `\n${failures} feed test(s) FAILED` : "\nall feed tests passed");
if (failures) process.exitCode = 1;
