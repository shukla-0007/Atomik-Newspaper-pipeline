import { readdir } from "node:fs/promises";
import path from "node:path";
import type { Reader } from "../types/index.js";
import { loadActiveReaders, loadAllReaders } from "../lib/readers.js";
import type { IssueRecord, Store } from "./index.js";

// The original Stage 1 storage, unchanged in behavior: readers are
// hand-edited JSON files in data/readers/, and issues exist only as the
// output files the pipeline already writes to data/output/. Used whenever
// DATABASE_URL isn't set, so local runs keep working with zero setup.

export class FileStore implements Store {
  readonly kind = "files" as const;

  constructor(private readonly outDir: string) {}

  listReaders(opts: { activeOnly?: boolean } = {}): Promise<Reader[]> {
    return opts.activeOnly ? loadActiveReaders() : loadAllReaders();
  }

  // No database, so count distinct dates already on disk for this reader.
  // Reader codes are restricted to [A-Za-z0-9_-] (readers table check), so
  // they're safe inside the regex.
  async nextIssueNumber(readerCode: string, date: string): Promise<number> {
    const pattern = new RegExp(`^(\\d{4}-\\d{2}-\\d{2})-${readerCode}-edition\\.json$`);
    let entries: string[];
    try {
      entries = await readdir(path.resolve(this.outDir));
    } catch {
      entries = []; // outDir doesn't exist yet on a reader's very first run
    }
    const dates = new Set<string>([date]);
    for (const entry of entries) {
      const match = pattern.exec(entry);
      if (match) dates.add(match[1]);
    }
    return [...dates].sort().indexOf(date) + 1;
  }

  // Nothing extra to record: the pipeline already writes the edition,
  // checks, usage and audit files to data/output/.
  async saveIssue(_record: IssueRecord): Promise<void> {}

  async purgeExpired(): Promise<string> {
    return "retention: not applied (file store — local files are managed by hand)";
  }

  // A reader is done when their PDF for the date is on disk.
  async doneReaders(date: string): Promise<Set<string>> {
    const entries = await readdir(path.resolve(this.outDir)).catch(() => [] as string[]);
    const pattern = new RegExp(`^${date}-([A-Za-z0-9_-]+)\\.pdf$`);
    return new Set(entries.map((e) => pattern.exec(e)?.[1]).filter((c): c is string => Boolean(c)));
  }

  // No subscriptions without a database.
  async expireSubscriptions(): Promise<string[]> {
    return [];
  }

  // Shown on the website's account page, which needs the database; the run's profile.json has them.
  async saveDerivedInterests(): Promise<void> {}

  async close(): Promise<void> {}
}
