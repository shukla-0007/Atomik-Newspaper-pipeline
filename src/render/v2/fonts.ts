import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

// Fonts matched to the Figma design by rendering candidates under high-res
// crops of it (the board holds only images, no font metadata):
//   Playfair Display — masthead + headlines (high confidence)
//   Source Serif 4   — body, deks, captions (medium)
//   Inter            — labels, kickers, wire names (lower)
// All SIL OFL 1.1, so they may be embedded in the PDFs. Inlined as data: URLs
// so rendering never depends on the network or on fonts installed on the
// machine — output is identical on a Mac and on a Linux CI runner.

const require = createRequire(import.meta.url);

const FACES: { family: string; pkg: string; file: string; weight: number; style: "normal" | "italic" }[] = [
  { family: "Playfair Display", pkg: "@fontsource/playfair-display", file: "playfair-display-latin-700-normal.woff2", weight: 700, style: "normal" },
  { family: "Playfair Display", pkg: "@fontsource/playfair-display", file: "playfair-display-latin-800-normal.woff2", weight: 800, style: "normal" },
  { family: "Playfair Display", pkg: "@fontsource/playfair-display", file: "playfair-display-latin-900-normal.woff2", weight: 900, style: "normal" },
  { family: "Source Serif 4", pkg: "@fontsource/source-serif-4", file: "source-serif-4-latin-400-normal.woff2", weight: 400, style: "normal" },
  { family: "Source Serif 4", pkg: "@fontsource/source-serif-4", file: "source-serif-4-latin-400-italic.woff2", weight: 400, style: "italic" },
  { family: "Source Serif 4", pkg: "@fontsource/source-serif-4", file: "source-serif-4-latin-600-normal.woff2", weight: 600, style: "normal" },
  { family: "Source Serif 4", pkg: "@fontsource/source-serif-4", file: "source-serif-4-latin-700-normal.woff2", weight: 700, style: "normal" },
  { family: "Inter", pkg: "@fontsource/inter", file: "inter-latin-400-normal.woff2", weight: 400, style: "normal" },
  { family: "Inter", pkg: "@fontsource/inter", file: "inter-latin-500-normal.woff2", weight: 500, style: "normal" },
  { family: "Inter", pkg: "@fontsource/inter", file: "inter-latin-600-normal.woff2", weight: 600, style: "normal" },
  { family: "Inter", pkg: "@fontsource/inter", file: "inter-latin-700-normal.woff2", weight: 700, style: "normal" },
];

let cached: string | undefined;

export function fontFaceCss(): string {
  if (cached) return cached;
  cached = FACES.map((f) => {
    const path = require.resolve(`${f.pkg}/files/${f.file}`);
    const data = readFileSync(path).toString("base64");
    return `@font-face { font-family: "${f.family}"; font-style: ${f.style}; font-weight: ${f.weight}; font-display: block; src: url(data:font/woff2;base64,${data}) format("woff2"); }`;
  }).join("\n");
  return cached;
}
