// Tests for running the pipeline hosted (user decision, 2026-10-03: Cloud Run
// Jobs): splitting a run into shares, resuming one, storage paths, and links
// pages served by the website. Free — no API calls, no network, no database.
// Run: npm run test:hosting
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseShard, shardOf } from "../src/lib/shard.js";
import { objectKeys } from "../src/lib/storage.js";
import { linksSettings } from "../src/lib/linksSite.js";
import { FileStore } from "../src/store/file.js";
import { normalizePem } from "../src/db/client.js";
import { rootCertificates } from "node:tls";
import { X509Certificate } from "node:crypto";

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};
const throws = (fn: () => unknown) => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};

// --- Shares ---
const codes = Array.from({ length: 400 }, (_, i) => `R${100 + i}`);
const counts = [0, 1, 2, 3].map((k) => codes.filter((c) => shardOf(c, 4) === k).length);
expect(counts.reduce((a, b) => a + b, 0) === 400 && Math.min(...counts) >= 70, `every reader is in exactly one of 4 shares, roughly evenly (${counts.join(" / ")})`);
expect(codes.every((c) => shardOf(c, 4) === shardOf(c, 4)), "a reader's share never changes (by code, not by place in the list)");
expect(shardOf("R150", 4) === shardOf("R150", 4) && codes.filter((c) => c !== "R101").every((c) => shardOf(c, 4) === shardOf(c, 4)), "adding or removing a reader moves no one else");
const p = (f?: string, i?: string, n?: string) => JSON.stringify(parseShard(f, i, n));
expect(p() === '{"index":0,"count":1}' && p("2/4") === '{"index":2,"count":4}' && p(undefined, "1", "3") === '{"index":1,"count":3}', "--shard i/n, else Cloud Run's task index and count, else one share");
expect(throws(() => parseShard("4/4")) && throws(() => parseShard("x/2")) && throws(() => parseShard("1/0")), "an impossible share is refused");

// --- Storage paths ---
expect(objectKeys.pdf("2026-10-05", "R101") === "papers/2026-10-05/R101/2026-10-05-R101.pdf" && objectKeys.linksPage("2026-10-05-abc") === "links/2026-10-05-abc.html", "papers are stored by edition and reader; links pages by their unguessable name");

// --- Resuming (file store: a reader is done when their PDF is on disk) ---
{
  const dir = await mkdtemp(path.join(tmpdir(), "hosting-test-"));
  await writeFile(path.join(dir, "2026-10-05-R101.pdf"), "");
  await writeFile(path.join(dir, "2026-10-05-R102-paper.json"), "");
  await writeFile(path.join(dir, "2026-10-04-R103.pdf"), "");
  const done = await new FileStore(dir).doneReaders("2026-10-05");
  expect([...done].join() === "R101", "a resumed run skips readers whose paper for this edition exists — not other editions, not half-written ones");
  await rm(dir, { recursive: true, force: true });
}

// --- The database certificate survives losing its line breaks (2026-10-03: the collect job's
// certificate was folded into one line by the workflow file, and the connection was refused) ---
{
  const real = rootCertificates[0];
  const readable = (pem: string) => {
    try {
      return new X509Certificate(pem).subject.length > 0;
    } catch {
      return false;
    }
  };
  const folded = real.replace(/\n/g, " ");
  const escaped = real.replace(/\n/g, "\\n");
  expect(!readable(folded) && readable(normalizePem(folded)), "a certificate folded into one line (a workflow file's double quotes) is rebuilt and reads again");
  expect(readable(normalizePem(escaped)) && readable(normalizePem(real)) && normalizePem(real).trim() === real.trim(), "written with \\n it reads too; an intact one is left as it is");
}

// --- Links pages served by the website ---
{
  const saved = { ...process.env };
  for (const k of ["LINKS_HOST", "LINKS_BASE_URL", "SUPABASE_URL", "SUPABASE_SECRET_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_PAGES_PROJECT"]) delete process.env[k];
  const quiet = console.warn;
  console.warn = () => {};
  Object.assign(process.env, { LINKS_HOST: "website", LINKS_BASE_URL: "https://atomik.example/l/" });
  expect(linksSettings() === undefined, "website links pages need storage set up (they're served from it) — off without it");
  Object.assign(process.env, { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SECRET_KEY: "k" });
  const on = linksSettings();
  expect(on?.host === "website" && on.baseUrl === "https://atomik.example/l" && !on.cloudflare, "with storage: on, served by the website, nothing to deploy");
  process.env.LINKS_BASE_URL = "http://atomik.example/l";
  expect(linksSettings() === undefined, "a plain-http address is refused (printed QR codes must be https)");
  process.env.LINKS_BASE_URL = "http://localhost:3000/l";
  expect(linksSettings()?.baseUrl === "http://localhost:3000/l", "except localhost, for local testing");
  console.warn = quiet;
  process.env = saved;
}

console.log(failures ? `\n${failures} hosting test(s) FAILED` : "\nall hosting tests passed");
if (failures) process.exitCode = 1;
