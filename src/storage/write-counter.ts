/**
 * A storage decorator that counts the rows a write actually wrote.
 *
 * The daily write budget has to be fed by every path — routes, the telemetry flush, a migration
 * helper — without each of them remembering to report. Wrapping the adapter once, at the
 * composition root (Worker and Node), is the only place where that cannot be forgotten: a
 * statement that writes goes through `execute()` or `batch()`, and a read never counts.
 *
 * The count is what the adapter reports (`changes` / `rows_written`), because that is what D1
 * bills: an `UPDATE` that matched nothing wrote nothing. The wrapper adds no behaviour of its own
 * and re-throws the adapter's errors untouched.
 */
import type { SqlParam, StatementSpec, StorageAdapter } from "./adapter.js";
import type { WriteBudget } from "../lib/write-budget.js";

export class CountingStorage implements StorageAdapter {
  constructor(
    private readonly inner: StorageAdapter,
    private readonly budget?: WriteBudget,
  ) {}

  /** The wrapped adapter, for the few callers that need a runtime-specific method. */
  get raw(): StorageAdapter {
    return this.inner;
  }

  query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    return this.inner.query<T>(sql, params);
  }

  first<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T | null> {
    return this.inner.first<T>(sql, params);
  }

  async execute(sql: string, params: SqlParam[] = []): Promise<{ changes: number }> {
    const result = await this.inner.execute(sql, params);
    this.budget?.noteRows(Number(result?.changes ?? 0) || 0);
    return result;
  }

  async batch(statements: StatementSpec[]): Promise<unknown[]> {
    const results = await this.inner.batch(statements);
    let written = 0;
    for (let i = 0; i < results.length; i += 1) {
      const entry = results[i] as { changes?: unknown } | undefined;
      if (entry && typeof entry === "object" && typeof entry.changes === "number") {
        written += Math.max(0, entry.changes);
      } else if (!/^\s*(select|with)\b/i.test(statements[i]?.sql ?? "")) {
        // A runtime that answers a batched write without a count still wrote something.
        written += 1;
      }
    }
    this.budget?.noteRows(written);
    return results;
  }
}
