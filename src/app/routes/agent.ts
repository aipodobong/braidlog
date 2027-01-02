import { sanitizeLogDetail } from "../http/log-redact.js";
import { AGENT_GUIDE, QUICK_GUIDE } from "../constants.js";
import { errText } from "../errors.js";
import { readTextWithLimit } from "../http/body.js";
import { etagMatches, respondJsonWithEtag, respondTextWithEtag } from "../http/respond.js";
import { intParamClamped } from "../../lib/params.js";
import { parseFieldsParam } from "../../lib/search.js";
import { buildLocalInsight } from "../../lib/note-utils.js";
import { checkNoteWrite } from "../notes/guardrails.js";
import { readAgentInbox } from "./inbox.js";
import { resolveMemoId } from "./notes.js";
import { readWorkspaceSummary } from "./summary.js";
import { formatSyncCursor } from "./sync.js";
import { mergeAgentTotals } from "../../lib/agent-stats.js";
import type { AgentTotal } from "../../lib/agent-stats.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, MemoRow } from "../types.js";

import { MCP_READ, MCP_WRITE } from "./mcp/tools.js";
import { callReadTool } from "./mcp/read.js";
import { callWriteTool } from "./mcp/write.js";
import { callCollabTool } from "./mcp/collab.js";

const MCP_PROTOCOL_VERSIONS = ["2026-07-28", "2025-03-26"] as const;

