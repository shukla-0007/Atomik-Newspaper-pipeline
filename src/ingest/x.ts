import { Client } from "@xdevplatform/xdk";
import type { Reader, SourceItem } from "../types/index.js";
import { stableHash } from "../lib/text.js";
import { normalizeXHandle, xSettings, type XSettings } from "./config.js";

// X ingestion, built ahead of having a real X_API_BEARER_TOKEN (per explicit
// instruction: build the engineering now, attach the credential later).
// Verified against the ACTUAL shipped SDK type definitions
// (node_modules/@xdevplatform/xdk/dist/index.d.ts), X's own endpoint docs, and
// a zero-spend fake-X-server run (stubbed fetch) — not the docs site alone.
// Every tunable (token, per-reader handles, caps, lookback, on/off switch)
// comes from .env via xSettings() in ./config.ts.
//
// Ungated by design: every function here degrades to "no items, a warning,
// no crash" rather than throwing, for reasons that apply now and after a
// token is attached:
//   1. a reader with no X handle simply has no X source.
//   2. X_INGEST_ENABLED must be "true" — mock runs are free by convention, so
//      real-money X calls need an explicit opt-in, same spirit as --ai.
//   3. a missing/bad token or any X failure must never take down a reader's
//      whole paper (a failed RSS feed warns and is skipped, not fatal).

// Estimates only, for the per-reader spend log line. Billed per resource
// RETURNED, and the same resource inside 24h is charged once, so these are an
// upper bound. Source: Project_Overview §4a (X pay-per-use pricing).
const PRICE_PER_POST_READ = 0.005;
const PRICE_PER_USER_READ = 0.01; // both the handle lookup and each followed account returned

// A protected/suspended/deleted followed account fails alone and is skipped.
// Several failures in a row means a rate limit or outage — stop spending.
const MAX_CONSECUTIVE_FAILURES = 5;

// Union-fetch cache, process-lifetime only (per the brief: "take the union
// of followed accounts across all readers and fetch each account's last-24h
// posts once, then fan the posts out" — the main X cost lever, since
// readers' follows overlap heavily). Persists across the sequential
// per-reader loop in run.ts within a single CLI invocation; resets on the
// next run. Stage 1 has no database, so — same honesty limitation already
// documented for the `date` CLI option — this is "once per run," not a
// truly persistent nightly cache; revisit if/when Stage 2 adds real storage.
// Requests are cached while in flight, not just when done: readers run in
// parallel (run.ts), and two readers following one account must still pay for
// its posts once.
const followingCache = new Map<string, Promise<{ id: string; username: string }[]>>(); // xHandle -> followed accounts
const postsCache = new Map<string, Promise<SourceItem[]>>(); // followed account id -> their recent posts (readerId left blank, filled in per-caller)
const failedAccounts = new Set<string>(); // account ids that already failed this run — don't retry them for every reader
const readHandles = new Set<string>(); // handles whose follow list was read this run

/** What a reader's X looks like (user decision, 2026-10-02: a reader without
 *  set interests gets them from "what their X walls look like and what they
 *  are consuming"): their bio, their own recent posts and reposts, and who
 *  they follow, with each account's bio. */
export interface XProfile {
  handle: string;
  name?: string;
  bio?: string;
  followed: { username: string; name?: string; bio?: string }[];
  ownPosts: string[];
}
const profiles = new Map<string, XProfile>(); // xHandle -> profile, filled when the follow list is read
const OWN_POSTS = 20; // one page of the reader's own timeline: ~$0.10 at $0.005 a post
const displayNames = new Map<string, string>(); // xHandle -> the account's display name (comes with the handle lookup — no extra call)

/** What one reader's X reads cost this run (an upper-bound estimate), saved with their paper. */
export interface XSpend {
  costUsd: number;
  accounts: number; // accounts read: the reader's own handle plus each followed account returned
  posts: number; // posts read and billed for this reader (others' already-fetched posts are free)
}
const spend = new Map<string, XSpend>(); // readerCode -> this run's X spend
/** This run's X spend for a reader; undefined when X wasn't read for them. */
export function xSpendFor(readerCode: string): XSpend | undefined {
  return spend.get(readerCode);
}
let notedDisabled = false;

