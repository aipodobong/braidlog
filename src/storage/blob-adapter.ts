/**
 * Binary blob storage for note attachments (photos, PDF, Excel, any file).
 *
 * `BlobAdapter` keeps file bytes out of the note tables: notes stay small and
 * cheap to read (tokenomics), while attachments live in R2 (Tier 1) or on the
 * local disk (Tier 2). Both implementations share the same three methods.
 */
export interface BlobObject {
  data: ArrayBuffer;
  contentType: string;
}

export interface BlobAdapter {
  put(key: string, data: ArrayBuffer, contentType: string): Promise<void>;
  get(key: string): Promise<BlobObject | null>;
  delete(key: string): Promise<void>;
  /** Per-file ceiling this store enforces (bytes); absent = the global 10 MB upload cap. */
  readonly maxFileBytes?: number;
  /** True when this store accepts only photos and short audio (the D1 fallback). */
  readonly imagesOnly?: boolean;
}

/** A store-side quota refusal the upload route turns into 413 (file) or 507 (total). */
export class BlobLimitError extends Error {
  constructor(readonly code: "payload_too_large" | "storage_limit_exceeded") {
    super(code);
    this.name = "BlobLimitError";
  }
}

/** The slice of the Cloudflare R2Bucket API this adapter needs. */
export interface R2BucketLike {
  put(
    key: string,
    value: ArrayBuffer,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  get(key: string): Promise<{
    arrayBuffer(): Promise<ArrayBuffer>;
    httpMetadata?: { contentType?: string };
  } | null>;
  delete(key: string): Promise<unknown>;
}

/** Tier 1: Cloudflare R2 binding (`env.BUCKET`). */
export class R2BlobAdapter implements BlobAdapter {
  constructor(private readonly bucket: R2BucketLike) {}

  async put(key: string, data: ArrayBuffer, contentType: string): Promise<void> {
    await this.bucket.put(key, data, { httpMetadata: { contentType } });
  }

  async get(key: string): Promise<BlobObject | null> {
    const obj = await this.bucket.get(key);
    if (!obj) return null;
    return {
      data: await obj.arrayBuffer(),
      contentType: obj.httpMetadata?.contentType ?? "application/octet-stream",
    };
  }

  async delete(key: string): Promise<void> {
    await this.bucket.delete(key);
  }
}
