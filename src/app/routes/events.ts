// Realtime: the change feed, the SSE stream and admin webhooks.
import { TOKEN_PREFIX } from "../constants.js";
import { errText } from "../errors.js";
import { intParam, intParamClamped, isoSinceParam } from "../../lib/params.js";
import { randomHex } from "../http/keys.js";
import { classifyActor, sha256Hex } from "../../lib/note-utils.js";
import { CHANGE_EVENT_TYPES, changeFeed, isAllowedWebhookUrl, SubscriberLimitError, webhookSignature } from "../../lib/change-feed.js";
import type { ChangeEvent, ChangeEventType, PollCursor, PollSource } from "../../lib/change-feed.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

/** How often an open stream asks the database for rows the local push never saw (cross-isolate). */
export const SSE_POLL_INTERVAL_MS = 1_000;
/** Rows per poll: a burst is drained over the next ticks instead of in one heavy query. */
export const SSE_POLL_LIMIT = 20;

/** The columns the cursor poll reads — no bodies, so the once-a-second query stays cheap. */
interface CursorRow {
  id: string;
  title: string | null;
  version: number | null;
  last_actor: string | null;
  created_at: string | null;
  updated_at: string;
  folder: string | null;
  status: string | null;
}

/**
 * One row of `memos` as the change event its writer would have pushed.
 *
 * The event type has to come from the row alone: a trashed note is a deletion, a note still at
 * version 1 was just created, and anything else moved. `id` is derived from the row so the same
 * change keeps the same SSE id if the stream reconnects, and `data.via = "poll"` says which
 * channel delivered it.
 */
export function rowToChangeEvent(row: CursorRow): ChangeEvent {
  const version = Number(row.version ?? 1) || 1;
  const type: ChangeEventType =
    row.status === "trashed" ? "note.deleted" : version <= 1 ? "note.created" : "note.updated";
  const event: ChangeEvent = {
    id: `poll-${row.id}-${version}`,
    type,
    memo_id: row.id,
    version,
    actor: String(row.last_actor ?? ""),
    at: String(row.updated_at),
    // `folder`/`status` are what the writer's own payload carried, so a client that redraws from
    // the event does not have to fetch the note again just to know where it lives.
    data: { via: "poll", folder: row.folder ?? "", status: row.status ?? "normal" },
  };
  if (row.title) event.title = String(row.title);
  return event;
}

/**
 * The D1 cursor the stream polls: rows after the last one sent, in `(updated_at, id)` order.
 *
 * The pair is the cursor rather than the timestamp alone, because two writes in the same
 * millisecond would otherwise skip one of them at a page boundary. Spelled as a row-value
 * comparison rather than `updated_at > ? OR (updated_at = ? AND id > ?)`, so the planner reads
 * one range of the `(updated_at, id)` index instead of two scans it has to de-duplicate.
 */
export function cursorPageQuery(): string {
  return `SELECT id, title, version, last_actor, created_at, updated_at, folder, status
            FROM memos
           WHERE (updated_at, id) > (?, ?)
           ORDER BY updated_at ASC, id ASC
           LIMIT ?`;
}

// ---------------------------------------------------------------------------------------------
// `GET /changes` — the mirror/delta feed.
//
// Two staging failures shaped this route (roadmap `ada08f9e` v8):
//   · one poll in three answered `500` after 3.4s with a 41-byte body, from one isolate, while
//     the next polls read the same rows in 200ms. A fresh isolate runs its schema DDL
//     (`ensureGuardrailSchema`, `ensureCursorIndex`) beside the first reads, and D1 sometimes
//     refuses a statement that lands in that window (`database is locked`, a lost connection).
//     The read is idempotent, so it is retried once before the caller hears about it — and a
//     failure that survives the retry is answered `503 ERR|storage_unavailable` with
//     `Retry-After`, which a polling client can act on, instead of an opaque `500`.
//   · the unfiltered answer was 83–85 KB (108 notes), mostly `summary_l0` Korean text that a
//     mirror does not need: it re-reads a note when it wants the body. The default page is now
//     50 rows of *lean* items (id, title, tags, version, actor, time, folder, pin, status) with
//     `has_more`/`next_since` paging; `?fields=full` restores the old payload (with `summary_l0`
//     and `created_at`), and `?limit=` still goes up to 500.
// The answer carries a weak `ETag` over the whole result set (count + newest `updated_at`) and
// the cursor it was cut from, so a 120-second poller that sends `If-None-Match` pays one cheap
// aggregate read and gets `304`. The token is checked before anything is read: a poll without a
// credential is a `401`, whatever the database is doing at that moment.
// ---------------------------------------------------------------------------------------------

