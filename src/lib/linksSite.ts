import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { objectKeys, putObject, storageSettings } from "./storage.js";

// The edition's links page (render/v2/links.ts). Two ways to publish it, and
// off unless one is fully set up, so no QR code is ever printed for a page
// that won't exist:
//   - Cloudflare Pages (user decision, 2026-09-29 — Supabase Storage serves
//     HTML as plain text): each run's pages are written to LINKS_SITE_DIR and
//     the whole directory is deployed once after the last reader (a Pages
//     deployment replaces the site, so older pages stay in the directory until
//     they age out with the editions). Local runs.
//   - The website (LINKS_HOST=website; hosted runs, 2026-10-03): each page is
//     uploaded to storage as its reader is built (lib/storage.ts), and the
//     subscribers' website serves it at <LINKS_BASE_URL>/<slug>. Nothing to
//     deploy, so a run split across machines, or resumed after a crash, still
//     has every page.

export const LINKS_SITE_DIR = path.resolve("data/links-site");

export interface CloudflarePages {
  apiToken: string; // CLOUDFLARE_API_TOKEN — secret; needs "Cloudflare Pages: Edit"
  accountId: string; // CLOUDFLARE_ACCOUNT_ID
  project: string; // CLOUDFLARE_PAGES_PROJECT
}

export interface LinksSettings {
  baseUrl: string; // LINKS_BASE_URL, e.g. https://atomik-links.pages.dev or https://<website>/l
  host: "cloudflare" | "website";
  cloudflare?: CloudflarePages; // set when host is "cloudflare"
}

let warned = false;
export function linksSettings(): LinksSettings | undefined {
  const env = (name: string) => process.env[name]?.trim() || undefined;
  if (env("LINKS_HOST") === "website") {
    const baseUrl = env("LINKS_BASE_URL");
    const problem = !baseUrl ? "LINKS_BASE_URL not set" : !/^(https:\/\/[^/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$))/.test(baseUrl) ? "LINKS_BASE_URL must start with https:// (http://localhost only for local testing)" : !storageSettings() ? "SUPABASE_URL and SUPABASE_SECRET_KEY not set (the pages are served from storage)" : undefined;
    if (problem) {
      if (!warned) console.warn(`links page: ${problem} — off tonight (no numbers or QR codes printed)`);
      warned = true;
      return undefined;
    }
    return { baseUrl: baseUrl!.replace(/\/+$/, ""), host: "website" };
  }
  const values = { LINKS_BASE_URL: env("LINKS_BASE_URL"), CLOUDFLARE_API_TOKEN: env("CLOUDFLARE_API_TOKEN"), CLOUDFLARE_ACCOUNT_ID: env("CLOUDFLARE_ACCOUNT_ID"), CLOUDFLARE_PAGES_PROJECT: env("CLOUDFLARE_PAGES_PROJECT") };
  const missing = Object.entries(values).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length === 4) return undefined; // not set up: quietly off
  const problem = missing.length ? `${missing.join(", ")} not set` : !/^https:\/\/[^/]+/.test(values.LINKS_BASE_URL!) ? "LINKS_BASE_URL must start with https://" : undefined;
  if (problem) {
    if (!warned) console.warn(`links page: ${problem} — off tonight (no numbers or QR codes printed)`);
    warned = true;
    return undefined;
  }
  return {
    baseUrl: values.LINKS_BASE_URL!.replace(/\/+$/, ""),
    host: "cloudflare",
    cloudflare: { apiToken: values.CLOUDFLARE_API_TOKEN!, accountId: values.CLOUDFLARE_ACCOUNT_ID!, project: values.CLOUDFLARE_PAGES_PROJECT! },
  };
}

/** An unguessable page name per edition: the date plus 72 random bits. */
export function linksSlug(date: string): string {
  return `${date}-${randomBytes(9).toString("base64url").replace(/[-_]/g, "x").toLowerCase()}`;
}

