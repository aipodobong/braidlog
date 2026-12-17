// Agent-facing surfaces: the guide, byte telemetry, insights and the MCP endpoint.
import { AGENT_GUIDE, MAX_COMMENT_BYTES } from "../constants.js";
import { errText } from "../errors.js";
import { readTextWithLimit } from "../http/body.js";
import { buildLocalInsight, extractHeadingsL1, extractSummaryL0, extractTags, extractTitle, sha256Hex, stripFrontmatter } from "../../lib/note-utils.js";
import { carriesScope, checkNoteWrite } from "../notes/guardrails.js";
import { mergeAgentTotals } from "../../lib/agent-stats.js";
import type { AgentTotal } from "../../lib/agent-stats.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, MemoRow } from "../types.js";

/**
 * MCP behaviour hints (MCP 2025-03-26, `Tool.annotations`). All four are declared on every tool,
 * explicitly, so a client can decide what to ask before it runs anything and never has to guess
 * from the name.
 *
 * `ingest_note` is `idempotentHint: true` because it is not a plain create: the note is keyed by
 * `sha256(content)` in `ingest_hash`, so the same content answers with the note that already
 * exists (`dedup: 1`, trashed notes restored) instead of adding a second one. Repeating the call
 * therefore leaves the workspace as it was.
 */
