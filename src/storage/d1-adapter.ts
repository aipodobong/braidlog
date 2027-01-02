import { withStorageRetry } from "./transient.js";
import type { SqlParam, StatementSpec, StorageAdapter, VectorAdapter, VectorMatch } from "./adapter.js";

export class D1StorageAdapter implements StorageAdapter {
  constructor(private readonly db: D1Database) {}

  async query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    return withStorageRetry(async () => {
      const stmt = this.db.prepare(sql).bind(...params);
      const res = await stmt.all<T>();
      return res.results ?? [];
    });
  }

  async first<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T | null> {
    return withStorageRetry(async () => {
      const stmt = this.db.prepare(sql).bind(...params);
      const row = await stmt.first<T>();
      return row ?? null;
    });
  }

  /**
   * How many rows a write actually wrote.
   *
   * D1's `meta.changes` is not dependable for an UPDATE (the live demo answered a successful PUT
   * with `changes: 0`), while `meta.rows_written` is the field D1 documents for exactly this.
   * But `rows_written` counts index writes too: measured on staging (2026-12-19), a one-row
   * UPDATE on `mentions` answered `changes: 1, rows_written: 2` (its UNIQUE index entry is a
   * second written row), and that made `POST /api/v1/inbox/ack` report `acked: 2` for one
   * mention. So `changes` wins whenever it is non-zero, and `rows_written` remains the fallback
   * for the older `changes: 0` quirk.
   */
  private static wrote(meta: { changes?: number; rows_written?: number } | undefined): number {
    if (!meta) return 0;
    if (typeof meta.changes === "number" && meta.changes > 0) return meta.changes;
    if (typeof meta.rows_written === "number") return meta.rows_written;
    return meta.changes ?? 0;
  }

  async execute(sql: string, params: SqlParam[] = []): Promise<{ changes: number }> {
    const stmt = this.db.prepare(sql).bind(...params);
    const res = await stmt.run();
    return { changes: D1StorageAdapter.wrote(res.meta) };
  }

  async batch(statements: StatementSpec[]): Promise<unknown[]> {
    const prepared = statements.map((s) => this.db.prepare(s.sql).bind(...(s.params ?? [])));
    const results = await this.db.batch(prepared);
    // Mirror NodeSqliteAdapter: a SELECT yields its rows, a write yields `{ changes }`.
    // (Callers relied on rows before; without the count a batched optimistic lock could not
    // tell "update applied" from "row vanished" and would silently answer 200.)
    return results.map((r, i) =>
      /^\s*(select|with)\b/i.test(statements[i].sql) ? (r.results ?? []) : { changes: D1StorageAdapter.wrote(r.meta) },
    );
  }
}

export class CloudflareVectorAdapter implements VectorAdapter {
  constructor(
    private readonly index: VectorizeIndex,
    private readonly ai: Ai,
    private readonly model = "@cf/qwen/qwen3-embedding-0.6b",
    private readonly storage?: StorageAdapter,
  ) {}

  private async embed(text: string): Promise<number[]> {
    const res = (await this.ai.run(this.model as Parameters<Ai["run"]>[0], {
      text: [text.slice(0, 4000)],
    })) as { data?: number[][] };
    return res.data?.[0] ?? [];
  }

  async upsert(id: string, text: string, metadata?: Record<string, string>): Promise<void> {
    const values = await this.embed(text);
    if (values.length === 0) throw new Error("empty_embedding");
    // Embedding is a remote call. A newer edit may have landed since the tail's first check.
    if (this.storage && metadata?.version) {
      const current = await this.storage.first<{ version: number }>(
        "SELECT version FROM memos WHERE id = ? AND status != 'trashed'", [id],
      );
      if (!current || String(current.version) !== metadata.version) return;
    }
    await this.index.upsert([{ id, values, metadata }]);
  }

  async search(query: string, topK = 5): Promise<VectorMatch[]> {
    const values = await this.embed(query);
    if (values.length === 0) return [];
    const res = await this.index.query(values, { topK, returnMetadata: "none" });
    return (res.matches ?? []).map((m) => ({ id: m.id, score: m.score }));
  }

  async delete(id: string): Promise<void> {
    await this.index.deleteByIds([id]);
  }
}
