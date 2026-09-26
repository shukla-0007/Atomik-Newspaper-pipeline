import { createRequire } from "node:module";

// Text helpers for the layout. Hyphenation is done here, in code, rather
// than with CSS `hyphens: auto`: Chromium's CSS hyphenation depends on
// dictionaries the headless browser on a Linux CI runner may not have, which
// would make the same paper break lines differently there than on a Mac.
// Soft hyphens (U+00AD) are invisible unless a line actually breaks there.

const require = createRequire(import.meta.url);
const { hyphenateSync } = require("hyphen/en-us") as {
  hyphenateSync: (text: string, options?: { minWordLength?: number }) => string;
};

export function escapeHtml(s: string | undefined | null): string {
  return (s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Plain text in, hyphenated + escaped HTML out. Words shorter than 7 letters
// aren't split (ragged-right text needs few break points; splitting short
// words like "be-fore" reads badly).
export function prose(s: string | undefined | null): string {
  return escapeHtml(hyphenateSync(s ?? "", { minWordLength: 7 }));
}
