// Ad-hoc self-test for src/checks — not part of the pipeline, run manually
// to verify the checks actually catch problems rather than trivially passing.
import { runChecks } from "../src/checks/index.js";
import type { Edition, SourceItem, Story } from "../src/types/index.js";

const goodItem: SourceItem = {
  id: "item1",
  source: "rss",
  readerId: "R000",
  url: "https://example.com/a",
  author: "Test",
  publishedAt: new Date().toISOString(),
  title: "Good item",
  text: "Some clean text.",
};

const story = (overrides: Partial<Story> = {}): Story => ({
  section: "test",
  headline: "A perfectly normal headline",
  body: "Body text.",
  sourceIds: ["item1"],
  ...overrides,
});

const brokenEdition: Edition = {
  readerCode: "R000",
  date: "2026-09-23",
  page1: {
    lead: story({ headline: "DUPLICATE HEADLINE" }),
    briefs: [
      story({ headline: "DUPLICATE HEADLINE" }), // duplicate on purpose
      story({ sourceIds: [] }), // missing sourceId on purpose
    ],
  },
  page2: { inbox: [story({ body: "Your OTP is 123456, do not share it." })] }, // sensitive content on purpose
  page3: { feeds: [story({ sourceIds: ["does-not-exist"] })] }, // dangling sourceId on purpose
  page4: {
    deepDive: story({ headline: "x".repeat(150) }), // over headline length limit on purpose
    worthWatching: [story({ sourceIds: ["item1"] })],
    funFact: "fact",
  },
  isFallback: false,
};

const itemsById = new Map([["item1", goodItem]]);
const results = runChecks(brokenEdition, 5 /* wrong page count, on purpose */, itemsById);

const failed = results.filter((r) => !r.passed && !r.skipped);
console.log(`${failed.length} check(s) correctly failed (expect 7: page-count, empty-section x1, sourceId x2, duplicate-headlines, headline-length, sensitive-content):\n`);
for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);

if (failed.length === 0) {
  console.error("\nSELF-TEST FAILED: checks did not catch any of the deliberately broken cases.");
  process.exit(1);
}