/** Rows per page when the caller does not ask: one screen of a mirror, not the whole workspace. */
export const DEFAULT_CHANGE_LIMIT = 50;

/** A statement D1 refuses once because the isolate is still running its schema DDL. */
const TRANSIENT_STORAGE_ERROR = /D1_ERROR|database is locked|SQLITE_BUSY|Network connection lost|internal error|timed out|too many subrequests/i;

/** True for the failures a poll may retry; anything else is a bug and should surface as one. */
export function isTransientStorageError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return TRANSIENT_STORAGE_ERROR.test(message);
}

/**
 * Retry a read the database refused for a transient reason.
 *
 * Authentication is a D1 read too (`agent_tokens`), and it was the first statement of a fresh
 * isolate — the same window. Wrapping it means a poll either answers with the data or with a
 * retryable status, never with `500 ERR|internal_error`.
 */
export async function withStorageRetry<T>(op: () => Promise<T>, attempts = 3, sleepMs = 60): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await op();
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (attempt === attempts || !TRANSIENT_STORAGE_ERROR.test(message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, sleepMs * attempt));
    }
  }
  throw lastError;
}

/** A weak validator is compared by its opaque tag, so `W/` and quotes are not part of the value. */
export function matchesEtag(ifNoneMatch: string | undefined, etag: string): boolean {
  const header = (ifNoneMatch ?? "").trim();
  if (!header) return false;
  const bare = (value: string) => value.trim().replace(/^W\//i, "");
  return header.split(",").some((part) => part.trim() === "*" || bare(part) === bare(etag));
}

/** The columns a lean sync row carries; `full` adds the L0 summary and `created_at`. */
export const CHANGE_LEAN_COLUMNS = "id, title, tags_json, version, last_actor, updated_at, folder, pinned, status";
export const CHANGE_FULL_COLUMNS = `${CHANGE_LEAN_COLUMNS}, summary_l0, deleted_at, created_at, superseded_by`;

export function registerChangesRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, authenticate } = ctx;

    // A trashed note is reported as a tombstone in `deleted`, so the mirror removes it.
    app.get(`${prefix}/changes`, async (c) => {
      const since = (c.req.query("since") ?? "").trim();
      const sinceId = (c.req.query("since_id") ?? "").trim();
      const limitInfo = intParamClamped(c.req.query("limit"), DEFAULT_CHANGE_LIMIT, 1, 500);
      const limit = limitInfo.value;
      const limitClamped = limitInfo.clamped ? { limit_clamped: true } : {};
      const fields = (c.req.query("fields") ?? "").trim().toLowerCase() === "full" ? "full" : "lean";
      // Epoch milliseconds are accepted and compared as ISO, because that is what the rows store.
      // A value outside Date's range is dropped, not thrown: `since=9e30` was a 500.
      const sinceIso = isoSinceParam(since);
      // `(updated_at, id)` is the cursor, exactly like the SSE poll: a bulk import writes many
      // rows in one millisecond, and `updated_at > since` would drop the rest of a page boundary.
      const pairCursor = Boolean(sinceIso && sinceId);
      const where = pairCursor
        ? "WHERE (updated_at, id) > (?, ?)"
        : sinceIso
          ? "WHERE updated_at > ?"
          : "";
      const rowParams: Array<string | number> = pairCursor
        ? [sinceIso, sinceId, limit + 1]
        : sinceIso
          ? [sinceIso, limit + 1]
          : [limit + 1];
      const columns = fields === "full" ? CHANGE_FULL_COLUMNS : CHANGE_LEAN_COLUMNS;
      // The fingerprint covers every row the page is cut from, so it changes on any write that
      // could change the answer, and stays put while a poller has nothing to do.
      const fingerprintSql = pairCursor
        ? "SELECT COUNT(*) AS n, MAX(updated_at) AS max_updated FROM memos WHERE (updated_at, id) > (?, ?)"
        : sinceIso
          ? "SELECT COUNT(*) AS n, MAX(updated_at) AS max_updated FROM memos WHERE updated_at > ?"
          : "SELECT COUNT(*) AS n, MAX(updated_at) AS max_updated, MAX(id) AS max_id FROM memos";
      const fingerprintParams: Array<string | number> = pairCursor
        ? [sinceIso, sinceId]
        : sinceIso
          ? [sinceIso]
          : [];
      const ifNoneMatch = c.req.header("if-none-match");
      const readFingerprint = () =>
        withStorageRetry(() =>
          deps.storage.first<{ n: number; max_updated: string | null; max_id?: string | null }>(fingerprintSql, fingerprintParams),
        );
      const readRows = () =>
        withStorageRetry(() =>
          deps.storage.query<Record<string, unknown>>(
            `SELECT ${columns} FROM memos ${where} ORDER BY updated_at ASC, id ASC LIMIT ?`,
            rowParams,
          ),
        );

      // The retry saw the same failure again: the workspace is readable in a moment, not never.
      // Only a storage refusal becomes `503`; a bug in the route still surfaces as a `500`.
      const answerStorageFailure = (error: unknown): Response => {
        console.error(
          "changes_read_failed",
          error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        );
        if (!isTransientStorageError(error)) throw error;
        return c.text(errText("storage_unavailable", 503).body, 503, { "Retry-After": "2" });
      };

      // The token is checked before any row is read. Running the two together was faster on a
      // warm isolate, but it turned a missing credential into a `503`: the data read failed first
      // and the caller never heard that it was simply not authenticated.
      let authErr: Response | null;
      try {
        authErr = await withStorageRetry(() => authenticate(c, false));
      } catch (error) {
        return answerStorageFailure(error);
      }
      if (authErr) return authErr;

      // A conditional poll asks only for the fingerprint first; a match answers 304 without ever
      // reading a row.
      const want304 = Boolean(ifNoneMatch);
      let fingerprint: { n: number; max_updated: string | null; max_id?: string | null } | null = null;
      let rows: Array<Record<string, unknown>> | null = null;
      try {
        if (want304) {
          fingerprint = await readFingerprint();
        } else {
          // A plain GET pays no extra wall time for its validator: both statements are in flight
          // together, and the aggregate is the cheapest of them.
          const [fp, r] = await Promise.all([readFingerprint(), readRows()]);
          fingerprint = fp;
          rows = r;
        }
      } catch (error) {
        return answerStorageFailure(error);
      }

      const etagFor = (n: number | null, maxUpdated: string | null) =>
        `W/"chg-${fields}-${limit}-${sinceIso || "all"}-${sinceId || "head"}-${n ?? 0}-${maxUpdated ?? "none"}"`.replace(/\s+/g, "_");
      const fingerprintEtag = etagFor(fingerprint?.n ?? null, fingerprint?.max_updated ?? null);
      if (want304 && fingerprint && matchesEtag(ifNoneMatch, fingerprintEtag)) {
        return c.body(null, 304, { ETag: fingerprintEtag, "Cache-Control": "private, no-cache" });
      }
      if (!rows) {
        // The fingerprint did not match: read the page it describes.
        try {
          rows = await readRows();
        } catch (error) {
          return answerStorageFailure(error);
        }
        // A write may have landed between the two reads: the fingerprint read again keeps the
        // ETag honest for the rows that were actually returned.
        fingerprint = await readFingerprint().catch(() => fingerprint);
      }
      if (!fingerprint) {
        fingerprint = await readFingerprint().catch(() => null);
      }
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      // Who counts as a human is a storage read too: inside the retry, and answered `503` when
      // the database keeps refusing, instead of escaping as an unhandled `500` from here.
      let humans: Set<string>;
      try {
        humans = await withStorageRetry(() => actorSet());
      } catch (error) {
        return answerStorageFailure(error);
      }
      const items: Array<Record<string, unknown>> = [];
      const deleted: string[] = [];
      for (const row of page) {
        if (row.status === "trashed") {
          deleted.push(String(row.id));
          continue;
        }
        items.push({ ...row, actor_kind: classifyActor(row.last_actor, humans) });
      }
      const last = page.length > 0 ? page[page.length - 1] : null;
      const nextSince = last ? String(last.updated_at ?? "") : sinceIso || null;
      const nextSinceId = last ? String(last.id ?? "") : pairCursor ? sinceId : null;
      const etag = etagFor(fingerprint?.n ?? null, fingerprint?.max_updated ?? null);
      return c.json(
        {
          ok: true,
          since: sinceIso || null,
          since_id: pairCursor ? sinceId : null,
          next_since: nextSince,
          next_since_id: nextSinceId,
          now: new Date().toISOString(),
          fields,
          limit,
          has_more: hasMore,
          ...limitClamped,
          items,
          deleted,
        },
        200,
        {
          ETag: etag,
          "Cache-Control": "private, no-cache",
          // Byte telemetry clones the body; a conditional answer must not be cached by a proxy.
          Vary: "Authorization, If-None-Match",
          "X-Braidlog-Fields": fields,
        },
      );
    });

}

