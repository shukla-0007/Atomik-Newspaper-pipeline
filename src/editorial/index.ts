import type { Edition, Reader, SourceItem } from "../types/index.js";

// Stage 1 / Step 5: mock editorial stage (fixed/templated Edition, no LLM call).
// Stage 1.5 / Step 10: swap for real Claude API calls (cluster -> write -> fact-check).
// Not implemented yet — scaffold only (Step 1).
export async function buildEdition(
  _reader: Reader,
  _items: SourceItem[]
): Promise<Edition> {
  throw new Error("editorial.buildEdition: not implemented yet (Stage 1, Step 5)");
}