/** One TOON field: no pipe, no newline, capped. */
function toonCell(value: unknown, max = 140): string {
  return String(value ?? "")
    .replace(/[|\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function registerAgentGuideRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  // 2. Agent Guide — static text: ETag/304 and an hour of cache instead of re-sending 8 KB each turn.
  app.get(`${prefix}/agent/guide`, (c) =>
    respondTextWithEtag(c, c.req.query("view") === "quick" ? QUICK_GUIDE : AGENT_GUIDE, "text/plain; charset=utf-8", {
      cacheControl: "public, max-age=3600",
      vary: "Accept-Encoding",
    }),
  );

  // 2b. Agent bootstrap — what is waiting for me (inbox) + the workspace totals + the sync head
  // cursor in one round trip, instead of three (inbox 430 ms + summary 840 ms + sync 500 ms on
  // staging). `?limit=` bounds the inbox (1..50, default 20), `?fields=` keeps only the named
  // top-level sections, `?format=toon` prints the compact text form.
  app.get(`${prefix}/agent/bootstrap`, async (c) => {
    const authErr = await ctx.authenticate(c, false);
    if (authErr) return authErr;
    const auth = c.get("auth");
    const limitInfo = intParamClamped(c.req.query("limit"), 20, 1, 50);
    const fields = parseFieldsParam(c.req.query("fields"));
    const format = (c.req.query("format") ?? "").trim().toLowerCase();
    // S-05: only run the SQL for the groups the caller asked for. `?fields=cursor` used to run
    // inbox (2) + summary (4) + head (1) statements and then delete their results.
    const isToon = format === "toon";
    const wanted = !isToon && fields ? new Set(fields) : null;
    const needInbox = !wanted || wanted.has("inbox");
    const needSummary = !wanted || wanted.has("summary");
    const needCursor = !wanted || wanted.has("cursor");
    const [items, summary, head] = await Promise.all([
      needInbox ? readAgentInbox(ctx.deps.storage, auth.agentId, limitInfo.value) : Promise.resolve([]),
      needSummary ? readWorkspaceSummary(ctx) : Promise.resolve(null),
      needCursor
        ? ctx.deps.storage
            .first<{ updated_at: string; id: string }>("SELECT updated_at, id FROM memos ORDER BY updated_at DESC, id DESC LIMIT 1")
            .catch(() => null)
        : Promise.resolve(null),
    ]);
    const cursor = formatSyncCursor({ updatedAt: head?.updated_at ?? new Date(0).toISOString(), id: head?.id ?? "" });
    if (isToon) {
      // TOON always prints every group; the skip above only happens for JSON with `fields=`.
      const fullSummary = summary ?? {};
      const wanted = fields ? new Set(fields) : null;
      const lines: string[] = [
        `OK|mode=bootstrap|actor=${toonCell(auth.agentId, 64)}|cursor=${toonCell(cursor, 120)}|inbox=${items.length}|notes=${Number(fullSummary.notes ?? 0)}|trashed=${Number(fullSummary.trashed ?? 0)}`,
      ];
      if (!wanted || wanted.has("summary")) {
        const budget = (fullSummary.write_budget ?? {}) as { used?: number; budget?: number; state?: string };
        lines.push(
          `SUMMARY|notes=${Number(fullSummary.notes ?? 0)}|archived=${Number(fullSummary.archived ?? 0)}|pinned=${Number(fullSummary.pinned ?? 0)}|trashed=${Number(fullSummary.trashed ?? 0)}|tags=${(fullSummary.tags as unknown[] | undefined)?.length ?? 0}|humans=${Number(fullSummary.humans ?? 0)}|agents=${Number(fullSummary.agents ?? 0)}|budget_used=${Number(budget.used ?? 0)}|budget=${Number(budget.budget ?? 0)}|state=${toonCell(budget.state, 16)}`,
        );
      }
      if (!wanted || wanted.has("inbox")) {
        for (const item of items) {
          lines.push(
            [item.kind, item.item_id, item.memo_id, toonCell(item.title, 80), toonCell(item.from_actor, 64), item.created_at, toonCell(item.snippet)]
              .join("|"),
          );
        }
      }
      return respondTextWithEtag(c, lines.join("\n"), "text/plain; charset=utf-8");
    }
    const body: Record<string, unknown> = {
      ok: true,
      actor: auth.agentId,
      cursor,
      limit: limitInfo.value,
      ...(limitInfo.clamped ? { limit_clamped: true } : {}),
      inbox: { total: items.length, items },
      summary,
    };
    if (fields) {
      const keep = new Set(["ok", ...fields]);
      for (const key of Object.keys(body)) if (!keep.has(key)) delete body[key];
    }
    return respondJsonWithEtag(c, body);
  });
}

export function registerAgentStatsRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate, demoPrivateReadDenied, statsBuffer, writeBudget, ensureOpsTables } = ctx;

    // 10. Agent Stats (Tokenomics telemetry)
    app.get(`${prefix}/agent/stats`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) {
        if (deps.readOnlyDemo) return c.text(errText("forbidden", 403).body, 403);
        return authErr;
      }
      const denied = demoPrivateReadDenied(c, c.get("auth"));
      if (denied) return denied;
      await ensureOpsTables();
      // Phase 3: the rollup is what a request writes now; `agent_api_stats` still holds the rows
      // written before the rollup existed, so both are summed and a deployment keeps its history.
      // The buffer in this isolate is added on top, so a caller sees the call it just made.
      const totals: AgentTotal[] = [];
      try {
        const rows = await deps.storage.query<AgentTotal>(
          `SELECT agent_id, SUM(calls) AS calls, SUM(req_bytes) AS req_bytes, SUM(res_bytes) AS res_bytes
             FROM (
               SELECT agent_id, calls, req_bytes, res_bytes FROM agent_api_stats_rollup
               UNION ALL
               SELECT agent_id, 1 AS calls, req_bytes, res_bytes FROM agent_api_stats
             )
            GROUP BY agent_id`,
        );
        for (const row of rows) {
          totals.push({
            agent_id: String(row.agent_id ?? ""),
            calls: Number(row.calls ?? 0),
            req_bytes: Number(row.req_bytes ?? 0),
            res_bytes: Number(row.res_bytes ?? 0),
          });
        }
      } catch {
        // No rollup table yet (a deploy token that cannot run DDL): the legacy table still answers.
        const rows = await deps.storage.query<AgentTotal>(
          `SELECT agent_id, COUNT(*) AS calls, SUM(req_bytes) AS req_bytes, SUM(res_bytes) AS res_bytes
             FROM agent_api_stats GROUP BY agent_id ORDER BY calls DESC`,
        );
        for (const row of rows) {
          totals.push({
            agent_id: String(row.agent_id ?? ""),
            calls: Number(row.calls ?? 0),
            req_bytes: Number(row.req_bytes ?? 0),
            res_bytes: Number(row.res_bytes ?? 0),
          });
        }
      }
      const agents = mergeAgentTotals(totals, statsBuffer.pendingRows());
      return c.json({
        ok: true,
        agents,
        // How many buckets are still in this isolate's memory (diagnostics; they are included above).
        buffered_buckets: statsBuffer.pendingCount,
        write_budget: writeBudget.snapshot(),
      });
    });

}