const MCP_TOOLS = [
  {
    name: "query_notes",
    description: "Search notes with L0 summaries (q is required; optional limit 1..50)",
    inputSchema: { type: "object", properties: { q: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["q"] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "read_note",
    description: "Read note by ID",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "ingest_note",
    description: "Create note",
    inputSchema: { type: "object", properties: { content: { type: "string" } }, required: ["content"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_summary",
    description: "Workspace totals (notes, tags, actors) and the day's D1 write budget",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "update_note",
    description: "Replace a note's Markdown. expected_version is required: a stale write is refused, not merged",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        content: { type: "string" },
        expected_version: { type: "integer", minimum: 1 },
      },
      required: ["id", "content", "expected_version"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "add_comment",
    description: "Comment on a note without editing it (the way a comment-only agent proposes a change)",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, content: { type: "string" } },
      required: ["id", "content"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
] as const;

export function registerAgentGuideRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {

    // 2. Agent Guide
    app.get(`${prefix}/agent/guide`, (c) => c.text(AGENT_GUIDE));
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
              console.error("insight_failed", detail);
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
      const id = c.req.param("id");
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
  const { deps, safeSyncWikilinkEdges, syncInboundWikilinks, authenticate, emitChange, writeBudget } = ctx;

    // 14. MCP JSON-RPC 2.0
    app.post(`${prefix}/mcp`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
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
        // K4: an unparseable body is a JSON-RPC Parse error (-32700), distinct from Invalid Request.
        // JSON-RPC over HTTP: the transport succeeded, so the status stays 200 and the
        // error lives in the body (MCP clients read `error.code`, not the HTTP status).
        return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 200);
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
      // is an Invalid Request — and, like every protocol error, it still answers HTTP 200.
      if (rpc.jsonrpc !== "2.0") {
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32600, message: 'Invalid Request: jsonrpc must be "2.0"' } },
          200,
        );
      }
      if (typeof rpc.method !== "string" || rpc.method.trim() === "") {
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32600, message: "Invalid Request: method must be a non-empty string" } },
          200,
        );
      }
      const method = rpc.method;
      // A request with no id, or a notifications/* method, is a notification: 202 with no body.
      if (rawId === undefined || method.startsWith("notifications/")) {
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
          return c.json({
            jsonrpc: "2.0",
            id: rpcId,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "braidlog", version: "2.0.0" },
              capabilities: { tools: {} },
              // Phase 4: collaboration without polling. A client that can hold a connection reads
              // the SSE stream; one that cannot registers a webhook. Both carry the same event
              // shape, so a tool call and an event describe the same note the same way.
              instructions: [
                "Braidlog MCP: query_notes, read_note, ingest_note, get_summary, update_note, add_comment.",
                "update_note requires expected_version; a 409 answer carries the current version.",
                "Live events: GET /api/v1/events/stream (SSE, text/event-stream, `Last-Event-ID` replays).",
                "No long connection: POST /api/v1/webhooks registers a signed POST per matching event.",
                "Cheap catch-up after a disconnect: GET /api/v1/sync?cursor=<cursor> (weak ETag, 304).",
              ].join(" "),
            },
          });
        }
        if (method === "tools/list") {
          return c.json({
            jsonrpc: "2.0",
            id: rpcId,
            result: { tools: MCP_TOOLS },
          });
        }
        if (method === "tools/call") {
          // #10: arguments are validated by type, not by `String(...)` coercion. An object sent as
          // `content` used to become "[object Object]" and create a nonsense note.
          if (rpc.params === undefined || rpc.params === null || typeof rpc.params !== "object" || Array.isArray(rpc.params)) {
            return rpcError(-32602, "Invalid params: tools/call requires an object with name and arguments");
          }
          const params = rpc.params as Record<string, unknown>;
          if (typeof params.name !== "string" || params.name.trim() === "") {
            return rpcError(-32602, "Invalid params: tool name must be a non-empty string");
          }
          const name = params.name;
          if (params.arguments !== undefined && (params.arguments === null || typeof params.arguments !== "object" || Array.isArray(params.arguments))) {
            return rpcError(-32602, "Invalid params: arguments must be an object");
          }
          const args = (params.arguments ?? {}) as Record<string, unknown>;
          if (name === "query_notes") {
            if (typeof args.q !== "string") return rpcError(-32602, "Invalid params: q must be a string", "invalid_query");
            // An empty query used to match everything (`instr(content, '') > 0`), which made a
            // stray tool call dump the whole workspace. It is an invalid argument, not a search.
            const q = args.q.trim();
            if (!q) return rpcError(-32602, "Query must not be empty", "invalid_query");
            if (args.limit !== undefined && typeof args.limit !== "number") {
              return rpcError(-32602, "Invalid params: limit must be a number", "invalid_limit");
            }
            const requested = Number(args.limit ?? 10);
            const limit = Number.isFinite(requested) ? Math.min(Math.max(Math.trunc(requested), 1), 50) : 10;
            const rows = await deps.storage.query(
              `SELECT id, title, summary_l0, folder, pinned, version, updated_at
                 FROM memos
                WHERE status = 'normal'
                  AND (instr(lower(content), lower(?)) > 0 OR instr(lower(title), lower(?)) > 0)
                ORDER BY pinned DESC, updated_at DESC
                LIMIT ?`,
              [q, q, limit],
            );
            return c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify(rows) }] } });
          }
          if (name === "read_note") {
            if (typeof args.id !== "string" || !args.id.trim()) {
              return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
            }
            // R5: archived notes are readable over REST (`GET /pages/:id`), so MCP reads them too;
            // only trash stays out of reach.
            const row = await deps.storage.first(
              "SELECT id, title, content, version, status FROM memos WHERE id = ? AND status IN ('normal', 'archived')",
              [args.id.trim()],
            );
            if (!row) return rpcError(-32004, "Note not found");
            return c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify(row) }] } });
          }
          if (name === "ingest_note") {
            const auth = c.get("auth");
            if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
            if (auth.role === "read") return rpcError(-32003, "Read-only token cannot create notes", "forbidden_read_only_token");
            // MCP is a write surface too: the REST ingest refuses a comment-only token and a
            // token whose folders are scoped, and this tool had no such check, so it was the way
            // around both (QA keyring P1). `ingest_note` takes no folder, so a scoped token could
            // only land outside its scope — it is refused outright.
            if (auth.commentOnly) {
              return rpcError(-32003, "Comment-only token cannot create notes", "comment_only_token");
            }
            if (carriesScope(auth)) {
              return rpcError(-32003, "A scoped token cannot create notes over MCP; use POST /api/v1/ingest with a folder", "folder_scope_denied");
            }
            if (typeof args.content !== "string") {
              return rpcError(-32602, "Invalid params: content must be a string", "invalid_content");
            }
            const content = stripFrontmatter(args.content);
            if (!content.trim()) return rpcError(-32602, "Empty content", "empty_content");
            const hash = await sha256Hex(content);
            const existing = await deps.storage.first<{ id: string; version: number; status: string }>(
              "SELECT id, version, status FROM memos WHERE ingest_hash = ?",
              [hash],
            );
            if (existing) {
              const text = async (body: Record<string, unknown>) =>
                c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify(body) }] } });
              if (existing.status === "trashed") {
                // M2: dedup must restore a trashed note exactly like REST POST /ingest.
                await deps.storage.execute(
                  "UPDATE memos SET status = 'normal', deleted_at = NULL, last_actor = ?, updated_at = ? WHERE id = ?",
                  [auth.agentId, new Date().toISOString(), existing.id],
                );
                await safeSyncWikilinkEdges(existing.id, content);
                await syncInboundWikilinks(extractTitle(content), existing.id).catch(() => 0);
                await emitChange(c, "note.restored", { id: existing.id, title: extractTitle(content), version: existing.version }, auth.agentId, {
                  via: "mcp_dedup_restore",
                });
                return text({ ok: true, id: existing.id, version: existing.version, dedup: 1, restored: 1 });
              }
              await safeSyncWikilinkEdges(existing.id, content);
              return text({ ok: true, id: existing.id, version: existing.version, dedup: 1 });
            }
            const id = crypto.randomUUID();
            const now = new Date().toISOString();
            const title = extractTitle(content);
            try {
              await deps.storage.execute(
                "INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, ingest_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'normal', ?, ?, ?)",
                [id, content, title, extractSummaryL0(content), JSON.stringify(extractHeadingsL1(content)), JSON.stringify(extractTags(content)), auth.agentId, hash, now, now],
              );
            } catch {
              const race = await deps.storage.first<{ id: string; version: number }>("SELECT id, version FROM memos WHERE ingest_hash = ?", [hash]);
              if (race) {
                return c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, id: race.id, version: race.version, dedup: 1 }) }] } });
              }
              return rpcError(-32603, "Could not create the note", "ingest_failed");
            }
            // M2: a new MCP note gets the same vector + wikilink work as a REST ingest.
            if (deps.vector) {
              await deps.vector.upsert(id, `${title}\n${extractSummaryL0(content)}\n${content.slice(0, 2000)}`, { title }).catch(() => {});
            }
            await safeSyncWikilinkEdges(id, content);
            await syncInboundWikilinks(title, id).catch(() => 0);
            await emitChange(c, "note.created", { id, title, version: 1 }, auth.agentId, { via: "mcp" });
            return c.json({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, id, version: 1, dedup: 0, actor: auth.agentId }) }] } });
          }
          if (name === "get_summary") {
            const auth = c.get("auth");
            const [noteRow] = await deps.storage.batch([
              {
                sql: `SELECT SUM(CASE WHEN status = 'normal' THEN 1 ELSE 0 END) AS notes,
                             SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived
                        FROM memos WHERE status IN ('normal', 'archived')`,
                params: [],
              },
            ]) as [Array<{ notes: number; archived: number | null }>];
            const tagRow = await deps.storage.first<{ tags: number }>(
              "SELECT COUNT(DISTINCT json_each.value) AS tags FROM memos m, json_each(m.tags_json) WHERE m.status = 'normal'",
            );
            const actors = await deps.storage.query<{ last_actor: string }>(
              "SELECT DISTINCT last_actor FROM memos WHERE status = 'normal' AND last_actor IS NOT NULL AND last_actor != ''",
            );
            const budget = writeBudget.snapshot();
            return c.json({
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      ok: true,
                      notes: Number(noteRow[0]?.notes ?? 0),
                      archived: Number(noteRow[0]?.archived ?? 0),
                      tags: Number(tagRow?.tags ?? 0),
                      actors: actors.map((row) => row.last_actor),
                      write_budget: { day: budget.day, used: budget.used, budget: budget.budget, state: budget.state },
                      caller: auth.agentId,
                    }),
                  },
                ],
              },
            });
          }
          if (name === "update_note") {
            const auth = c.get("auth");
            if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
            if (auth.role === "read") return rpcError(-32003, "Read-only token cannot edit notes", "forbidden_read_only_token");
            if (typeof args.id !== "string" || !args.id.trim()) {
              return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
            }
            if (typeof args.content !== "string") {
              return rpcError(-32602, "Invalid params: content must be a string", "invalid_content");
            }
            if (typeof args.expected_version !== "number" || !Number.isInteger(args.expected_version) || args.expected_version < 1) {
              return rpcError(-32602, "Invalid params: expected_version must be a positive integer", "invalid_expected_version");
            }
            const id = args.id.trim();
            const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]);
            if (!row) return rpcError(-32004, "Note not found");
            // The same guard the REST save uses: a human lock and a folder scope both bind here.
            const guard = checkNoteWrite(auth, row, { targetFolder: row.folder ?? null });
            if (guard) return rpcError(-32003, guard.body, guard.body.replace(/^ERR\|/, ""));
            if (args.expected_version !== row.version) {
              return c.json({
                jsonrpc: "2.0",
                id: rpcId,
                error: {
                  code: -32009,
                  message: "Version conflict",
                  data: `ERR|version_conflict current_version=${row.version}`,
                },
              });
            }
            const nextContent = stripFrontmatter(args.content);
            if (!nextContent.trim()) return rpcError(-32602, "Empty content", "empty_content");
            const nextTitle = extractTitle(nextContent);
            const nextVersion = row.version + 1;
            const now = new Date().toISOString();
            const nextHash = await sha256Hex(nextContent);
            try {
              await deps.storage.batch([
                {
                  sql: `UPDATE memos
                           SET content = ?, title = ?, summary_l0 = ?, headings_json = ?, tags_json = ?,
                               version = ?, last_actor = ?, updated_at = ?,
                               ingest_hash = CASE WHEN EXISTS (SELECT 1 FROM memos WHERE ingest_hash = ? AND id != ?) THEN NULL ELSE ? END
                         WHERE id = ? AND version = ? AND status != 'trashed'`,
                  params: [
                    nextContent,
                    nextTitle,
                    extractSummaryL0(nextContent),
                    JSON.stringify(extractHeadingsL1(nextContent)),
                    JSON.stringify(extractTags(nextContent)),
                    nextVersion,
                    auth.agentId,
                    now,
                    nextHash,
                    id,
                    nextHash,
                    id,
                    row.version,
                  ],
                },
                {
                  sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at)
                        SELECT ?, ?, ?, ?, 'edit', ?, ?
                         WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ?)
                           AND NOT EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content != ?)`,
                  params: [crypto.randomUUID(), id, row.version, row.content, auth.agentId, now, id, nextVersion, id, nextVersion, nextContent],
                },
              ]);
            } catch (err) {
              console.error("mcp_update_failed", err instanceof Error ? err.message : String(err));
              return rpcError(-32603, "Could not update the note", "update_failed");
            }
            // Derived state: the wikilink graph and the vector index follow the same tail path.
            await safeSyncWikilinkEdges(id, nextContent);
            await syncInboundWikilinks(nextTitle, id).catch(() => 0);
            if (deps.vector) {
              await deps.vector.upsert(id, `${nextTitle}\n${nextContent.slice(0, 2000)}`, { title: nextTitle }).catch(() => {});
            }
            await emitChange(c, "note.updated", { id, title: nextTitle, version: nextVersion }, auth.agentId, {
              via: "mcp",
              folder: row.folder ?? "",
            });
            return c.json({
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({ ok: true, id, version: nextVersion, title: nextTitle, updated_at: now }),
                  },
                ],
              },
            });
          }
          if (name === "add_comment") {
            const auth = c.get("auth");
            if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
            if (typeof args.id !== "string" || !args.id.trim()) {
              return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
            }
            if (typeof args.content !== "string" || !args.content.trim()) {
              return rpcError(-32602, "Invalid params: content must not be empty", "empty_content");
            }
            const id = args.id.trim();
            const note = await deps.storage.first<{ id: string; title: string; status: string }>(
              "SELECT id, title, status FROM memos WHERE id = ?",
              [id],
            );
            if (!note || note.status === "trashed") return rpcError(-32004, "Note not found");
            const text = args.content.trim();
            // A comment is capped like a REST comment (MAX_COMMENT_BYTES), and a folder scope still
            // applies: a token issued for one folder must not comment elsewhere.
            const bytes = new TextEncoder().encode(text).byteLength;
            if (bytes > MAX_COMMENT_BYTES) return rpcError(-32602, "Comment is too long", "comment_too_long");
            if (carriesScope(auth)) {
              const row = await deps.storage.first<{ folder: string | null }>("SELECT folder FROM memos WHERE id = ?", [id]);
              const folder = String(row?.folder ?? "");
              const allowed = (auth.allowedFolders ?? []).map((entry) => entry.replace(/^\/+|\/+$/g, ""));
              const within = allowed.some((entry) => folder === entry || folder.startsWith(`${entry}/`));
              if (!within) return rpcError(-32003, "Folder scope denied", "folder_scope_denied");
            }
            const commentId = crypto.randomUUID();
            const now = new Date().toISOString();
            await deps.storage.execute(
              "INSERT INTO comments (id, memo_id, content, author, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
              [commentId, id, text, auth.agentId, now, now],
            );
            await emitChange(c, "comment.created", { id, version: null }, auth.agentId, { comment_id: commentId, via: "mcp" });
            return c.json({
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({ ok: true, id, comment_id: commentId, author: auth.agentId, created_at: now }),
                  },
                ],
              },
            });
          }
          return rpcError(-32602, `Unknown tool: ${name}`);
        }
        return rpcError(-32601, "Method not found");
      } catch (err) {
        console.error("braidlog mcp error", err);
        return c.json(
          { jsonrpc: "2.0", id: rpcId, error: { code: -32603, message: "Internal error", data: "ERR|internal_error" } },
          200,
        );
      }
    });
}