let _client: Client | undefined;
function client(settings: XSettings): Client {
  // Lazy init, same reasoning as editorial/ai.ts's Anthropic client: env vars
  // load at CLI startup (run.ts), after this module's imports are evaluated
  // but before any function here actually runs.
  if (!_client) {
    // "Bearer token" = X's app-only credential (sent as `Authorization: Bearer …`);
    // read-only access to public data, which is all this pipeline needs. The
    // SDK's config field is literally `bearerToken`.
    if (!settings.bearerToken) throw new Error("X_API_BEARER_TOKEN not set");
    _client = new Client({ bearerToken: settings.bearerToken });
  }
  return _client;
}

function resolveXHandle(reader: Reader, settings: XSettings): string | undefined {
  // .env wins so handles can be changed in one visible place; the reader
  // record's own xHandle (the eventual Stage 2 home for this field) is the fallback.
  const fromEnv = settings.handles.get(reader.readerCode);
  if (fromEnv) return fromEnv;
  return reader.xHandle
    ? normalizeXHandle(reader.xHandle, `data/readers/${reader.readerCode}.json xHandle`)
    : undefined;
}

async function getFollowedAccounts(
  xHandle: string,
  settings: XSettings
): Promise<{ id: string; username: string }[]> {
  let pending = followingCache.get(xHandle);
  if (!pending) followingCache.set(xHandle, (pending = fetchFollowedAccounts(xHandle, settings)));
  return pending;
}

async function fetchFollowedAccounts(xHandle: string, settings: XSettings): Promise<{ id: string; username: string }[]> {
  const c = client(settings);
  // Bios come with the same calls (fields of the users already being read).
  const userRes = await c.users.getByUsername(xHandle, { userFields: ["name", "description"] });
  const userId = userRes.data?.id;
  if (!userId) throw new Error(`could not resolve X handle "${xHandle}" to a user id`);
  const displayName = userRes.data?.name?.trim();
  if (displayName) displayNames.set(xHandle, displayName);

  // ONE page, sized to the cap: billing is per followed account returned, so
  // this bounds the follow-read bill. X doesn't document the order results
  // come back in, so if a reader follows more than the cap, which accounts
  // make the cut is up to X.
  const page = await c.users.getFollowing(userId, { maxResults: settings.maxFollowedAccounts, userFields: ["name", "description"] });
  const accounts: { id: string; username: string }[] = [];
  const followed: XProfile["followed"] = [];
  for (const u of page.data ?? []) {
    if (u.id && u.username) {
      accounts.push({ id: u.id, username: u.username });
      followed.push({ username: u.username, name: u.name?.trim() || undefined, bio: u.description?.trim() || undefined });
    }
  }

  // The reader's own recent posts and reposts — what their wall looks like.
  // Best effort: without them the profile still has the bio and the follows.
  let ownPosts: string[] = [];
  try {
    const own = await c.users.getPosts(userId, { maxResults: OWN_POSTS, exclude: ["replies"], postFields: ["note_post"] });
    ownPosts = (own.data ?? []).map((p) => (p.notePost?.text ?? p.text ?? "").trim()).filter(Boolean);
  } catch (err) {
    console.warn(`ingest(x): @${xHandle}'s own posts couldn't be read (${String(err)})`);
  }
  profiles.set(xHandle, { handle: xHandle, name: displayName, bio: userRes.data?.description?.trim() || undefined, followed, ownPosts });

  readHandles.add(xHandle);
  return accounts;
}

/** The reader's X profile as read this run (undefined if their X wasn't read). */
export function xProfileFor(reader: Reader): XProfile | undefined {
  try {
    const handle = resolveXHandle(reader, xSettings());
    return handle ? profiles.get(handle) : undefined;
  } catch {
    return undefined;
  }
}

type UrlEntity = { url?: string | null; expandedUrl?: string | null; unwoundUrl?: string | null; title?: string | null; description?: string | null; images?: { url?: string | null; width?: number | null }[] | null };
type XMedia = { mediaKey?: string; type?: string; url?: string; previewImageUrl?: string };

