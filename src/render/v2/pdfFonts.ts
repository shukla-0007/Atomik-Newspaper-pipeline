import { PDFDict, PDFDocument, PDFName } from "pdf-lib";

// Lists the fonts embedded in a rendered PDF, and flags any that aren't the
// bundled design fonts. A foreign font means some character wasn't in any
// bundled font (e.g. Devanagari or CJK text in a quoted post), so the
// browser borrowed a system font — output that would differ between a Mac
// and the Linux CI runner, or print as empty boxes there. Runs in Node (no
// Python), so the nightly pipeline can check every paper.

const BUNDLED = /^(?:[A-Z]{6}\+)?(PlayfairDisplay|SourceSerif4|Inter|NotoSansSymbols2?)-/;

// Names come from font dictionaries (BaseFont) AND font descriptors (FontName):
// Chrome embeds some borrowed fonts (seen: a Devanagari system font) as Type 3
// fonts with no BaseFont, whose name only appears in the descriptor. A font
// dictionary with no name at all is reported as "(unnamed font)" — every
// bundled font carries a name, so an unnamed one is foreign by definition.
export async function embeddedFonts(pdfBytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(pdfBytes);
  const names = new Set<string>();
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    const type = obj.get(PDFName.of("Type"));
    if (type === PDFName.of("Font")) {
      const base = obj.get(PDFName.of("BaseFont"));
      const subtype = obj.get(PDFName.of("Subtype"));
      if (base instanceof PDFName) names.add(base.decodeText());
      else if (subtype === PDFName.of("Type3")) names.add("(unnamed font)");
    } else if (type === PDFName.of("FontDescriptor")) {
      const name = obj.get(PDFName.of("FontName"));
      if (name instanceof PDFName) names.add(name.decodeText());
    }
  }
  return [...names].sort();
}

export async function foreignFonts(pdfBytes: Uint8Array): Promise<string[]> {
  return (await embeddedFonts(pdfBytes)).filter((f) => !BUNDLED.test(f));
}
