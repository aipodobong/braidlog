/**
 * Helpers for the schema ensures that run on a Worker's cold start.
 *
 * Cloudflare Workers resolve a promise only inside the request that created it
 * (`handle_cross_request_promise_resolution`). A module-level memoised *promise* that was still
 * pending when its request ended (a cold isolate's DDL started inside `waitUntil`, a cron run)
 * then rejects for every later request with "This promise was created by a request that has
 * since ended ..." — the intermittent `schema_ensure_failed` 503 seen on staging (and, before
 * the 503 guard existed, a thrown exception: Cloudflare 1101 / `500 ERR|internal_error`).
 *
 * So the Worker's ensures memoise a plain "done" boolean instead of a shared promise: once an
 * ensure has succeeded every later request skips it, and until then each request runs the
 * (idempotent) DDL inside its own lifetime. Two requests racing the same `ALTER TABLE` are
 * harmless — the loser's "duplicate column name" / "already exists" means the work is done.
 */

/** True when a schema statement failed because another request already applied it. */
export function isSchemaRaceError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /duplicate column name|already exists/i.test(message);
}

/** True for the cross-request promise rejection a Worker raises for a promise another request left pending. */
export function isCrossRequestPromiseError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /promise was created by a request that has since ended/i.test(message);
}