/** A post's picture (step 2e): its own photo, else a video's still, else the
 *  preview image of the page it links to — credited to whoever it belongs to. */
export function postImage(handle: string, mediaKeys: string[], media: Map<string, XMedia>, urls: UrlEntity[]): SourceItem["image"] {
  const own = mediaKeys.map((k) => media.get(k)).filter((m): m is XMedia => Boolean(m));
  const photo = own.find((m) => m.type === "photo" && m.url)?.url ?? own.find((m) => m.previewImageUrl)?.previewImageUrl;
  if (photo) return { url: photo, credit: `@${handle} on X` };
  for (const u of urls) {
    const best = [...(u.images ?? [])].filter((i) => i.url).sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0];
    const dest = u.unwoundUrl ?? u.expandedUrl;
    if (best?.url && dest) {
      try {
        return { url: best.url, credit: new URL(dest).hostname.replace(/^www\./, "") };
      } catch {
        // an unparseable link: no credit to give, so no picture
      }
    }
  }
  return undefined;
}

// Replaces X's t.co short links with where they actually go, and appends the
// linked page's title/description (as X reports them) so the editorial stage
// sees what a short "look at this" post is pointing to. Marked as linked-page
// metadata, not the author's words.
function withLinkContext(text: string, urls: UrlEntity[]): string {
  let out = text;
  const linked: string[] = [];
  for (const u of urls) {
    const dest = u.unwoundUrl ?? u.expandedUrl;
    if (u.url && dest) out = out.split(u.url).join(dest);
    if (u.title || u.description) linked.push(`[Linked page: ${[u.title, u.description].filter(Boolean).join(" — ")}${dest ? ` (${dest})` : ""}]`);
  }
  return linked.length ? `${out}\n${linked.join("\n")}` : out;
}

async function getRecentPostsCached(
  account: { id: string; username: string },
  settings: XSettings
): Promise<{ posts: SourceItem[]; freshlyFetched: boolean }> {
  const cached = postsCache.get(account.id);
  if (cached) return { posts: await cached, freshlyFetched: false }; // the actual union-fetch saving: already pulled (or being pulled) for another reader this run
  const pending = fetchRecentPosts(account, settings);
  postsCache.set(account.id, pending);
  return { posts: await pending, freshlyFetched: true };
}

async function fetchRecentPosts(account: { id: string; username: string }, settings: XSettings): Promise<SourceItem[]> {
  const c = client(settings);
  const since = new Date(Date.now() - settings.lookbackHours * 60 * 60 * 1000).toISOString();
  // ONE page, sized to the cap — bounds the per-account post bill.
  const page = await c.users.getPosts(account.id, {
    startTime: since,
    maxResults: settings.maxPostsPerAccount,
    exclude: ["replies", "retweets"], // an account's own posts, not their reply/retweet noise
    // X returns only id + text by default, so everything else is requested:
    //   created_at — or every post's timestamp silently becomes "now"
    //   note_post  — "the full content of the Post, including text beyond 280
    //                characters" (X OpenAPI spec); `text` alone truncates long posts
    //   entities   — linked pages' title/description, extra source material for
    //                short posts that share an article. These are fields of the
    //                post itself; X's pricing page bills per resource returned and
    //                doesn't mention fields — confirm on the first live X test.
    //   attachments + media — the post's own photo or video still (step 2e). X's
    //                price list (checked 2026-09-30) has no charge for media reads.
    //   public_metrics — likes, reposts, replies, quotes: ranks the week's top
    //                posts (weekly paper, 2026-10-02); a field of the post itself.
    postFields: ["created_at", "note_post", "entities", "attachments", "public_metrics"],
    expansions: ["attachments.media_keys"],
    mediaFields: ["type", "url", "preview_image_url", "width", "height"],
  });
  const media = new Map(((page as { includes?: { media?: XMedia[] } }).includes?.media ?? []).filter((m) => m.mediaKey).map((m) => [m.mediaKey!, m]));

  const items: SourceItem[] = [];
  for (const post of page.data ?? []) {
    const body = post.notePost?.text ?? post.text;
    if (!post.id || !body) continue;
    items.push({
      id: stableHash("x", post.id),
      source: "x",
      readerId: "", // set per-reader by fetchXForReader below — the fetch itself is shared, the item copies aren't
      url: `https://x.com/${account.username}/status/${post.id}`,
      author: `@${account.username}`,
      publication: "X",
      publishedAt: post.createdAt ?? new Date().toISOString(),
      text: withLinkContext(body, post.notePost?.entities?.urls ?? post.entities?.urls ?? []),
      ...((image) => (image ? { image } : {}))(postImage(account.username, post.attachments?.mediaKeys ?? [], media, (post.notePost?.entities?.urls ?? post.entities?.urls ?? []) as UrlEntity[])),
      ...(post.publicMetrics ? { engagement: { likes: post.publicMetrics.likeCount ?? 0, reposts: post.publicMetrics.repostCount ?? 0, replies: post.publicMetrics.replyCount ?? 0, quotes: post.publicMetrics.quoteCount ?? 0 } } : {}),
    });
  }
  return items;
}

