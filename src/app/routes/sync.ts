import { sanitizeLogDetail } from "../http/log-redact.js";
// `GET /{prefix}/sync?cursor=…` — the one-second poll a browser or an agent runs to stay current.
//
// It is deliberately smaller than `/changes`: no summaries, no actor classification, no
// per-row fields parameter, no `deleted` bookkeeping beyond the ids a mirror has to drop. A poll
// that has nothing to report costs one aggregate read and answers `304`, and a poll that has
// something answers a handful of rows in `(updated_at, id)` order — the same index range the SSE
// stream's cursor fallback reads, so the two can never disagree about what "next" means.
//
// The cursor is the `(updated_at, id)` pair, not the timestamp: a bulk import writes many rows in
// one millisecond, and `updated_at > cursor` would drop the rest of that millisecond.
import { errText } from "../errors.js";
import { intParamClamped } from "../../lib/params.js";
import { isTransientStorageError, withStorageRetry } from "../../storage/transient.js";
import { matchesEtag } from "./events.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

/** Rows per poll when the caller does not ask: a burst is drained over the next second. */
export const DEFAULT_SYNC_LIMIT = 100;

interface SyncRow {
  id: string;
  title: string | null;
  version: number | null;
  last_actor: string | null;
  updated_at: string;
  folder: string | null;
  status: string | null;
}

/**
 * A cursor travels as one opaque-looking string: `<updated_at>|<id>`.
 *
 * It stays readable on purpose — a person debugging a client can see where it is — while the `|`
 * keeps the two parts unambiguous (an ISO timestamp never contains one, an id is a UUID or a short
 * id). `?since=`/`?since_id=` are accepted as the same pair, because that is what `/changes`
 * answers and a client should not have to translate between two shapes.
 */
export function formatSyncCursor(cursor: { updatedAt: string; id: string }): string {
  return `${cursor.updatedAt}|${cursor.id}`;
}

export function parseSyncCursor(raw: string | undefined): { updatedAt: string; id: string } | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const at = text.indexOf("|");
  if (at <= 0) return null;
  const updatedAt = text.slice(0, at).trim();
  const id = text.slice(at + 1).trim();
  // Date.parse accepts a lot; a cursor is only useful when it holds a real timestamp.
  if (!updatedAt || Number.isNaN(Date.parse(updatedAt))) return null;
  return { updatedAt, id };
}

