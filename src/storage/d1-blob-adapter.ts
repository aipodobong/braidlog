/**
 * Tier 3: D1 (SQLite) attachment fallback, used when no R2 bucket is bound.
 *
 * R2 activation needs a Cloudflare dashboard checkout, so a deployment with only D1 still
 * needs photos to work. This adapter stores each file as one row in the `files` table
 * (`key`, `content_type`, `size`, `data BLOB`, `created_at`) and works over any
 * `StorageAdapter` (Cloudflare D1, Node SQLite, libsql).
 *
 * D1 rows carry a ~2 MB BLOB ceiling and the free plan has 5 GB, so the store is photos-only
 * and enforces its own quota: 1.5 MiB per file (`payload_too_large`) and 1 GiB in total
 * (`storage_limit_exceeded`). When R2 is later bound the Worker passes `R2BlobAdapter` as
 * `deps.blob` and this fallback is never constructed.
 */
import { D1_BLOB_MAX_FILE_BYTES, D1_BLOB_MAX_TOTAL_BYTES } from "../app/constants.js";
import type { SqlParam, StorageAdapter } from "./adapter.js";
import { BlobLimitError, type BlobAdapter, type BlobObject } from "./blob-adapter.js";
import { FILES_DDL } from "./schema.js";

export interface D1BlobOptions {
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

/** SQLite/D1 hand a BLOB back as a typed array, an ArrayBuffer, a number array or base64. */
function blobToBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  if (typeof value === "string" && value.length > 0) {
    try {
      const binary = atob(value);
      const out = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
      return out;
    } catch {
      return null;
    }
  }
  return null;
}

export class D1BlobAdapter implements BlobAdapter {
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
  readonly imagesOnly = true;
  private tableReady: Promise<void> | null = null;

  constructor(
    private readonly storage: StorageAdapter,
    private readonly ensureSchema?: () => Promise<void>,
    options: D1BlobOptions = {},
  ) {
    this.maxFileBytes = options.maxFileBytes ?? D1_BLOB_MAX_FILE_BYTES;
    this.maxTotalBytes = options.maxTotalBytes ?? D1_BLOB_MAX_TOTAL_BYTES;
  }

  private ensureTable(): Promise<void> {
    if (!this.tableReady) {
      this.tableReady = (this.ensureSchema
        ? this.ensureSchema()
        : this.storage.batch(FILES_DDL.map((sql) => ({ sql }))).then(() => undefined)
      ).catch((err) => {
        // Let the next call retry instead of caching a failure forever.
        this.tableReady = null;
        throw err;
      });
    }
    return this.tableReady;
  }

  async put(key: string, data: ArrayBuffer, contentType: string): Promise<void> {
    const size = data.byteLength;
    if (size > this.maxFileBytes) throw new BlobLimitError("payload_too_large");
    await this.ensureTable();
    const usage = await this.storage.first<{ total?: unknown; existing?: unknown }>(
      "SELECT COALESCE(SUM(size), 0) AS total, COALESCE(MAX(CASE WHEN key = ? THEN size END), 0) AS existing FROM files",
      [key],
    );
    const used = Math.max(0, Number(usage?.total ?? 0) || 0);
    const replaced = Math.max(0, Number(usage?.existing ?? 0) || 0);
    if (used - replaced + size > this.maxTotalBytes) throw new BlobLimitError("storage_limit_exceeded");
    const bytes = new Uint8Array(data);
    await this.storage.execute(
      "INSERT INTO files (key, content_type, size, data, created_at) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(key) DO UPDATE SET content_type = excluded.content_type, size = excluded.size, " +
        "data = excluded.data, created_at = excluded.created_at",
      [key, contentType, size, bytes as SqlParam, new Date().toISOString()],
    );
  }

  async get(key: string): Promise<BlobObject | null> {
    await this.ensureTable();
    const row = await this.storage.first<{ content_type?: string; data?: unknown }>(
      "SELECT content_type, data FROM files WHERE key = ?",
      [key],
    );
    if (!row) return null;
    const bytes = blobToBytes(row.data);
    if (!bytes) return null;
    // Copy into an exact-size ArrayBuffer: a view may sit inside a larger pooled buffer.
    const out = new Uint8Array(bytes.byteLength);
    out.set(bytes);
    return { data: out.buffer, contentType: row.content_type || "application/octet-stream" };
  }

  async delete(key: string): Promise<void> {
    await this.ensureTable();
    await this.storage.execute("DELETE FROM files WHERE key = ?", [key]);
  }
}
