import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

// Fonts matched to the Figma design by rendering candidates under high-res
// crops of it (the board holds only images, no font metadata):
//   Playfair Display — masthead + headlines (high confidence)
//   Source Serif 4   — body, deks, captions (medium)
//   Inter            — labels, kickers, wire names (lower)
// plus Noto Sans Symbols 2 as the fallback for symbols those three lack
// (arrows, check marks, stars…). All SIL OFL 1.1, so they may be embedded.
//
// Everything is inlined as data: URLs so output never depends on the network
// or on fonts installed on the machine. That matters: a character missing
// from every listed font makes the browser borrow a system font (Georgia,
// Lucida Grande, Hiragino on a Mac), which a Linux CI runner won't have — so
// the same paper would print differently there. The stress test fails if
// any font outside these families gets embedded.
//
// The @font-face rules are taken from Fontsource's own CSS so each subset
// keeps its exact unicode-range; we keep the Latin + Latin Extended subsets
// (Latin Extended adds accented names and currency signs such as ₹).

const require = createRequire(import.meta.url);

const SOURCES: { pkg: string; css: string[]; subsets: RegExp }[] = [
  { pkg: "@fontsource/playfair-display", css: ["700.css", "800.css", "900.css"], subsets: /-latin(-ext)?-\d+-/ },
  { pkg: "@fontsource/source-serif-4", css: ["400.css", "400-italic.css", "600.css", "700.css"], subsets: /-latin(-ext)?-\d+-/ },
  { pkg: "@fontsource/inter", css: ["400.css", "500.css", "600.css", "700.css"], subsets: /-latin(-ext)?-\d+-/ },
  // Symbol fallbacks. Symbols 2 has check marks, stars, weather signs; its CSS
  // declares arrows but the glyphs aren't in the files, so (v1) Noto Sans
  // Symbols supplies arrows. Both verified by rendering, not by the declared ranges.
  { pkg: "@fontsource/noto-sans-symbols-2", css: ["400.css"], subsets: /-symbols-\d+-/ },
  { pkg: "@fontsource/noto-sans-symbols", css: ["400.css"], subsets: /-symbols-symbols-\d+-/ },
];

export const FONT_FAMILIES = ["Playfair Display", "Source Serif 4", "Inter", "Noto Sans Symbols 2", "Noto Sans Symbols"];

let cached: string | undefined;

export function fontFaceCss(): string {
  if (cached) return cached;
  const rules: string[] = [];
  for (const src of SOURCES) {
    const pkgDir = path.dirname(require.resolve(`${src.pkg}/package.json`));
    for (const cssFile of src.css) {
      const css = readFileSync(path.join(pkgDir, cssFile), "utf-8");
      for (const block of css.match(/@font-face\s*{[^}]*}/g) ?? []) {
        const file = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(block)?.[1];
        if (!file || !src.subsets.test(file)) continue;
        const data = readFileSync(path.join(pkgDir, "files", file)).toString("base64");
        rules.push(
          block
            .replace(/src:[^;]+;/, `src: url(data:font/woff2;base64,${data}) format("woff2");`)
            .replace(/font-display:[^;]+;/, "font-display: block;")
        );
      }
    }
  }
  if (rules.length === 0) throw new Error("no @font-face rules found in the Fontsource packages");
  cached = rules.join("\n");
  return cached;
}
