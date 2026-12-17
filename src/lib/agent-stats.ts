/**
 * Agent byte telemetry, buffered.
 *
 * The middleware used to `INSERT` one `agent_api_stats` row per request. That is the single
 * biggest D1 write cost of a busy day: a page that polls `/changes` every two seconds writes
 * 43,200 rows a day by itself, and D1 bills rows written. Phase 3 folds a request into a
 * counter instead: samples are accumulated **in the isolate's memory** and flushed as one
 * `UPSERT` per `(agent, endpoint, method, status, 10-minute bucket)` — a day becomes at most
 * 144 buckets × the endpoints actually used, not one row per call.
 *
 * Two properties this module has to keep:
 *  - **It never breaks a request.** `record()` cannot throw, and a failed flush puts its rows
 *    back in the buffer instead of losing them.
 *  - **`/agent/stats` stays exact.** `mergeAgentTotals()` adds what is still buffered to what is
 *    stored, so a reader sees the calls it just made, not only the last flush.
 */

/** One rollup bucket. The flush interval and the bucket are the same number on purpose. */
export const STATS_BUCKET_MS = 10 * 60_000;

/** A single request as the middleware sees it. */
export interface StatsSample {
  agentId: string;
  endpoint: string;
  method: string;
  status: number;
  reqBytes: number;
  resBytes: number;
}

/** A rollup row: what one bucket of one endpoint holds. */
export interface StatsRow {
  agent_id: string;
  endpoint: string;
  method: string;
  status: number;
  bucket_start: string;
  calls: number;
  req_bytes: number;
  res_bytes: number;
  updated_at: string;
}

/** A per-agent total, the shape `GET /agent/stats` answers. */
export interface AgentTotal {
  agent_id: string;
  calls: number;
  req_bytes: number;
  res_bytes: number;
}

/** The start of the bucket `at` falls in, as the ISO string the row stores. */
export function bucketStart(at: number = Date.now()): string {
  return new Date(Math.floor(at / STATS_BUCKET_MS) * STATS_BUCKET_MS).toISOString();
}

function keyOf(row: { agent_id: string; endpoint: string; method: string; status: number; bucket_start: string }): string {
  return `${row.agent_id}\u0000${row.endpoint}\u0000${row.method}\u0000${row.status}\u0000${row.bucket_start}`;
}

/**
 * The in-memory buffer in front of `agent_api_stats_rollup`.
 *
 * `flushRows` receives rows that are ready to be written and is expected to answer only when the
 * write really happened; anything it throws is treated as "not written yet".
 */
export class AgentStatsBuffer {
  private pending = new Map<string, StatsRow>();
  private lastFlushAt = 0;
  private inFlight: Promise<number> | null = null;

  constructor(
    private readonly flushRows: (rows: StatsRow[]) => Promise<void>,
    private readonly clock: () => number = () => Date.now(),
  ) {
    this.lastFlushAt = this.clock();
  }

  /** Fold one request into its bucket. Never throws: telemetry is not worth a failed response. */
  record(sample: StatsSample): void {
    try {
      const at = this.clock();
      const row: StatsRow = {
        agent_id: sample.agentId,
        endpoint: sample.endpoint,
        method: sample.method,
        status: Number(sample.status) || 0,
        bucket_start: bucketStart(at),
        calls: 1,
        req_bytes: Math.max(0, Number(sample.reqBytes) || 0),
        res_bytes: Math.max(0, Number(sample.resBytes) || 0),
        updated_at: new Date(at).toISOString(),
      };
      const key = keyOf(row);
      const existing = this.pending.get(key);
      if (existing) {
        existing.calls += 1;
        existing.req_bytes += row.req_bytes;
        existing.res_bytes += row.res_bytes;
        existing.updated_at = row.updated_at;
      } else {
        this.pending.set(key, row);
      }
    } catch {
      // A malformed sample is dropped, never surfaced.
    }
  }

  /** What is buffered right now (diagnostics, tests and the `/agent/stats` merge). */
  pendingRows(): StatsRow[] {
    return [...this.pending.values()].map((row) => ({ ...row }));
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  get pendingCalls(): number {
    let calls = 0;
    for (const row of this.pending.values()) calls += row.calls;
    return calls;
  }

  /** True when the buffer has not been written for a full bucket (the middleware asks). */
  isDue(): boolean {
    return this.pending.size > 0 && this.clock() - this.lastFlushAt >= STATS_BUCKET_MS;
  }

  /**
   * Write the buffer as one round trip of UPSERTs.
   *
   * Concurrent callers share one flush: two requests finishing together must not both drain the
   * same rows and double-count them. `force` flushes regardless of the clock; the middleware
   * passes it on a Node host (which has no `waitUntil` and awaits the tail).
   */
  async flush(force = false): Promise<number> {
    if (this.inFlight) return this.inFlight;
    if (!force && !this.isDue()) return 0;
    if (this.pending.size === 0) {
      this.lastFlushAt = this.clock();
      return 0;
    }
    const rows = this.pendingRows();
    this.pending.clear();
    this.lastFlushAt = this.clock();
    this.inFlight = (async () => {
      try {
        await this.flushRows(rows);
        return rows.length;
      } catch {
        // Put them back, merged with anything recorded meanwhile, so the next flush writes them.
        for (const row of rows) {
          const key = keyOf(row);
          const current = this.pending.get(key);
          if (current) {
            current.calls += row.calls;
            current.req_bytes += row.req_bytes;
            current.res_bytes += row.res_bytes;
          } else {
            this.pending.set(key, row);
          }
        }
        return 0;
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }
}

/** The UPSERT each buffered row becomes; one statement per row inside one `batch()`. */
export function statsUpsertSql(): string {
  return `INSERT INTO agent_api_stats_rollup
            (agent_id, endpoint, method, status, bucket_start, calls, req_bytes, res_bytes, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(agent_id, endpoint, method, status, bucket_start) DO UPDATE SET
            calls      = agent_api_stats_rollup.calls + excluded.calls,
            req_bytes  = agent_api_stats_rollup.req_bytes + excluded.req_bytes,
            res_bytes  = agent_api_stats_rollup.res_bytes + excluded.res_bytes,
            updated_at = excluded.updated_at`;
}

/**
 * The stored totals plus the buffered ones, summed per agent.
 *
 * The stored rows arrive already grouped by agent (`SUM(...) GROUP BY agent_id`); the buffered
 * ones are still per bucket and are folded here. The answer is what the caller would have seen
 * from a row-per-request table, without the row per request.
 */
export function mergeAgentTotals(stored: AgentTotal[], pending: StatsRow[]): AgentTotal[] {
  const totals = new Map<string, AgentTotal>();
  for (const row of stored) {
    const agentId = String(row.agent_id ?? "");
    if (!agentId) continue;
    totals.set(agentId, {
      agent_id: agentId,
      calls: Number(row.calls ?? 0),
      req_bytes: Number(row.req_bytes ?? 0),
      res_bytes: Number(row.res_bytes ?? 0),
    });
  }
  for (const row of pending) {
    const entry = totals.get(row.agent_id) ?? { agent_id: row.agent_id, calls: 0, req_bytes: 0, res_bytes: 0 };
    entry.calls += row.calls;
    entry.req_bytes += row.req_bytes;
    entry.res_bytes += row.res_bytes;
    totals.set(row.agent_id, entry);
  }
  return [...totals.values()].sort((a, b) => b.calls - a.calls || a.agent_id.localeCompare(b.agent_id));
}
