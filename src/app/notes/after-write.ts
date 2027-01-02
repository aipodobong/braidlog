import { sanitizeLogDetail } from "../http/log-redact.js";
import type { StorageAdapter } from "../../storage/adapter.js";
import { isTransientStorageError } from "../../storage/transient.js";
// What a write does *after* the row is committed: the wikilink graph, the mention inbox and the
// vector index.
//
// Those three used to run one after another before the response was built, so a save paid for
// three more D1 round trips (and an embedding) on top of the write itself — 1–4.2 s on staging
// while the note had already been stored. They are derived state: the note is correct without
// them, and the next read of the graph repair-path rebuilds what a lost pass would have written.
// So on Workers they are handed to `ctx.waitUntil` and the response leaves as soon as the row is
// committed. A Node/test host has no `waitUntil`; there the work is awaited, because a test that
// asserts an edge exists right after a PUT must still see it.

export type WriteStepLog = { step: string; ms: number };

export interface WriteTimer {
  /** Time one step and keep it for the final log line. */
  step<T>(name: string, work: () => Promise<T>): Promise<T>;
  /** A mark that is not a promise (auth, body parse, conflict check). */
  mark(name: string, ms: number): void;
  readonly steps: WriteStepLog[];
}

export function nowMs(): number {
  // `performance.now()` is monotonic and present on Workers and Node 22; Date.now is the fallback.
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

/** One timer per request: every stage of a write lands in a single log line. */
export function createWriteTimer(): WriteTimer {
  const steps: WriteStepLog[] = [];
  return {
    steps,
    mark(name, ms) {
      steps.push({ step: name, ms: Math.round(ms) });
    },
    async step(name, work) {
      const started = nowMs();
      try {
        return await work();
      } finally {
        steps.push({ step: name, ms: Math.round(nowMs() - started) });
      }
    },
  };
}

/**
 * Log one write's stages. A single JSON line per write keeps `wrangler tail` readable and lets the
 * gate measure "the response left at N ms, the tail work cost M ms" instead of guessing.
 */
export function logWriteTiming(route: string, id: string | null, timer: WriteTimer, extra?: Record<string, unknown>): void {
  // The test runner prints everything a suite logs; a timing line per write drowns the report.
  if (typeof process !== "undefined" && process.env?.VITEST) return;
  const total = timer.steps.reduce((sum, s) => sum + s.ms, 0);
  console.log(
    JSON.stringify({
      evt: "write.timing",
      route,
      id,
      total_ms: total,
      steps: timer.steps,
      ...(extra ?? {}),
    }),
  );
}

/**
 * Run work after the response where the runtime supports it, and in-line where it does not.
 *
 * Returns once the work is either registered with the runtime or finished locally, so a caller can
 * `await` it without ever waiting for the tail work on Workers.
 */
export async function afterResponse(c: unknown, work: Promise<unknown>): Promise<void> {
  const run = work.catch((err) => {
    console.error(JSON.stringify({ evt: "write.tail_failed", error: sanitizeLogDetail(err) }));
  });
  try {
    const ctx = (c as { executionCtx?: { waitUntil?: (p: Promise<unknown>) => void } }).executionCtx;
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(run);
      return;
    }
  } catch {
    // Hono throws when the runtime has no execution context (Node, tests): fall through and await.
  }
  await run;
}

/**
 * Queue the post-commit steps of a write, each timed, under one tail log line.
 *
 * A `null` step is a step this request does not need (the title did not change, the deployment has
 * no vector index); it is skipped rather than awaited as a no-op so the log shows only what ran.
 */
export async function scheduleWriteTail(
  c: unknown,
  route: string,
  id: string,
  timer: WriteTimer,
  steps: Array<[name: string, run: (() => Promise<unknown>) | null]>,
): Promise<void> {
  const work = (async () => {
    for (const [name, run] of steps) {
      if (!run) continue;
      await timer.step(name, run);
    }
    logWriteTiming(route, id, timer, { phase: "tail" });
  })();
  await afterResponse(c, work);
}

// Each step checks independently so a slow graph pass cannot enqueue an old embedding.
// Persist only a classification: provider errors may contain note text or credentials.
export async function runDerivedStep(
  storage: StorageAdapter,
  { id, version, content, guardContent }: { id: string; version: number; content: string; guardContent?: string },
  step: string,
  run: (current: { version: number; status: string }) => Promise<unknown>,
): Promise<void> {
  try {
    const current = await storage.first<{ version: number; status: string }>(
      "SELECT version, status FROM memos WHERE id = ? AND status != 'trashed' AND content = ?", [id, guardContent ?? content],
    );
    if (!current) return;
    version = current.version;
    await run(current);
  } catch (error) {
    const category = isTransientStorageError(error) ? "storage_unavailable" : "derived_step_failed";
    console.error("braidlog derived failure", step, version, category);
    await storage.execute(
      `INSERT INTO derived_failures (id, memo_id, version, step, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(memo_id, version, step) DO UPDATE SET
         attempts = attempts + 1, error = excluded.error, resolved_at = NULL`,
      [crypto.randomUUID(), id, version, step, category, new Date().toISOString()],
    ).catch(() => console.error("braidlog failure recording failed", step));
    return;
  }
  // A rebuild at a newer version supersedes unresolved work on the same derived data.
  await storage.execute(
    "UPDATE derived_failures SET resolved_at = ? WHERE memo_id = ? AND version <= ? AND step = ? AND resolved_at IS NULL",
    [new Date().toISOString(), id, version, step],
  ).catch(() => console.error("braidlog failure resolution failed", step));
}
