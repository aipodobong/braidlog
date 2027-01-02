/** A statement D1 refuses once because the isolate is still running its schema DDL. */
export const TRANSIENT_STORAGE_ERROR = /D1_ERROR|database is locked|SQLITE_BUSY|Network connection lost|internal error|timed out|too many subrequests/i;

/** True for the failures a poll may retry; anything else is a bug and should surface as one. */
export function isTransientStorageError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  if (/syntax error|no such (table|column)|constraint failed|SQLITE_CONSTRAINT/i.test(message)) return false;
  return TRANSIENT_STORAGE_ERROR.test(message);
}

/** Retry only idempotent reads. The default three attempts wait 60 and 120 ms. */
export async function withStorageRetry<T>(op: () => Promise<T>, attempts = 3, sleepMs = 60): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await op();
    } catch (error) {
      lastError = error;
      if (attempt === attempts || !isTransientStorageError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, sleepMs * attempt));
    }
  }
  throw lastError;
}
