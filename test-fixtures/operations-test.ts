// Tests for what the admin page's health and spending panel reads (user
// decision, 2026-10-24): each paper's Claude cost split by pipeline stage, and
// job heartbeats that never stop a job. Free — no API calls, no network, no database.
// Run: npm run test:operations
import { costForCall, stageOf, summarizeUsage, type ApiCallUsage } from "../src/lib/usage.js";
import { startJob, unrecordedJob } from "../src/lib/jobRuns.js";
import { xSpendFor } from "../src/ingest/x.js";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

// --- Stages ---
expect(stageOf("factcheck:page3.feeds.2") === "factcheck" && stageOf("write") === "write" && stageOf("pictures:slot 4:search") === "pictures", "a call's stage is the part before the first colon");
expect(stageOf("") === "other" && stageOf(" :x") === "other", "a call without a stage is counted as other, not lost");

const call = (stage: string, model: string, inputTokens: number, outputTokens: number, webSearches = 0): ApiCallUsage => ({
  stage,
  model,
  inputTokens,
  outputTokens,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  webSearches,
});
const calls = [
  call("select", "claude-haiku-4-5", 40_000, 3_000),
  call("write", "claude-opus-5", 60_000, 9_000),
  call("factcheck:page1.lead", "claude-sonnet-5", 4_000, 400),
  call("factcheck:page3.feeds.0", "claude-haiku-4-5", 2_000, 200),
  call("factcheck:page3.feeds.1", "claude-haiku-4-5", 2_000, 200),
  call("pictures:search", "claude-haiku-4-5", 8_000, 500, 3),
  call("pictures:judge", "claude-sonnet-5-5", 12_000, 800),
];
const u = summarizeUsage(calls);
const stages = Object.keys(u.byStage).sort();
expect(JSON.stringify(stages) === JSON.stringify(["factcheck", "pictures", "select", "write"]), `calls are grouped into their stages (${stages.join(", ")})`);
const stageTotal = Object.values(u.byStage).reduce((n, s) => n + s.costUsd, 0);
expect(near(stageTotal, u.totalCostUsd), `the stages add up to the paper's total ($${stageTotal.toFixed(4)} = $${u.totalCostUsd.toFixed(4)})`);
expect(u.byStage.factcheck.calls === 3 && JSON.stringify(u.byStage.factcheck.models) === JSON.stringify(["claude-sonnet-5", "claude-haiku-4-5"]), "a stage counts its calls and the models it used");
expect(u.byStage.pictures.webSearches === 3 && near(u.byStage.pictures.costUsd, costForCall(calls[5]) + costForCall(calls[6])), "web searches are counted in the picture desk's cost");
expect(Object.keys(summarizeUsage([]).byStage).length === 0, "a paper with no Claude calls has no stages");

// --- Heartbeats ---
const savedUrl = process.env.DATABASE_URL;
delete process.env.DATABASE_URL;
const job = await startJob("collect", { test: true });
expect(job === unrecordedJob, "without a database a job records nothing");
let threw = false;
await job.finish("ok").catch(() => (threw = true));
expect(!threw, "finishing an unrecorded job never throws");
if (savedUrl !== undefined) process.env.DATABASE_URL = savedUrl;

// --- X spend ---
expect(xSpendFor("R000") === undefined, "a reader X wasn't read for has no X spend (nothing saved, not $0)");

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
