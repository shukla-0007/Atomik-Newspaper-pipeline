import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { simpleParser } from "mailparser";
import type { SourceItem } from "../types/index.js";
import {
  isSensitiveOrPromotional,
  stableHash,
  stripHtml,
  stripQuotedReplies,
  stripSignature,
  stripTrackingLinks,
} from "../lib/text.js";

const FIXTURES_DIR = path.resolve("test-fixtures/emails");

// Stage 1 / Step 3: local email intake stub. Reads .eml test fixture files
// instead of a live Postmark/Gmail connection (Stage 2 concern). Applies the
// brief's "Filter (rules)" preprocessing before anything reaches the LLM:
// strip HTML/signatures/quoted replies/tracking links, drop OTP/receipt/
// payment mail entirely.
export async function ingestEmails(readerId: string): Promise<SourceItem[]> {
  let files: string[];
  try {
    files = (await readdir(FIXTURES_DIR)).filter((f) => f.endsWith(".eml"));
  } catch {
    return []; // no fixtures dir yet — not an error, just nothing to ingest
  }

  const items: SourceItem[] = [];
  let dropped = 0;

  for (const file of files) {
    const raw = await readFile(path.join(FIXTURES_DIR, file), "utf-8");
    const parsed = await simpleParser(raw);

    const subject = parsed.subject ?? "";
    const bodyRaw = parsed.text ?? (parsed.html ? stripHtml(parsed.html) : "");

    if (isSensitiveOrPromotional(subject, bodyRaw)) {
      dropped++;
      continue;
    }

    const cleaned = stripTrackingLinks(stripSignature(stripQuotedReplies(bodyRaw)));
    const publishedAt = (parsed.date ?? new Date()).toISOString();
    const fromAddr = parsed.from?.text ?? "unknown sender";

    items.push({
      id: stableHash("email", file, publishedAt),
      source: "email",
      readerId,
      author: fromAddr,
      publishedAt,
      title: subject,
      text: cleaned,
    });
  }

  if (dropped > 0) {
    console.warn(`ingest(email): dropped ${dropped} sensitive/promotional message(s)`);
  }

  return items;
}