/** The reader's X account as X reported it this run — handle and display
 *  name — or undefined if their X feed wasn't read (no handle, X off, sample
 *  posts, or the lookup failed). */
export function xAccountFor(reader: Reader): { handle: string; name?: string } | undefined {
  try {
    const handle = resolveXHandle(reader, xSettings());
    return handle && readHandles.has(handle) ? { handle, name: displayNames.get(handle) } : undefined;
  } catch {
    return undefined;
  }
}

export async function fetchXForReader(reader: Reader): Promise<SourceItem[]> {
  try {
    const settings = xSettings();
    const handle = resolveXHandle(reader, settings);
    if (!handle) return []; // opt-in per reader — most won't have one set

    if (!settings.enabled) {
      if (!notedDisabled) {
        console.log(`ingest(x): X_INGEST_ENABLED is not "true" — skipping X (no X spend). Set it in .env to fetch.`);
        notedDisabled = true;
      }
      return [];
    }

    const followed = await getFollowedAccounts(handle, settings);
    const items: SourceItem[] = [];
    let postsBilled = 0;
    let failures = 0;
    let consecutiveFailures = 0;

    for (const account of followed) {
      if (failedAccounts.has(account.id)) continue;
      try {
        const { posts, freshlyFetched } = await getRecentPostsCached(account, settings);
        consecutiveFailures = 0;
        if (freshlyFetched) postsBilled += posts.length;
        for (const post of posts) items.push({ ...post, readerId: reader.readerCode });
      } catch (err) {
        // One bad account must not discard everything already fetched (and paid for).
        failedAccounts.add(account.id);
        failures++;
        consecutiveFailures++;
        console.warn(`ingest(x): skipping @${account.username} for reader ${reader.readerCode} (${String(err)})`);
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          console.warn(
            `ingest(x): ${MAX_CONSECUTIVE_FAILURES} failures in a row for reader ${reader.readerCode} — looks like a rate limit or outage, stopping X for this reader`
          );
          break;
        }
      }
    }

    const ownPosts = profiles.get(handle)?.ownPosts.length ?? 0;
    const estCost = PRICE_PER_USER_READ * (1 + followed.length) + PRICE_PER_POST_READ * (postsBilled + ownPosts);
    spend.set(reader.readerCode, { costUsd: estCost, accounts: 1 + followed.length, posts: postsBilled + ownPosts });
    console.log(
      `ingest(x): reader ${reader.readerCode} (@${handle}) — ${followed.length} followed accounts, ${items.length} posts` +
        `${failures > 0 ? `, ${failures} account(s) skipped` : ""}, est. cost <= $${estCost.toFixed(2)}`
    );
    return items;
  } catch (err) {
    // Same fault-tolerance the rest of ingestion already has (a failed RSS
    // feed warns and is skipped): a bad/missing token, a bad setting, a rate
    // limit, or any other X failure should never take down the reader's
    // whole paper.
    console.warn(`ingest(x): failed for reader ${reader.readerCode} (${String(err)}) — skipping X for this run`);
    return [];
  }
}