export function registerEventStreamRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate, requireAdmin } = ctx;

    // register one at POST /webhooks and treat this stream as the low-latency local channel.
    app.get(`${prefix}/events/stream`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const rawTypes = (c.req.query("types") ?? "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const types = new Set(rawTypes.filter((t) => (CHANGE_EVENT_TYPES as string[]).includes(t)));
      const memoId = (c.req.query("memo_id") ?? "").trim() || undefined;
      const lastId = c.req.header("last-event-id")?.trim() || c.req.query("since")?.trim() || undefined;
      // The heartbeat interval keeps the stream open; `cancel` (client disconnect) clears it.
      // The stream is bound to the credential that opened it, so a sign-out or password change
      // can close it instead of letting a revoked token keep receiving events.
      let subscription: { stream: ReadableStream<Uint8Array>; close: () => void };
      const bearer = (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
      // Cloudflare may route the write to another isolate, where `changeFeed.publish()` has no
      // subscriber. The stream therefore also reads `memos` itself once a second from this
      // moment on; the feed drops a `(memo_id, version)` the local push already sent.
      const poll: PollSource = {
        intervalMs: SSE_POLL_INTERVAL_MS,
        initialCursor: { updatedAt: new Date().toISOString(), id: "" },
        fetch: async (cursor: PollCursor) => {
          const rows = await deps.storage.query<CursorRow>(cursorPageQuery(), [
            cursor.updatedAt,
            cursor.id,
            SSE_POLL_LIMIT,
          ]);
          if (rows.length === 0) return { events: [], cursor };
          const last = rows[rows.length - 1];
          return {
            events: rows.map(rowToChangeEvent),
            cursor: { updatedAt: String(last.updated_at), id: String(last.id) },
          };
        },
      };
      try {
        subscription = changeFeed.subscribe(
          { types: types.size > 0 ? types : undefined, memoId },
          lastId,
          {
            ...(c.get("auth").sessionId ? { sessionId: c.get("auth").sessionId } : {}),
            // The hash (never the token) lets a revocation close this stream by credential.
            ...(bearer ? { tokenHash: await sha256Hex(bearer) } : {}),
          },
          poll,
        );
      } catch (err) {
        if (err instanceof SubscriberLimitError) return c.text(errText("subscriber_limit", 503).body, 503);
        throw err;
      }
      const { stream } = subscription;
      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    });

    // 9d. Webhook registration (admin): an agent that cannot hold a connection still hears about
    // a change. The signing secret is returned once, like a token.
    app.get(`${prefix}/webhooks`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const rows = await deps.storage.query<{
        id: string;
        url: string;
        events: string;
        active: number;
        created_at: string;
        updated_at: string;
        last_status: number | null;
        last_delivery_at: string | null;
        last_error: string | null;
      }>("SELECT id, url, events, active, created_at, updated_at, last_status, last_delivery_at, last_error FROM webhooks ORDER BY created_at ASC");
      const items = rows.map((row) => {
        let events: string[] = [];
        try {
          const parsed = JSON.parse(row.events || "[]") as unknown;
          if (Array.isArray(parsed)) events = parsed.filter((t): t is string => typeof t === "string");
        } catch {
          events = [];
        }
        return { ...row, events, active: Boolean(row.active), has_secret: true };
      });
      return c.json({ ok: true, total: items.length, items });
    });

    app.post(`${prefix}/webhooks`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const body = (await c.req.json().catch(() => null)) as {
        url?: unknown;
        events?: unknown;
        secret?: unknown;
        active?: unknown;
      } | null;
      const url = typeof body?.url === "string" ? body.url.trim() : "";
      if (!url || url.length > 2048) return c.text(errText("invalid_webhook_url", 400).body, 400);
      if (!isAllowedWebhookUrl(url, deps.allowPrivateWebhookTargets)) {
        return c.text(errText("invalid_webhook_url", 400).body, 400);
      }
      let events: string[] = [];
      if (body?.events !== undefined) {
        if (!Array.isArray(body.events) || !body.events.every((e) => typeof e === "string")) {
          return c.text(errText("invalid_webhook_events", 400).body, 400);
        }
        const unknown = (body.events as string[]).filter((e) => !(CHANGE_EVENT_TYPES as string[]).includes(e));
        if (unknown.length > 0) return c.text(errText("invalid_webhook_events", 400).body, 400);
        events = [...new Set(body.events as string[])];
      }
      if (body?.secret !== undefined && (typeof body.secret !== "string" || body.secret.length < 16 || body.secret.length > 200)) {
        return c.text(errText("invalid_webhook_secret", 400).body, 400);
      }
      const secret = typeof body?.secret === "string" ? body.secret : `${TOKEN_PREFIX}whsec_${randomHex(24)}`;
      const active = body?.active === undefined ? 1 : body.active ? 1 : 0;
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await deps.storage.execute(
        "INSERT INTO webhooks (id, url, events, secret, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [id, url, JSON.stringify(events), secret, active, now, now],
      );
      // The plaintext secret is shown exactly once; `GET /webhooks` never returns it.
      return c.json({ ok: true, id, url, events, active: Boolean(active), secret, created_at: now }, 201);
    });

    app.delete(`${prefix}/webhooks/:id`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const id = c.req.param("id");
      const row = await deps.storage.first<{ id: string }>("SELECT id FROM webhooks WHERE id = ?", [id]);
      if (!row) return c.text(errText("webhook_not_found", 404).body, 404);
      await deps.storage.execute("DELETE FROM webhooks WHERE id = ?", [id]);
      return c.json({ ok: true, id, deleted: 1 });
    });

    // Send one real, signed delivery so a receiver can prove its endpoint and signature work.
    app.post(`${prefix}/webhooks/:id/test`, async (c) => {
      const adminErr = await requireAdmin(c);
      if (adminErr) return adminErr;
      const id = c.req.param("id");
      const hook = await deps.storage.first<{ id: string; url: string; secret: string }>(
        "SELECT id, url, secret FROM webhooks WHERE id = ?",
        [id],
      );
      if (!hook) return c.text(errText("webhook_not_found", 404).body, 404);
      // The URL was checked at registration; the test path re-checks it so a hook stored before
      // the IPv4-mapped IPv6 guard (or by a different build) cannot probe the host now.
      if (!isAllowedWebhookUrl(hook.url, deps.allowPrivateWebhookTargets)) {
        return c.text(errText("invalid_webhook_url", 400).body, 400);
      }
      const event: ChangeEvent = {
        id: crypto.randomUUID(),
        type: "webhook.test",
        memo_id: "",
        version: null,
        actor: c.get("auth").agentId,
        at: new Date().toISOString(),
        data: { webhook_id: id },
      };
      const body = JSON.stringify(event);
      let status = 0;
      let error: string | null = null;
      try {
        const res = await fetch(hook.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Braidlog-Webhook/2.0",
            "X-Braidlog-Event": event.type,
            "X-Braidlog-Delivery": event.id,
            "X-Braidlog-Signature": `sha256=${await webhookSignature(hook.secret, body)}`,
          },
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(5_000),
        });
        status = res.status;
        await res.text().catch(() => "");
        if (!res.ok) error = `http_${res.status}`;
      } catch (err) {
        error = err instanceof Error ? err.name : "fetch_failed";
      }
      await deps.storage.execute(
        "UPDATE webhooks SET last_status = ?, last_delivery_at = ?, last_error = ? WHERE id = ?",
        [status, new Date().toISOString(), error, id],
      );
      return c.json({ ok: error === null, id, delivered: error === null, status, error });
    });
}