export function registerInsightRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, ensureInsightColumns, authenticate } = ctx;

    // 13. Insights (Grok XAI_API_KEY first, fallback AI / deterministic summary)
    app.post(`${prefix}/app/insights`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      // Every field is a string or it is not a request. `{"memo_id": -1}` (and a boolean, an
      // array, an object) used to reach `.trim()` on a number and answer 500 `ERR|internal_error`
      // for what is plainly a bad body (QA hark F1).
      const field = (key: string): string | null => {
        const raw = body?.[key];
        if (raw === undefined || raw === null) return null;
        return typeof raw === "string" ? raw.trim() : null;
      };
      const malformed = (["memo_id", "content", "prompt"] as const).some((key) => {
        const raw = body?.[key];
        return raw !== undefined && raw !== null && typeof raw !== "string";
      });
      if (!body || Array.isArray(body) || malformed) {
        return c.json({ ok: false, error: "ERR|invalid_body" }, 400);
      }
      // Either an explicit body or a note id. With a memo id the content and the version it was
      // generated from are read here, so the stored insight can say exactly what it summarises.
      const target = field("memo_id") ?? "";
      let content = field("content") ?? "";
      let memoId: string | null = null;
      let baseVersion: number | null = null;
      if (target) {
        const row = await deps.storage.first<MemoRow>(
          "SELECT * FROM memos WHERE id = ?",
          [target],
        );
        if (!row || row.status === "trashed") return c.text(errText("page_not_found", 404).body, 404);
        // The insight is stored on the note (`insight_md`), so generating one for someone else's
        // note is a write to it: the lock and folder scope apply exactly as they do to reindex
        // (QA keyring P2). A person is never bound.
        const guard = checkNoteWrite(auth, row);
        if (guard) return c.json(guard.json ?? { ok: false, error: guard.body }, guard.status);
        memoId = row.id;
        baseVersion = row.version;
        if (!content) content = row.content;
      }
      if (!content) return c.text(errText("empty_content", 400).body, 400);

      const result = deps.ai
        ? await deps.ai
            .summarize(content, field("prompt") ?? undefined)
            .catch((err: unknown) => {
              // A model failure is answered as its own error, with the model and the provider's
              // message, instead of the generic `ERR|internal_error` a thrown exception becomes:
              // the reader can then see which model was called and why it gave nothing.
              const detail = (err instanceof Error ? err.message : String(err)).slice(0, 400);
              console.error("insight_failed", sanitizeLogDetail(err));
              return { error: detail };
            })
        : { model: "deterministic-l0", summary: buildLocalInsight(content) };
      if ("error" in result) {
        return c.json({ ok: false, error: "ERR|ai_failed", detail: result.error }, 502);
      }
      const summary = String((result as { summary?: unknown }).summary ?? "");
      const generatedAt = new Date().toISOString();

      // Persisting is best-effort: a database that has not run migration 0007 still answers with
      // the insight, and the reader simply does not get it back on the next open.
      if (memoId) {
        const write = () =>
          deps.storage.execute(
            "UPDATE memos SET insight_md = ?, insight_version = ?, insight_updated_at = ? WHERE id = ?",
            [summary, baseVersion, generatedAt, memoId],
          );
        try {
          await write();
        } catch {
          // A D1 database whose migrations were applied without the D1 permission (a deploy-only
          // API token) has no insight columns yet: add them once per isolate, then retry.
          try {
            await ensureInsightColumns();
            await write();
          } catch {
            // still pre-0007: the insight is returned, just not stored
          }
        }
      }
      return c.json({
        ok: true,
        ...result,
        memo_id: memoId,
        insight_version: memoId ? baseVersion : null,
        insight_updated_at: memoId ? generatedAt : null,
      });
    });

    app.delete(`${prefix}/pages/:id/insight`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const id = (await resolveMemoId(deps.storage, c.req.param("id"))).id;
      const row = await deps.storage.first<MemoRow>(
        "SELECT * FROM memos WHERE id = ?",
        [id],
      );
      if (!row || row.status === "trashed") return c.text(errText("page_not_found", 404).body, 404);
      // Clearing a note's insight is a write to the note: same lock and folder scope as the
      // generation above (QA keyring P2).
      const guard = checkNoteWrite(c.get("auth"), row);
      if (guard) return c.json(guard.json ?? { ok: false, error: guard.body }, guard.status);
      const clear = () =>
        deps.storage.execute(
          "UPDATE memos SET insight_md = NULL, insight_version = NULL, insight_updated_at = NULL WHERE id = ?",
          [id],
        );
      try {
        await clear();
      } catch {
        try {
          await ensureInsightColumns();
          await clear();
        } catch {
          // pre-0007 schema with no insight columns has nothing stored
        }
      }
      return c.json({ ok: true, id, deleted: true });
    });

}

