import type { CheckResult, FactCheckStats, Reader, SourceItem } from "../types/index.js";
import type { Paper } from "../render/v2/types.js";
import type { UsageSummary } from "../lib/usage.js";
import type { XSpend } from "../ingest/x.js";
import { databaseConfigured } from "../db/client.js";
import { FileStore } from "./file.js";
import { PostgresStore } from "./postgres.js";

// The brief's "thin repository layer": everything the pipeline reads or
// records about readers and nightly issues goes through this interface, so
// the storage behind it can change without touching the pipeline.
//
//   DATABASE_URL set   -> PostgresStore (Supabase in production, docker-compose locally)
//   DATABASE_URL unset -> FileStore (the original local JSON files; zero setup)

export type IssueStatus = "built" | "fallback" | "failed";

export interface IssueRecord {
  readerCode: string;
  date: string; // YYYY-MM-DD
  issueNumber?: number;
  status: IssueStatus;
  fallbackReason?: string;
  pageCount?: number;
  pdfPath?: string;
  pdfObject?: string; // hosted runs: the PDF's place in storage (lib/storage.ts)
  linksUrl?: string; // the edition's links page
  checks?: CheckResult[];
  factCheck?: FactCheckStats;
  usage?: UsageSummary;
  xSpend?: XSpend; // X's cost for this paper (an upper-bound estimate)
  paper?: Paper; // the fitted content that was printed
  items?: SourceItem[]; // raw items this issue was built from (short retention)
}

export interface Store {
  readonly kind: "files" | "postgres";
  listReaders(opts?: { activeOnly?: boolean }): Promise<Reader[]>;
  // Issue number for this reader's edition on `date`: 1 + the number of
  // earlier dates they already got a paper for. Re-running a night keeps its number.
  nextIssueNumber(readerCode: string, date: string): Promise<number>;
  // Idempotent per reader + date: re-running a night overwrites that night's record.
  saveIssue(record: IssueRecord): Promise<void>;
  // Applies retention rules; returns a one-line summary for the run log.
  purgeExpired(): Promise<string>;
  // Readers whose paper for `date` is done — built or fallback, and (hosted
  // runs) safely in storage — so a resumed run skips them.
  doneReaders(date: string, stored: boolean): Promise<Set<string>>;
  // Subscriptions whose paid period has ended stop getting papers: the reader
  // goes back to 'pending' until it's renewed. Returns the reader codes.
  expireSubscriptions(): Promise<string[]>;
  // The topics worked out from a reader's X, so their account page can show them.
  saveDerivedInterests(readerCode: string, interests: string[]): Promise<void>;
  close(): Promise<void>;
}

export function openStore(outDir = "data/output"): Store {
  return databaseConfigured() ? new PostgresStore() : new FileStore(outDir);
}
