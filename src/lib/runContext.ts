import { AsyncLocalStorage } from "node:async_hooks";
import { format } from "node:util";

// Per-reader context for a run where readers are built in parallel (user
// decision, 2026-10-02: 100 readers a night, with stage timings). It follows
// each reader's work through every await, so deep code can record a stage's
// time or log a line without being handed anything:
//   - timed("write", fn) adds fn's wall-clock time to the reader's "write" stage;
//   - console output inside a reader's work is prefixed "[R007] ", so twelve
//     readers' logs interleaved in one terminal stay readable.

export interface StageTime {
  stage: string;
  ms: number;
}

interface Context {
  label: string;
  timings: StageTime[];
}

const als = new AsyncLocalStorage<Context>();

/** Runs `fn` as one reader's work; returns its result and the stage timings it recorded. */
export async function withReader<T>(label: string, fn: () => Promise<T>): Promise<{ result: T; timings: StageTime[] }> {
  const ctx: Context = { label, timings: [] };
  const result = await als.run(ctx, fn);
  return { result, timings: ctx.timings };
}

/** The current reader's stage timings so far (empty outside a reader). */
export function currentTimings(): StageTime[] {
  return als.getStore()?.timings ?? [];
}

/** Times `fn` as `stage` for the current reader (repeats of a stage add up). */
export async function timed<T>(stage: string, fn: () => Promise<T>): Promise<T> {
  const ctx = als.getStore();
  const started = performance.now();
  try {
    return await fn();
  } finally {
    if (ctx) {
      const ms = performance.now() - started;
      const known = ctx.timings.find((t) => t.stage === stage);
      if (known) known.ms += ms;
      else ctx.timings.push({ stage, ms });
    }
  }
}

/** "2m 05s", "41s", "0.4s". */
export function formatMs(ms: number): string {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** "ingest 32s · pictures 25s · write 2m 10s" */
export function timingsLine(timings: StageTime[]): string {
  return timings.map((t) => `${t.stage} ${formatMs(t.ms)}`).join(" · ");
}

// Every console line of the run, kept for the run log file (run.ts writes it;
// the run report reads it).
const captured: string[] = [];
export function capturedLog(): string[] {
  return captured;
}

let installed = false;
/** Prefixes every console line written during a reader's work with "[label] ". Install once. */
export function prefixConsoleWithReader(): void {
  if (installed) return;
  installed = true;
  for (const method of ["log", "warn", "error"] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      const label = als.getStore()?.label;
      const text = label ? format(...args).split("\n").map((line) => (line ? `[${label}] ${line}` : line)).join("\n") : format(...args);
      captured.push(text);
      original(text);
    };
  }
}
