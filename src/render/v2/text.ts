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

// Emoji are removed from printed text. They'd render from whatever emoji font
// the machine happens to have (Apple Color Emoji on a Mac; possibly none on a
// Linux CI runner, printing empty boxes), which breaks "identical output
// everywhere" — and a colour glyph is meaningless on a grayscale print.
// Only characters that display as emoji by default (Emoji_Presentation), or are
// explicitly forced into emoji style (U+FE0F) — so text symbols like © ® ™ stay.
const EMOJI = /(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}]|\u200D(?=\p{Extended_Pictographic}))+/gu;

export function stripEmoji(s: string): string {
  return s.replace(EMOJI, "").replace(/ {2,}/g, " ").replace(/ ([,.;:!?])/g, "$1").trim();
}

export function escapeHtml(s: string | undefined | null): string {
  return stripEmoji(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Plain text in, hyphenated + escaped HTML out. Words shorter than 7 letters
// aren't split (ragged-right text needs few break points; splitting short
// words like "be-fore" reads badly).
//
// URLs, emails and @handles are never hyphenated — a reader could type the
// hyphen. They still wrap (CSS overflow-wrap), just without one.
const NO_HYPHENS = /:\/\/|www\.|@|\/|\.[a-z]{2,}\b/i;

export function prose(s: string | undefined | null): string {
  const hyphenated = (s ?? "")
    .split(/(\s+)/)
    .map((token) => (/^\s+$/.test(token) || NO_HYPHENS.test(token) ? token : hyphenateSync(token, { minWordLength: 7 })))
    .join("");
  return escapeHtml(hyphenated);
}
