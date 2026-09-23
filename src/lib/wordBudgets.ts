// Shared word-budget targets, per the brief's Edition schema comments.
// Used by: the mock editorial stage (hard truncation), the AI write prompt
// (soft target), and checks/index.ts (code-level validation for the AI
// path — the brief requires budgets "enforced in the prompt AND validated
// in code," and only the prompt half existed until this was added).

export const WORD_BUDGETS = {
  lead: 350,
  brief: 80,
  inboxItem: 90,
  feedItem: 80,
  deepDive: 450,
} as const;

export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}