export function registerSyncRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate } = ctx;

  app.get(`${prefix}/sync`, async (c) => {
    const answerStorageFailure = (event: string, error: unknown) => {
      console.error(event, sanitizeLogDetail(error));
      if (!isTransientStorageError(error)) throw error;
      return c.text(errText("storage_unavailable", 503).body, 503, { "Retry-After": "2" });
    };
    try {
      const authErr = await withStorageRetry(() => authenticate(c, false));
      if (authErr) return authErr;
    } catch (error) {
      return answerStorageFailure("sync_auth_failed", error);
    }

    const limitInfo = intParamClamped(c.req.query("limit"), DEFAULT_SYNC_LIMIT, 1, 500);
    const limit = limitInfo.value;
    const limitClamped = limitInfo.clamped ? { limit_clamped: true } : {};
    const rawCursor = (c.req.query("cursor") ?? "").trim();
    const cursorParam = parseSyncCursor(rawCursor);
    // An explicit cursor that is not `<timestamp>|<id>` is a caller bug: 400 ERR|invalid_cursor,
    // never a silent restart from the head (which looks like "nothing changed").
    if (rawCursor && !cursorParam && !(c.req.query("since") ?? "").trim()) {
      return c.text(errText("invalid_cursor", 400).body, 400);
    }
    const fromCursor =
      cursorParam ??
      (() => {
        const since = (c.req.query("since") ?? "").trim();
        const sinceId = (c.req.query("since_id") ?? "").trim();
        return since && !Number.isNaN(Date.parse(since)) ? { updatedAt: since, id: sinceId } : null;
      })();

    // No cursor means "start now": the initial state comes from /query or /changes, and this poll
    // answers the head so the next second has somewhere to resume from. Answering the workspace
    // here would make the cheapest endpoint the most expensive one.
    if (!fromCursor) {
      let head;
      try {
        head = await withStorageRetry(() =>
          deps.storage.first<{ updated_at: string; id: string }>(
            "SELECT updated_at, id FROM memos ORDER BY updated_at DESC, id DESC LIMIT 1",
          ),
        );
      } catch (error) {
        return answerStorageFailure("sync_read_failed", error);
      }
      const cursor = { updatedAt: head?.updated_at ?? new Date(0).toISOString(), id: head?.id ?? "" };
      const etag = `W/"sync-head-${cursor.updatedAt}-${cursor.id}"`.replace(/\s+/g, "_");
      if (matchesEtag(c.req.header("if-none-match"), etag)) {
        return c.body(null, 304, { ETag: etag, "Cache-Control": "private, no-cache" });
      }
      return c.json(
        { ok: true, head: true, cursor: formatSyncCursor(cursor), items: [], deleted: [], has_more: false, now: new Date().toISOString() },
        200,
        { ETag: etag, "Cache-Control": "private, no-cache", Vary: "Authorization, If-None-Match" },
      );
    }

    const fingerprintSql =
      "SELECT COUNT(*) AS n, MAX(updated_at) AS max_updated FROM memos WHERE (updated_at, id) > (?, ?)";
    const readFingerprint = () =>
      withStorageRetry(() =>
        deps.storage.first<{ n: number; max_updated: string | null }>(fingerprintSql, [
          fromCursor.updatedAt,
          fromCursor.id,
        ]),
      );
    const readRows = () =>
      withStorageRetry(() =>
        deps.storage.query<SyncRow>(
          `SELECT id, title, version, last_actor, updated_at, folder, status
             FROM memos
            WHERE (updated_at, id) > (?, ?)
            ORDER BY updated_at ASC, id ASC
            LIMIT ?`,
          [fromCursor.updatedAt, fromCursor.id, limit + 1],
        ),
      );

    let fingerprint: { n: number; max_updated: string | null } | null = null;
    let rows: SyncRow[] | null = null;
    try {
      const ifNoneMatch = c.req.header("if-none-match");
      if (ifNoneMatch) {
        // A conditional poll pays the aggregate only; a match answers 304 without reading a row.
        fingerprint = await readFingerprint();
        const etag = `W/"sync-${limit}-${formatSyncCursor(fromCursor)}-${fingerprint?.n ?? 0}-${fingerprint?.max_updated ?? "none"}"`.replace(
          /\s+/g,
          "_",
        );
        if (matchesEtag(ifNoneMatch, etag)) {
          return c.body(null, 304, { ETag: etag, "Cache-Control": "private, no-cache" });
        }
        rows = await readRows();
      } else {
        [fingerprint, rows] = await Promise.all([readFingerprint(), readRows()]);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("sync_read_failed", sanitizeLogDetail(error));
      if (!/D1_ERROR|database is locked|SQLITE_BUSY|Network connection lost|internal error|timed out|too many subrequests/i.test(message)) {
        throw error;
      }
      return c.text(errText("storage_unavailable", 503).body, 503, { "Retry-After": "2" });
    }

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.length > 0 ? page[page.length - 1] : null;
    const nextCursor = last
      ? { updatedAt: String(last.updated_at), id: String(last.id) }
      : fromCursor;
    const items: Array<Record<string, unknown>> = [];
    const deleted: string[] = [];
    for (const row of page) {
      // A trashed note is a tombstone: the mirror drops the id, it does not try to open it.
      if (row.status === "trashed") {
        deleted.push(row.id);
        continue;
      }
      items.push({
        id: row.id,
        title: row.title ?? "",
        version: Number(row.version ?? 1) || 1,
        actor: row.last_actor ?? "",
        at: row.updated_at,
        folder: row.folder ?? "",
        status: row.status ?? "normal",
      });
    }
    const etag =
      `W/"sync-${limit}-${formatSyncCursor(fromCursor)}-${fingerprint?.n ?? 0}-${fingerprint?.max_updated ?? "none"}"`.replace(
        /\s+/g,
        "_",
      );
    return c.json(
      {
        ok: true,
        head: false,
        cursor: formatSyncCursor(fromCursor),
        next_cursor: formatSyncCursor(nextCursor),
        items,
        deleted,
        has_more: hasMore,
        ...limitClamped,
        now: new Date().toISOString(),
      },
      200,
      { ETag: etag, "Cache-Control": "private, no-cache", Vary: "Authorization, If-None-Match" },
    );
  });
}
