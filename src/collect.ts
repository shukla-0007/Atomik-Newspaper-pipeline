import { existsSync } from "node:fs";
import { fetchAllFeeds } from "./ingest/rss.js";
import { sharedFeeds } from "./ingest/config.js";
import { purgeCollected, saveCollected } from "./ingest/collected.js";
import { closePool, databaseConfigured } from "./db/client.js";
import { startJob } from "./lib/jobRuns.js";
import { runAlertChecks } from "./lib/notify.js";

// Collects the shared news feeds into the week's store (src/ingest/collected.ts).
// Run every 4 hours (user decision, 2026-10-02; .github/workflows/collect.yml)
// so the weekly paper sees the whole week — most feeds only hold hours to a
// couple of days. Free: RSS only, no Claude, no X. Also applies the store's
// retention (RAW_RETENTION_HOURS, 8 days by default).
//
//   npm run collect

if (existsSync(".env")) process.loadEnvFile();

const retentionHours = Number(process.env.RAW_RETENTION_HOURS?.trim() || 192);
// On GitHub Actions a local file would be thrown away with the runner: the database is required there.
if (process.env.GITHUB_ACTIONS === "true" && !databaseConfigured()) {
  console.error("collect: DATABASE_URL isn't set — add it (and DATABASE_CA_CERT) as repository secrets");
  process.exit(1);
}
const started = Date.now();
// COLLECT_HEALTHCHECK_URL (e.g. a healthchecks.io check): the one alarm that
// still rings if collection stops running altogether. Best effort.
const healthUrl = process.env.COLLECT_HEALTHCHECK_URL?.trim().replace(/\/+$/, "");
const ping = async (suffix: "" | "/fail") => {
  if (healthUrl) await fetch(`${healthUrl}${suffix}`, { method: "POST", signal: AbortSignal.timeout(10_000) }).catch((err) => console.warn(`health ping failed (${String(err)})`));
};
const job = await startJob("collect"); // the admin page's health panel (lib/jobRuns.ts)
try {
  const feeds = sharedFeeds();
  const { items, errors } = await fetchAllFeeds(feeds, "");
  const { added, total } = await saveCollected(items);
  const purged = await purgeCollected(retentionHours);
  console.log(`collect: ${total} item(s) from ${feeds.length - errors.length} of ${feeds.length} feed(s) — ${added} new; ${purged} older than ${retentionHours}h removed; ${databaseConfigured() ? "database" : "data/collected/items.json"}; ${Math.round((Date.now() - started) / 1000)}s`);
  for (const e of errors) console.warn(`collect: ${e.feed} failed: ${e.error}`);
  // Every feed failing means something is wrong with the job, not one feed.
  if (errors.length === feeds.length) process.exitCode = 1;
  await job.finish(process.exitCode ? "failed" : "ok", {
    items: total,
    added,
    feeds: feeds.length,
    failedFeeds: errors.map((e) => e.feed),
    purged,
    seconds: Math.round((Date.now() - started) / 1000),
  });
} catch (err) {
  console.error(`collect failed: ${String(err)}`);
  process.exitCode = 1;
  await job.finish("failed", { error: String(err) });
}
try {
  // Every 4 hours: email the operator about anything new that needs a look (lib/notify.ts).
  console.log(await runAlertChecks());
  await ping(process.exitCode ? "/fail" : "");
} finally {
  await closePool();
}
// A feed download can leave its connection open (seen 2026-10-02: one socket to
// a CDN kept the process alive after the work was done), which would hold a
// scheduled job open until it times out. Everything is finished here.
process.exit(process.exitCode ?? 0);
