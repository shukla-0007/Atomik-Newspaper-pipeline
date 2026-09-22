import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Reader } from "../types/index.js";

// Stage 1 / Step 4: local reader record. A hand-edited JSON file per reader,
// standing in for what concierge onboarding will populate for the pilot
// (see Project_Overview.md §2.2 for why this isn't a self-serve form yet).

const READERS_DIR = path.resolve("data/readers");

const REQUIRED_FIELDS: (keyof Reader)[] = [
  "readerCode",
  "name",
  "plusAddress",
  "timeZone",
  "interests",
  "topicsToSkip",
  "tone",
  "youtubeChannelIds",
  "status",
  "forwardConfirmed",
];

function validate(raw: unknown, file: string): Reader {
  if (typeof raw !== "object" || raw === null) {
    throw new Error(`reader record ${file} is not a JSON object`);
  }
  const missing = REQUIRED_FIELDS.filter((f) => !(f in (raw as Record<string, unknown>)));
  if (missing.length > 0) {
    throw new Error(`reader record ${file} is missing field(s): ${missing.join(", ")}`);
  }
  return raw as Reader;
}

export async function loadReader(readerCode: string): Promise<Reader> {
  const file = `${readerCode}.json`;
  const raw = JSON.parse(await readFile(path.join(READERS_DIR, file), "utf-8"));
  return validate(raw, file);
}

export async function loadAllReaders(): Promise<Reader[]> {
  const files = (await readdir(READERS_DIR)).filter((f) => f.endsWith(".json"));
  const readers = await Promise.all(
    files.map(async (file) => {
      const raw = JSON.parse(await readFile(path.join(READERS_DIR, file), "utf-8"));
      return validate(raw, file);
    })
  );
  return readers;
}

export async function loadActiveReaders(): Promise<Reader[]> {
  const all = await loadAllReaders();
  return all.filter((r) => r.status === "active");
}
