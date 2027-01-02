import { routePath } from "hono/route";
import { redactLogPath, sanitizeLogDetail } from "./app/http/log-redact.js";
import { isTransientStorageError } from "./storage/transient.js";
import { wantsJson } from "./app/http/respond.js";
// The composition root: one Hono app, the per-app context and the two mounting
// points. Everything else lives under `src/app/` — `src/app/routes/index.ts` holds the
// route table and `DESIGN.md` describes the layering rules.
import { OpenAPIHono } from "@hono/zod-openapi";
import { createAppContext } from "./app/context.js";
import { withServerTiming } from "./app/http/timing.js";
import { withSecurityHeaders } from "./app/http/security.js";
import { registerDiscoveryRoutes } from "./app/routes/discovery.js";
import { SHARE_SHELL_HTML, isSharePath } from "./lib/public-blog.js";
import { registerApiRoutes } from "./app/routes/index.js";
import type { AppDeps, AuthIdentity, Variables } from "./app/types.js";

export { CONTENT_SECURITY_POLICY, THEME_BOOTSTRAP_CSP_HASH } from "./app/http/security.js";
export { withSecurityHeaders };
export type { AppDeps };

export function createBraidlogApp(deps: AppDeps) {
  const app = new OpenAPIHono<{ Variables: Variables }>();

  // One context per app instance: state and helpers are never module-level, so two apps
  // in one process (two test suites, two tenants) stay independent.
  const ctx = createAppContext(deps);
  const { authenticate, statsBuffer, flushTelemetry, ensureOpsTables } = ctx;

  app.use("/api/*", withServerTiming);

  // Every response (API, SPA fallback, static files served by the Node adapter) carries the
  // policy and the no-referrer header. Worker assets are wrapped in `worker.ts`.
  app.use("*", async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
  });

  // JSON error negotiation: a caller asking for JSON (`Accept: application/json` or
  // `?format=json`) receives `{ ok: false, error: "ERR|..." }` for every error answer, while
  // the plain `ERR|<code>` text stays the default all existing clients read. Responses that are
  // already JSON (the richer 409, guard refusals) are left exactly as they are.
  app.use("/api/*", async (c, next) => {
    await next();
    if (c.res.status < 400) return;
    const format = (c.req.query("format") ?? "").trim().toLowerCase();
    const accept = c.req.header("accept") ?? "";
    if (format !== "json" && !/application\/json/i.test(accept)) return;
    const contentType = c.res.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) return;
    const text = (await c.res.clone().text().catch(() => "")).trim();
    const firstLine = text.split(/\r?\n/)[0]?.trim() ?? "";
    if (!firstLine.startsWith("ERR|")) return;
    const headers = new Headers(c.res.headers);
    headers.set("content-type", "application/json; charset=utf-8");
    headers.delete("content-length");
    c.res = new Response(JSON.stringify({ ok: false, error: firstLine }), { status: c.res.status, headers });
  });

  // A thrown storage/internal exception must still answer in the documented wire format
  // instead of Hono's plain-text "Internal Server Error" (audit N2).
  app.onError((err, c) => {
    const detail = sanitizeLogDetail(err);
    const template = routePath(c, -1);
    const path = template && template !== "*" ? template : redactLogPath(c.req.path);
    if (c.req.path.startsWith("/api/") && isTransientStorageError(err)) {
      console.error("braidlog storage error", c.req.method, path, detail);
      const error = "ERR|storage_unavailable";
      const headers = { "Retry-After": "2", "Cache-Control": "no-store" };
      return wantsJson(c) ? c.json({ ok: false, error }, 503, headers) : c.text(error, 503, headers);
    }
    console.error("braidlog internal error", c.req.method, path, detail);
    if (c.req.path.startsWith("/api")) {
      return c.json({ ok: false, error: "ERR|internal_error" }, 500);
    }
    return c.text("ERR|internal_error", 500);
  });

  // Per-agent byte telemetry middleware for /api/* and /api/v1/*
  //
  // Phase 3 (9-A): a request is folded into a 10-minute bucket held in this isolate's memory and
  // written as one `UPSERT` per bucket, instead of one D1 row per call. The tail (rollup + the
  // day's write count) runs behind `waitUntil` on Workers, so it never adds to the response.
  app.use("/api/*", async (c, next) => {
    const reqBytes = Number(c.req.header("content-length") ?? 0);
    await next();
    const path = c.req.path;
    if (path.endsWith("/health") || path.endsWith("/openapi.json")) return;
    const auth = c.get("auth") as AuthIdentity | undefined;
    if (!auth) {
      // Sync already attempted authentication. Telemetry must preserve its failure response.
      if (path.endsWith("/sync")) return;
      // Public reads (notably `GET /files/:key`) never call `authenticate` in their handler,
      // so when a caller does present a token, resolve it here to bill the bytes to them.
      const bearer = (c.req.header("authorization") ?? "").startsWith("Bearer ");
      if (!bearer) return;
      const authErr = await authenticate(c, false);
      if (authErr) return;
    }
    const identity = (c.get("auth") as AuthIdentity | undefined) ?? auth;
    if (!identity) return;
    if (deps.readOnlyDemo) return;
    const agentId = identity.agentId;
    const resBytes = path.includes("/files/") || path.endsWith("/events/stream")
      ? // Attachments and an SSE stream never finish as a body to read: cloning one to count its
        // bytes would wait forever on the stream and hold the response back (the stream's own
        // header is enough).
        Number(c.res.headers.get("content-length") ?? 0) || 0
      : await (async () => {
          const cloned = c.res.clone();
          const resText = await cloned.text().catch(() => "");
          return new TextEncoder().encode(resText).byteLength;
        })();
    try {
      statsBuffer.record({
        agentId,
        endpoint: path,
        method: c.req.method,
        status: c.res.status,
        reqBytes,
        resBytes,
      });
    } catch {
      // telemetry must never break API responses
    }
    // On Workers, keep the response flusher from waiting on bookkeeping. A Node/test host has no
    // execution context, so the write is awaited there — which is also what makes a local
    // `GET /agent/stats` answer with the request that was just served.
    let waited = false;
    // The rollup is written when its bucket is due (ten minutes, or 500 rows), not once per
    // request: forcing it here would put back exactly the row-per-call cost Phase 3 removed. A
    // Node host has no `waitUntil` to hand the work to and owns its SQLite, so it flushes
    // eagerly — that is also what makes a local `GET /agent/stats` exact.
    let hasExecutionCtx = false;
    try {
      const exec = c.executionCtx;
      hasExecutionCtx = Boolean(exec && typeof exec.waitUntil === "function");
    } catch {
      hasExecutionCtx = false;
    }
    const tail = (async () => {
      await ensureOpsTables();
      await flushTelemetry(!hasExecutionCtx);
    })().catch(() => undefined);
    try {
      const exec = c.executionCtx;
      if (hasExecutionCtx && exec) {
        exec.waitUntil(tail);
        waited = true;
      }
    } catch {
      // Node has no execution context; fall through and await the write.
    }
    if (!waited) await tail;
  });

  registerApiRoutes(app, "/api/v1", ctx);
  registerApiRoutes(app, "/api", ctx);

  registerDiscoveryRoutes(app);

  // Unknown `/api*` route or unsupported method: keep the `ERR|<code>` wire format instead of
  // Hono's plain "404 Not Found" (Remy's test report). Non-API paths fall through to the default
  // 404 so the SPA fallback in worker.ts / node.ts still decides what the browser sees.
  app.notFound((c) => {
    if (c.req.path === "/api" || c.req.path.startsWith("/api/")) {
      // vooy QA #2: "no such API route" (ERR|not_found) and "no such note" (ERR|page_not_found)
      // are different failures. The plain wire format stays `ERR|not_found`; a JSON caller also
      // gets the hint and the method/path it actually called.
      const wantsJson =
        (c.req.query("format") ?? "").trim().toLowerCase() === "json" ||
        /application\/json/i.test(c.req.header("accept") ?? "");
      if (wantsJson) {
        return c.json(
          {
            ok: false,
            error: "ERR|not_found",
            hint: `Unknown API route or unsupported method: ${c.req.method} ${c.req.path} has no handler. A missing note is 404 ERR|page_not_found (reads: GET /api/v1/pages/:id). Routes: GET /api/v1/openapi.json.`,
            method: c.req.method,
            path: c.req.path,
          },
          404,
        );
      }
      return c.text("ERR|not_found", 404);
    }
    // A share link is the SPA's page. `/p/shr_<token>/` (a trailing slash a chat client adds)
    // did not match the exact route either, so every share path is answered here as well.
    if (isSharePath(c.req.path)) {
      return c.html(SHARE_SHELL_HTML, 200, { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
    }
    return c.text("404 Not Found", 404);
  });

  return app;
}
