// Splitting one run across machines (hosted runs, 2026-10-03): each reader
// belongs to one share, decided by a hash of their code — not their place in
// the list — so a reader activated mid-run, or a retry that sees a slightly
// different list, never moves anyone to another share.

/** FNV-1a: small, fast, the same everywhere. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function shardOf(readerCode: string, count: number): number {
  return hash(readerCode) % count;
}

/** "--shard 2/4" (0-based), else Cloud Run's task index and count, else one share. */
export function parseShard(flag?: string, taskIndex?: string, taskCount?: string): { index: number; count: number } {
  const [rawIndex, rawCount] = flag ? flag.split("/") : [taskIndex, taskCount];
  if (rawIndex === undefined || rawCount === undefined || rawCount.trim() === "") return { index: 0, count: 1 };
  const index = Number(rawIndex);
  const count = Number(rawCount);
  if (!Number.isInteger(index) || !Number.isInteger(count) || count < 1 || index < 0 || index >= count) {
    throw new Error(`shard "${flag ?? `${taskIndex}/${taskCount}`}" is invalid — use i/n with 0 <= i < n`);
  }
  return { index, count };
}