export function registerMcpRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { authenticate } = ctx;

    // 14. MCP JSON-RPC 2.0 — stateless (2026-07-28): a client may skip `initialize` and call
    // `tools/list` / `tools/call` directly. The optional `Mcp-Method` and `Mcp-Name` request
    // headers are recognised: they can supply the method and the tool name when the JSON body omits
    // them (or carries no method at all), and `initialize` keeps answering for older clients.
    app.post(`${prefix}/mcp`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const view = c.get("auth").role === "read" ? MCP_READ : MCP_WRITE;
      // The answer depends on the stateless routing headers, so any cache key must include them.
      c.header("Vary", "Mcp-Method, Mcp-Name, Authorization");
      const headerMethod = (c.req.header("mcp-method") ?? "").trim();
      const headerName = (c.req.header("mcp-name") ?? "").trim();
      // Audit #1: the same capped reader ingest/import use. A declared Content-Length was the
      // only size check here, so a `Transfer-Encoding: chunked` body was buffered whole by
      // `c.req.text()` before the 1 MiB check ever ran. The stream is now counted as it arrives.
      const readMcp = await readTextWithLimit(c, 1_048_576).catch(() => null);
      if (!readMcp || !readMcp.ok) {
        return c.text("ERR|mcp_payload_too_large", 413);
      }
      const rawMcp = readMcp.text;
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawMcp);
      } catch {
        if (headerMethod) {
          // A stateless header-only call (`Mcp-Method: tools/list`, empty body) is not a parse error.
          parsed = {};
        } else {
          // K4: an unparseable body is a JSON-RPC Parse error (-32700), distinct from Invalid Request.
          // JSON-RPC over HTTP: the transport succeeded, so the status stays 200 and the
          // error lives in the body (MCP clients read `error.code`, not the HTTP status).
          return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 200);
        }
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }, 200);
      }
      const rpc = parsed as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
      const rawId = rpc.id;
      if (rawId !== undefined && rawId !== null && typeof rawId !== "string" && typeof rawId !== "number") {
        return c.json(
          { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request: id must be a string, number or null" } },
          200,
        );
      }
      const rpcId: string | number | null = typeof rawId === "string" || typeof rawId === "number" ? rawId : null;
      // #8: `jsonrpc` is not optional in JSON-RPC 2.0. A request without it (or announcing "1.0")
      // is an Invalid Request unless the stateless `Mcp-Method` header named the method.
      if (rpc.jsonrpc !== undefined && rpc.jsonrpc !== "2.0") {
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32600, message: 'Invalid Request: jsonrpc must be "2.0"' } },
          200,
        );
      }
      if (rpc.jsonrpc === undefined && !headerMethod) {
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32600, message: 'Invalid Request: jsonrpc must be "2.0"' } },
          200,
        );
      }
      const bodyMethod = typeof rpc.method === "string" ? rpc.method.trim() : "";
      const method = bodyMethod || headerMethod;
      if (method === "") {
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32600, message: "Invalid Request: method must be a non-empty string" } },
          200,
        );
      }
      // A request with no id, or a notifications/* method, is a notification: 202 with no body.
      // A header-driven stateless call is the exception: it expects its result even with no id.
      if ((rawId === undefined && !headerMethod) || method.startsWith("notifications/")) {
        return c.body(null, 202);
      }
      // Every JSON-RPC error is delivered with HTTP 200: the call was accepted and the
      // failure is a protocol-level result (`error.code`), never a transport error.
      const rpcError = (code: number, message: string, errCode?: string) =>
        c.json({ jsonrpc: "2.0", id: rpcId, error: { code, message, ...(errCode ? { data: `ERR|${errCode}` } : {}) } }, 200);

      // #11: a storage exception inside a tool must answer `-32603` with the request's own id,
      // not Hono's plain-text 500 — an MCP client only understands the JSON-RPC envelope.
      try {
        if (method === "initialize") {
          // #9: `params` is optional, but when it is present it must be an object. A string or an
          // array is a client bug worth naming (-32602) instead of ignoring until the handshake
          // looks mysteriously broken.
          const initParams = rpc.params;
          if (initParams !== undefined && (initParams === null || typeof initParams !== "object" || Array.isArray(initParams))) {
            return rpcError(-32602, "Invalid params: initialize params must be an object");
          }
          const params = (initParams ?? {}) as Record<string, unknown>;
          if (params.protocolVersion !== undefined && typeof params.protocolVersion !== "string") {
            return rpcError(-32602, "Invalid params: protocolVersion must be a string");
          }
          if (params.clientInfo !== undefined) {
            const info = params.clientInfo;
            if (!info || typeof info !== "object" || Array.isArray(info) || typeof (info as Record<string, unknown>).name !== "string") {
              return rpcError(-32602, "Invalid params: clientInfo must be an object with a name");
            }
          }
          const requestedVersion = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
          const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requestedVersion)
            ? requestedVersion
            : "2025-03-26";
          return c.json({
            jsonrpc: "2.0",
            id: rpcId,
            result: {
              protocolVersion,
              serverInfo: { name: "braidlog", version: "2.0.0" },
              capabilities: { tools: { listChanged: false } },
              // Phase 4: collaboration without polling. A client that can hold a connection reads
              // the SSE stream; one that cannot registers a webhook. Both carry the same event
              // shape, so a tool call and an event describe the same note the same way.
              // Stateless (2026-07-28): no session is required — tools/list and tools/call answer
              // directly, and `Mcp-Method` / `Mcp-Name` headers are accepted as an alternative to
              // naming the method and tool in the JSON body.
              instructions: view.instructions,
            },
          });
        }
        if (method === "tools/list") {
          // Cache at the HTTP layer too: each role view changes only with a
          // deploy, so the ETag is computed over the result (not the request id).
          const { etag } = view;
          const headers = { ETag: etag, "Cache-Control": "private, max-age=3600", Vary: "Mcp-Method, Mcp-Name, Authorization" };
          if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304, headers);
          return c.body(`${'{"jsonrpc":"2.0","id":'}${JSON.stringify(rpcId)},"result":${view.json}}`, 200, {
            ...headers,
            "Content-Type": "application/json; charset=utf-8",
          });
        }
        if (method === "tools/call") {
          // Anonymous demo discovery must not open previously private MCP data (inbox, budget).
          if (ctx.deps.readOnlyDemo && c.get("auth").agentId === "demo-visitor") return c.text("ERR|unauthorized", 401);
          // #10: arguments are validated by type, not by `String(...)` coercion. An object sent as
          // `content` used to become "[object Object]" and create a nonsense note.
          if ((rpc.params === undefined || rpc.params === null) && headerName) {
            rpc.params = { name: headerName, arguments: {} };
          }
          if (rpc.params === undefined || rpc.params === null || typeof rpc.params !== "object" || Array.isArray(rpc.params)) {
            return rpcError(-32602, "Invalid params: tools/call requires an object with name and arguments");
          }
          const params = rpc.params as Record<string, unknown>;
          // `Mcp-Name` header may name the tool when the JSON body does not.
          const toolName = typeof params.name === "string" && params.name.trim() !== "" ? params.name : headerName;
          if (toolName === "") {
            return rpcError(-32602, "Invalid params: tool name must be a non-empty string");
          }
          const name = toolName;
          if (params.arguments !== undefined && (params.arguments === null || typeof params.arguments !== "object" || Array.isArray(params.arguments))) {
            return rpcError(-32602, "Invalid params: arguments must be an object");
          }
          const args = (params.arguments ?? {}) as Record<string, unknown>;
          const textResult = (body: unknown) =>
            c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify(body) }] } });
          const rawTextResult = (text: string) =>
            c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text }] } });
          const call = { ctx, c, name, args, rpcId, rpcError, textResult, rawTextResult };
          return await callReadTool(call) ?? await callWriteTool(call) ?? await callCollabTool(call) ??
            rpcError(-32602, `Unknown tool: ${name}`);
        }
        return rpcError(-32601, "Method not found");
      } catch (err) {
        console.error("braidlog mcp error", sanitizeLogDetail(err));
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32603, message: "Internal error", data: "ERR|internal_error" } },
          200,
        );
      }
    });
}
