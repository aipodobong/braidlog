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

/** Why a Workers AI transcription failed (the route maps this to an HTTP status + Korean message). */
export type TranscribeFailureCode = "rate_limited" | "model_failed";
export class TranscribeError extends Error {
  code: TranscribeFailureCode;
  constructor(code: TranscribeFailureCode, message: string) {
    super(message);
    this.name = "TranscribeError";
    this.code = code;
  }
}
export interface TranscribeOptions {
  mime: string;
  language?: string;
}
export interface TranscribeResult {
  text: string;
  model: string;
}
export interface AiAdapter {
  expandQuery(query: string): Promise<string[]>;
  summarize(content: string, prompt?: string): Promise<{ model: string; summary: string }>;
  /** Speech-to-text (Workers AI Whisper). Optional: a host without Workers AI omits it → 503. */
  transcribe?(audio: Uint8Array, opts: TranscribeOptions): Promise<TranscribeResult>;
}