/** The paper's own feedback form on the subscribers' website (user decision,
 *  2026-10-24), next to its links page: <site>/l/<slug> -> <site>/feedback/<slug>.
 *  Only when the website serves the links pages. */
export function feedbackPageUrl(s: LinksSettings, slug: string): string | undefined {
  return s.host === "website" ? new URL(`../feedback/${slug}`, `${s.baseUrl.replace(/\/+$/, "")}/`).toString() : undefined;
}

export async function writeLinksPage(slug: string, html: string, host: LinksSettings["host"] = "cloudflare"): Promise<string> {
  if (host === "website") {
    const storage = storageSettings()!; // linksSettings() checked it
    await putObject(storage, objectKeys.linksPage(slug), html, "text/html; charset=utf-8");
    return objectKeys.linksPage(slug);
  }
  await mkdir(LINKS_SITE_DIR, { recursive: true });
  const file = path.join(LINKS_SITE_DIR, `${slug}.html`);
  await writeFile(file, html);
  return file;
}

/** Deletes pages older than the editions' retention (EDITION_RETENTION_DAYS, default 30). */
export async function pruneLinksSite(days = Math.max(1, Math.floor(Number(process.env.EDITION_RETENTION_DAYS)) || 30)): Promise<number> {
  const names = await readdir(LINKS_SITE_DIR).catch(() => [] as string[]);
  const cutoff = Date.now() - days * 86_400_000;
  let removed = 0;
  for (const name of names.filter((n) => n.endsWith(".html"))) {
    const file = path.join(LINKS_SITE_DIR, name);
    if ((await stat(file)).mtimeMs < cutoff) {
      await unlink(file);
      removed++;
    }
  }
  return removed;
}

type Runner = (file: string, args: string[], opts: { env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number }) => Promise<unknown>;
const DEPLOY_TIMEOUT_MS = 180_000;

/** Why a deploy failed, in words: Wrangler's last lines, or that it was
 *  stopped for taking too long (it then prints nothing — the eighteenth run's
 *  failure said only "Command failed"). Exported for tests. */
export function deployFailure(err: unknown): string {
  const e = err as { stderr?: string; stdout?: string; message?: string; killed?: boolean; signal?: string | null };
  if (e.killed || e.signal === "SIGTERM") return `stopped after ${DEPLOY_TIMEOUT_MS / 1000}s without finishing`;
  const tail = (x?: string) => (x ?? "").split("\n").map((l) => l.trim()).filter(Boolean).slice(-3).join(" | ");
  return tail(e.stderr) || tail(e.stdout) || tail(e.message) || String(err);
}

/** Deploys LINKS_SITE_DIR to the Cloudflare Pages project with Wrangler
 *  (Cloudflare's CLI, fetched by npx). The token goes in the environment, never
 *  on the command line. A failed deploy is tried once more (user decision,
 *  2026-10-01: the eighteenth run's failed, and a second try by hand worked).
 *  Returns an error message, or undefined on success. */
export async function deployLinksSite(s: CloudflarePages, run: Runner = promisify(execFile) as Runner, attempts = 2): Promise<string | undefined> {
  const failures: string[] = [];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await run("npx", ["--yes", "wrangler@4", "pages", "deploy", LINKS_SITE_DIR, "--project-name", s.project, "--branch", "main", "--commit-dirty=true"], {
        env: { ...process.env, CLOUDFLARE_API_TOKEN: s.apiToken, CLOUDFLARE_ACCOUNT_ID: s.accountId },
        timeout: DEPLOY_TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
      });
      if (failures.length) console.warn(`links page: deployed on attempt ${attempt} (first failure: ${failures[0]})`);
      return undefined;
    } catch (err) {
      failures.push(deployFailure(err));
      if (attempt < attempts) console.warn(`links page: deploy failed (${failures[failures.length - 1]}) — trying once more`);
    }
  }
  return failures.map((f, i) => `attempt ${i + 1}: ${f}`).join("; ");
}
