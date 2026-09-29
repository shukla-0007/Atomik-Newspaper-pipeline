import { hasUnprintableScript } from "../editorial/v2/shared.js";

/** The name a paper is printed for ("Printed for …" on pages 1 and 4): the
 *  reader's X account's own display name when their X feed was read, else the
 *  reader record's name. (User decision, 2026-09-29: a test paper built from
 *  someone else's X handle was headed with the reader's own name.) Emoji are
 *  dropped; a name the bundled fonts can't print falls back to the @handle. */
export function printedForName(readerName: string, x?: { handle: string; name?: string }): string {
  if (!x) return readerName;
  const cleaned = (x.name ?? "")
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}︎️‍]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned && !hasUnprintableScript(cleaned) ? cleaned : `@${x.handle}`;
}
