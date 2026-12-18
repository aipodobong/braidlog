/** Bound SQL value. `Uint8Array` is what the D1 attachment fallback stores a BLOB as. */
export type SqlParam = string | number | null | Uint8Array;

export interface StatementSpec {
  sql: string;
  params?: SqlParam[];
}

export interface StorageAdapter {
  query<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  first<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T | null>;
  execute(sql: string, params?: SqlParam[]): Promise<{ changes: number }>;
  batch(statements: StatementSpec[]): Promise<unknown[]>;
}

export interface VectorMatch {
  id: string;
  score: number;
}

export interface VectorAdapter {
  upsert(id: string, text: string, metadata?: Record<string, string>): Promise<void>;
  search(query: string, topK?: number): Promise<VectorMatch[]>;
  delete(id: string): Promise<void>;
}

export interface AiAdapter {
  expandQuery(query: string): Promise<string[]>;
  summarize(content: string, prompt?: string): Promise<{ model: string; summary: string }>;
}
