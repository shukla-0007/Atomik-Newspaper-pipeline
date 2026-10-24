// Real usage/cost tracking — the brief requires "Log usage for every call
// into the Issues table (cost per paper)." Until now every run just printed
// "check your Anthropic console" instead of actually measuring. This
// replaces that guess with real numbers captured from response.usage.
//
// Pricing verified 2026-06-24 via the claude-api skill's authoritative
// pricing table (Anthropic first-party API rates) — NOT assumed:
//   Claude Opus 5 (claude-opus-5):       $5.00 / $25.00 per 1M input/output
//   Claude Sonnet 5 (claude-sonnet-5):  $2.00 / $10.00 per 1M input/output
//   Claude Haiku 4.5 (claude-haiku-4-5): $1.00 / $5.00 per 1M input/output
// Cache write/read are documented as approximate multipliers on the base
// input rate (~1.25x for a cache write, ~0.1x for a cache read) rather than
// separately published per-model rates — flagged as approximate, not exact.

export interface ApiCallUsage {
  stage: string; // e.g. "select", "write", "factcheck:page3.feeds.2"
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  webSearches?: number; // Claude web search requests, billed per search on top of tokens
}

interface ModelPricing {
  input: number; // $ per 1M input tokens
  output: number; // $ per 1M output tokens
}

const PRICING: Record<string, ModelPricing> = {
  "claude-opus-5": { input: 5.0, output: 25.0 },
  "claude-sonnet-5": { input: 2.0, output: 10.0 },
  "claude-haiku-4-5": { input: 1.0, output: 5.0 },
  // Added 2026-10-01 for the picture desk (claude-api skill pricing table,
  // cached 2026-09-25): Sonnet 5.5 judges pictures; the others are models a
  // refused request may fall back to, priced at the model that answered.
  "claude-sonnet-5-5": { input: 2.0, output: 10.0 },
  "claude-opus-5-5": { input: 4.0, output: 20.0 },
  "claude-opus-4-8": { input: 5.0, output: 25.0 },
};

// Web search: $10 per 1,000 searches, plus the tokens (Claude web search tool docs, checked 2026-10-01).
const WEB_SEARCH_USD = 0.01;

/** Whether a model has a price here (a fallback model might not). */
export function isPriced(model: string): boolean {
  return model in PRICING;
}

const CACHE_WRITE_MULTIPLIER = 1.25; // documented as approximate
const CACHE_READ_MULTIPLIER = 0.1; // documented as approximate

export function costForCall(u: ApiCallUsage): number {
  const p = PRICING[u.model];
  if (!p) {
    throw new Error(`usage: no pricing entry for model "${u.model}" — add it to PRICING in src/lib/usage.ts`);
  }
  const inputCost = (u.inputTokens / 1_000_000) * p.input;
  const outputCost = (u.outputTokens / 1_000_000) * p.output;
  const cacheWriteCost = (u.cacheCreationInputTokens / 1_000_000) * p.input * CACHE_WRITE_MULTIPLIER;
  const cacheReadCost = (u.cacheReadInputTokens / 1_000_000) * p.input * CACHE_READ_MULTIPLIER;
  return inputCost + outputCost + cacheWriteCost + cacheReadCost + (u.webSearches ?? 0) * WEB_SEARCH_USD;
}

export interface StageSpend {
  calls: number;
  costUsd: number;
  webSearches: number;
  models: string[];
}

export interface UsageSummary {
  calls: ApiCallUsage[];
  totalCostUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheCreationTokens: number;
  totalCacheReadTokens: number;
  byModel: Record<string, { calls: number; costUsd: number }>;
  // Per pipeline stage ("select", "write", "factcheck", "pictures", …), for the
  // admin page's spending panel (user decision, 2026-10-24).
  byStage: Record<string, StageSpend>;
}

/** The pipeline stage a call belongs to: "factcheck:page3.feeds.2" -> "factcheck". */
export function stageOf(stage: string): string {
  return stage.split(":")[0].trim() || "other";
}

export function summarizeUsage(calls: ApiCallUsage[]): UsageSummary {
  const byModel: Record<string, { calls: number; costUsd: number }> = {};
  const byStage: Record<string, StageSpend> = {};
  let totalCostUsd = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheCreationTokens = 0;
  let totalCacheReadTokens = 0;

  for (const call of calls) {
    const cost = costForCall(call);
    totalCostUsd += cost;
    totalInputTokens += call.inputTokens;
    totalOutputTokens += call.outputTokens;
    totalCacheCreationTokens += call.cacheCreationInputTokens;
    totalCacheReadTokens += call.cacheReadInputTokens;
    byModel[call.model] ??= { calls: 0, costUsd: 0 };
    byModel[call.model].calls += 1;
    byModel[call.model].costUsd += cost;
    const stage = (byStage[stageOf(call.stage)] ??= { calls: 0, costUsd: 0, webSearches: 0, models: [] });
    stage.calls += 1;
    stage.costUsd += cost;
    stage.webSearches += call.webSearches ?? 0;
    if (!stage.models.includes(call.model)) stage.models.push(call.model);
  }

  return { calls, totalCostUsd, totalInputTokens, totalOutputTokens, totalCacheCreationTokens, totalCacheReadTokens, byModel, byStage };
}
