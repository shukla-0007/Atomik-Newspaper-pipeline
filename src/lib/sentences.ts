// Sentence splitting, shared by the layout (whole-sentence trimming), the
// guards and the release gate, so they all agree on where a sentence ends.
//
// Intl.Segmenter ends a sentence after a title abbreviation: "…with Sen. Bernie
// Moreno." becomes "…with Sen." and "Bernie Moreno.", so the fit could keep the
// first half as if it were whole (R001, 2026-10-26: a card ended "with Sen.").
// A piece that ends in one of these titles is joined to the next.

const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });

// Titles that come before a name. "Jr." and "Sr." are left out: they follow a
// name and usually do end the sentence.
const TITLE_BEFORE_NAME = /(?:^|[\s(“"'])(?:Mr|Mrs|Ms|Mx|Dr|Prof|Sen|Sens|Rep|Reps|Gov|Lt|Gen|Col|Maj|Capt|Sgt|Cmdr|Adm|Rev|Hon|Pres|Supt|Det|Insp|Amb|St|Fr|Messrs)\.$/;

export function splitSentences(text: string): string[] {
  const out: string[] = [];
  for (const s of segmenter.segment(text)) {
    const piece = s.segment.trim();
    if (!piece) continue;
    if (out.length && TITLE_BEFORE_NAME.test(out[out.length - 1])) out[out.length - 1] += ` ${piece}`;
    else out.push(piece);
  }
  return out;
}

/** Printed text that stops mid-sentence: cut at a word ("…"), or ending on a
 *  title that must be followed by a name ("with Sen."). */
export function endsUnfinished(text: string): boolean {
  const t = text.trim();
  return /(…|\.\.\.)["”’)]?$/.test(t) || TITLE_BEFORE_NAME.test(t);
}
