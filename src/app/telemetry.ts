/**
 * The two pieces of bookkeeping the API keeps on every request, built once per app instance.
 *
 * They live together because they share one flush moment (the telemetry middleware's tail): the
 * byte rollup is an `UPSERT` per bucket and the daily write count is one row per day, so a busy
 * minute costs a handful of rows instead of one per call. Both are best-effort — a storage that
 * refuses the write leaves the numbers in memory, and neither can fail a response.
 */
import { AgentStatsBuffer, statsUpsertSql } from "../lib/agent-stats.js";
import type { StatsRow } from "../lib/agent-stats.js";
import { WriteBudget, writeBudgetUpsertSql } from "../lib/write-budget.js";
import type { WriteBudgetRow } from "../lib/write-budget.js";
import type { AppDeps } from "./types.js";

export function createTelemetry(deps: AppDeps) {
  const budget =
    deps.writeBudget ??
    new WriteBudget({
      budget: deps.dailyWriteBudget,
      flush: async (row: WriteBudgetRow) => {
        await deps.storage.execute(writeBudgetUpsertSql(), [row.day, row.rows, row.budget, row.updated_at]);
      },
    });

  const statsBuffer = new AgentStatsBuffer(async (rows: StatsRow[]) => {
    await deps.storage.batch(
      rows.map((row) => ({
        sql: statsUpsertSql(),
        params: [
          row.agent_id,
          row.endpoint,
          row.method,
          row.status,
          row.bucket_start,
          row.calls,
          row.req_bytes,
          row.res_bytes,
          row.updated_at,
        ],
      })),
    );
  });

  let hydration: Promise<void> | null = null;

  /**
   * Read today's stored row once per isolate, so a restart continues the day's count instead of
   * believing it wrote nothing. A database without `0013` (a deploy token that cannot migrate)
   * answers with no table: the count then starts at zero and the breaker still works per isolate.
   */
  function ensureBudgetHydrated(): Promise<void> {
    if (!hydration) {
      hydration = (async () => {
        if (!budget.needsHydration) return;
        try {
          const row = await deps.storage.first<WriteBudgetRow>(
            "SELECT day, rows, budget, updated_at FROM d1_write_budget WHERE day = ?",
            [new Date().toISOString().slice(0, 10)],
          );
          budget.hydrate(row ?? null);
        } catch {
          budget.hydrate(null);
        }
      })().catch(() => {
        hydration = null;
      });
    }
    return hydration;
  }

  /** Write what is buffered: the rollup when its bucket is done, the day's count when it is due. */
  async function flushTelemetry(force = false): Promise<void> {
    // Adopt the day's stored count first, so the breaker decides on the day, not on this isolate.
    await ensureBudgetHydrated();
    // At 85% the byte rollup is the first bookkeeping write to stop: it is the largest of them
    // and losing a bucket of telemetry costs nothing a person can see.
    const jobs: Array<Promise<unknown>> = [budget.flush(force)];
    if (budget.allowsNonEssential()) jobs.push(statsBuffer.flush(force));
    await Promise.all(jobs);
  }

  return { statsBuffer, writeBudget: budget, ensureBudgetHydrated, flushTelemetry };
}
