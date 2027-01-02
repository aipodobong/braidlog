// POST /api/v1/batch — several note reads/writes in one round trip, each answer independent.
//
// A round trip to the staging D1 costs a few hundred milliseconds, so "read 3 notes, append to
// 2" used to be five round trips. Batch items are dispatched through the same app with the
// caller's own Bearer token (so every per-route auth, guard and optimistic-lock rule still
// applies); one failing item (404, 409, 400) never fails the others. Guard rails: at most 20
// items, API paths only (no absolute URLs, no `..`, no nested `/batch`), each answer body capped
// at 64 KB with `truncated: true`.
import { MAX_INGEST_BYTES } from "../constants.js";
import { errText, errWithHint, receivedFields } from "../errors.js";
import { readJsonBody } from "../http/body.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

export const BATCH_MAX_ITEMS = 20;
export const BATCH_MAX_ITEM_BYTES = 65_536;
const BATCH_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);

/** Turn a caller path into an internal API path, or null when it must be refused. */
export function normalizeBatchPath(raw: string): string | null {
  const path = raw.trim();
  if (!path.startsWith("/")) return null;
  if (path.includes("://") || path.includes("..") || /\s/.test(path)) return null;
  let normalized: string;
  if (path === "/api/v1" || path.startsWith("/api/v1/") || path.startsWith("/api/v1?")) normalized = path;
  else if (path === "/api" || path.startsWith("/api/") || path.startsWith("/api?")) normalized = `/api/v1${path.slice(4)}`;
  else normalized = `/api/v1${path.startsWith("/") ? path : `/${path}`}`;
  if (/(^|\/)batch(\/|$|\?)/.test(normalized)) return null;
  return normalized;
}

export function registerBatchRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { authenticate } = ctx;

  app.post(`${prefix}/batch`, async (c) => {
    const authErr = await authenticate(c, false);
    if (authErr) return authErr;
    const read = await readJsonBody(c, MAX_INGEST_BYTES);
    if (read.tooLarge) return c.text("ERR|payload_too_large", 413);
    const body = read.value as { requests?: unknown; ops?: unknown; items?: unknown } | null;
    const list = body && typeof body === "object" ? (body.requests ?? body.ops ?? body.items) : undefined;
    if (!Array.isArray(list) || list.length === 0) {
      return errWithHint(
        c,
        "invalid_batch_payload",
        400,
        "POST /batch takes { requests: [{ id?, method, path, body? }, ...] } with 1..20 items.",
        { received_fields: receivedFields(body), allowed_fields: ["requests"], max_items: BATCH_MAX_ITEMS },
      );
    }
    if (list.length > BATCH_MAX_ITEMS) {
      return errWithHint(
        c,
        "batch_too_large",
        400,
        `A batch carries at most ${BATCH_MAX_ITEMS} items (received ${list.length}). Split it into several calls.`,
        { max_items: BATCH_MAX_ITEMS, received: list.length },
      );
    }
    const origin = new URL(c.req.url).origin;
    const sessionId = c.get("auth").writeSessionId ?? crypto.randomUUID();
    const authorization = c.req.header("authorization") ?? "";
    const results: Array<Record<string, unknown>> = [];
    let succeeded = 0;
    let failed = 0;
    for (let index = 0; index < list.length; index += 1) {
      const rawItem = list[index] as Record<string, unknown> | null;
      const echoId = rawItem && typeof rawItem === "object" ? (rawItem.id ?? null) : null;
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
        failed += 1;
        results.push({ index, id: echoId, status: 400, ok: false, error: "ERR|invalid_batch_item" });
        continue;
      }
      const methodRaw = typeof rawItem.method === "string" ? rawItem.method.trim().toUpperCase() : "";
      const pathRaw = typeof rawItem.path === "string" ? rawItem.path : "";
      const method = methodRaw || "GET";
      const normalized = normalizeBatchPath(pathRaw);
      if (!BATCH_METHODS.has(method) || !normalized) {
        failed += 1;
        results.push({
          index,
          id: echoId,
          method,
          path: typeof pathRaw === "string" ? pathRaw : null,
          status: 400,
          ok: false,
          error: "ERR|invalid_batch_item",
        });
        continue;
      }
      try {
        const hasBody = rawItem.body !== undefined && rawItem.body !== null && method !== "GET" && method !== "HEAD";
        const headers: Record<string, string> = { "X-Session-Id": sessionId };
        if (authorization) headers.Authorization = authorization;
        if (hasBody) headers["Content-Type"] = "application/json";
        const req = new Request(`${origin}${normalized}`, {
          method,
          headers,
          ...(hasBody
            ? { body: typeof rawItem.body === "string" ? rawItem.body : JSON.stringify(rawItem.body) }
            : {}),
        });
        const res = await app.fetch(req);
        const text = await res.text();
        const truncated = new TextEncoder().encode(text).byteLength > BATCH_MAX_ITEM_BYTES;
        const clipped = truncated ? new TextDecoder().decode(new TextEncoder().encode(text).slice(0, BATCH_MAX_ITEM_BYTES)) : text;
        const contentType = res.headers.get("content-type") ?? "";
        let parsed: unknown = clipped;
        if (contentType.includes("application/json")) {
          try {
            parsed = JSON.parse(truncated ? text : clipped);
          } catch {
            parsed = clipped;
          }
        }
        const ok = res.status < 400;
        if (ok) succeeded += 1;
        else failed += 1;
        results.push({
          index,
          id: echoId,
          method,
          path: normalized,
          status: res.status,
          ok,
          ...(truncated ? { truncated: true, body_bytes: new TextEncoder().encode(text).byteLength } : {}),
          body: parsed,
        });
      } catch (err) {
        failed += 1;
        results.push({
          index,
          id: echoId,
          method,
          path: normalized,
          status: 500,
          ok: false,
          error: "ERR|internal_error",
          detail: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        });
      }
    }
    return c.json({ ok: true, session_id: sessionId, total: list.length, succeeded, failed, limit: BATCH_MAX_ITEMS, results });
  });
}
