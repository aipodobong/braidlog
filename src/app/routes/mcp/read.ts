import { ACTIVE_NOTE } from "../../notes/validity.js";
import { isoSinceParam } from "../../../lib/params.js";
import { readContextPack } from "../../notes/context-pack.js";
import { readAgentInbox } from "../inbox.js";
import { parseReadOptionsFromMcp } from "../../notes/read-options.js";
import { readNoteCore, readColumns } from "../../notes/read.js";
import { resolveMemoId } from "../notes.js";
import { executeNoteQuery } from "../query.js";
import type { MemoRow } from "../../types.js";

import type { ToolCall } from "./call.js";

export async function callReadTool(call: ToolCall): Promise<Response | undefined> {
  const { ctx, name, args, c, rpcId, rpcError, textResult, rawTextResult } = call;
  const { deps, writeBudget } = ctx;
  if (name === "get_inbox") {
    const auth = c.get("auth");
    if (args.limit !== undefined && typeof args.limit !== "number") {
      return rpcError(-32602, "Invalid params: limit must be a number", "invalid_limit");
    }
    const requested = Number(args.limit ?? 20);
    const limit = Number.isFinite(requested) ? Math.min(Math.max(Math.trunc(requested), 1), 50) : 20;
    const items = await readAgentInbox(deps.storage, auth.agentId, limit);
    return textResult({ ok: true, actor: auth.agentId, total: items.length, items });
  }

  if (name === "list_comments") {
    if (typeof args.id !== "string" || !args.id.trim()) {
      return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
    }
    const resolved = await resolveMemoId(deps.storage, args.id.trim());
    const memo = await deps.storage.first<{ id: string; status: string }>("SELECT id, status FROM memos WHERE id = ?", [resolved.id]);
    if (!memo) return rpcError(-32004, "Note not found");
    // Lean by default: a 32 KB agent comment read as 33 KB here while REST view=summary
    // was 600 B. `view=full` brings the whole text back on purpose.
    let view = "summary";
    if (args.view !== undefined) {
      if (typeof args.view !== "string") return rpcError(-32602, "Invalid params: view must be a string", "invalid_view");
      const requestedView = args.view.trim().toLowerCase();
      if (requestedView !== "summary" && requestedView !== "lean" && requestedView !== "full") {
        return rpcError(-32602, "Invalid params: view must be summary, lean or full", "invalid_view");
      }
      view = requestedView === "full" ? "full" : "summary";
    }
    if (args.limit !== undefined && typeof args.limit !== "number") {
      return rpcError(-32602, "Invalid params: limit must be a number", "invalid_limit");
    }
    const limitRequested = args.limit === undefined ? 50 : Number(args.limit);
    const limit = Number.isFinite(limitRequested) ? Math.min(Math.max(Math.trunc(limitRequested), 1), 500) : 50;
    const limitClamped = args.limit !== undefined && (!Number.isFinite(limitRequested) || Math.trunc(limitRequested) !== limit)
      ? { limit_clamped: true }
      : {};
    if (args.since !== undefined && typeof args.since !== "string") {
      return rpcError(-32602, "Invalid params: since must be a string", "invalid_since");
    }
    if (memo.status === "trashed") {
      return textResult({ ok: true, id: memo.id, view, total: 0, has_more: false, next_cursor: null, items: [], trashed: true });
    }
    const sinceRaw = typeof args.since === "string" ? args.since.trim() : "";
    const sincePair = (() => {
      if (!sinceRaw) return null;
      const at = sinceRaw.indexOf("|");
      if (at <= 0) return null;
      const createdAt = sinceRaw.slice(0, at).trim();
      const commentId = sinceRaw.slice(at + 1).trim();
      if (!createdAt || !commentId || Number.isNaN(Date.parse(createdAt))) return null;
      return { createdAt, id: commentId };
    })();
    const sinceIso = sinceRaw && !sincePair ? isoSinceParam(sinceRaw) : "";
    const where = sincePair ? "memo_id = ? AND (created_at, id) > (?, ?)" : sinceIso ? "memo_id = ? AND created_at > ?" : "memo_id = ?";
    const sqlParams: Array<string | number> = sincePair
      ? [memo.id, sincePair.createdAt, sincePair.id, limit + 1]
      : sinceIso
        ? [memo.id, sinceIso, limit + 1]
        : [memo.id, limit + 1];
    const rows = await deps.storage.query<Record<string, unknown>>(
      `SELECT id, ${view === "summary" ? "substr(content,1,200) AS content" : "content"}, author, created_at, updated_at, parent_id,
              (SELECT p.author FROM comments p WHERE p.id = comments.parent_id) AS parent_author
         FROM comments WHERE ${where} ORDER BY created_at ASC, id ASC LIMIT ?`,
      sqlParams,
    );
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return textResult({
      ok: true,
      id: memo.id,
      view,
      total: page.length,
      has_more: hasMore,
      next_cursor: hasMore && last ? `${String(last.created_at)}|${String(last.id)}` : null,
      ...limitClamped,
      items: page.map((row) =>
        view === "summary" ? { ...row, content: String(row.content ?? "").slice(0, 200) } : row,
      ),
    });
  }
  if (name === "query_notes") {
    if (typeof args.q !== "string") return rpcError(-32602, "Invalid params: q must be a string", "invalid_query");
    // An empty query used to match everything (`instr(content, '') > 0`), which made a
    // stray tool call dump the whole workspace. It is an invalid argument, not a search.
    const q = args.q.trim();
    if (!q) return rpcError(-32602, "Query must not be empty", "invalid_query");
    if (args.limit !== undefined && typeof args.limit !== "number") {
      return rpcError(-32602, "Invalid params: limit must be a number", "invalid_limit");
    }
    if (args.offset !== undefined && (typeof args.offset !== "number" || !Number.isInteger(args.offset) || args.offset < 0)) {
      return rpcError(-32602, "Invalid params: offset must be a non-negative integer", "invalid_offset");
    }
    if (args.max_tokens !== undefined && (typeof args.max_tokens !== "number" || !Number.isInteger(args.max_tokens) || args.max_tokens < 1)) {
      return rpcError(-32602, "Invalid params: max_tokens must be a positive integer", "invalid_max_tokens");
    }
    const textArg = (key: string): { ok: true; value: string | undefined } | { ok: false } => {
      const value = args[key];
      if (value === undefined || value === null) return { ok: true, value: undefined };
      if (typeof value !== "string") return { ok: false };
      return { ok: true, value };
    };
    const cursor = textArg("cursor");
    const status = textArg("status");
    if (args.shared !== undefined && typeof args.shared !== "boolean") {
      return rpcError(-32602, "Invalid params: shared must be a boolean", "invalid_shared");
    }
    const visibility = textArg("visibility");
    if (!visibility.ok) return rpcError(-32602, "Invalid visibility", "invalid_visibility");
    const folder = textArg("folder");
    const actor = textArg("actor");
    const tag = textArg("tag");
    const sortBy = textArg("sort_by");
    const sort = textArg("sort");
    const order = textArg("order");
    const fields = textArg("fields");
    const format = textArg("format");
    const workArg = textArg("work");
    if (![cursor, status, folder, actor, tag, sortBy, sort, order, fields, format, workArg].every((entry) => entry.ok)) {
      return rpcError(-32602, "Invalid params: query arguments must be strings", "invalid_payload");
    }
    let snippet: string | undefined;
    if (args.snippet !== undefined) {
      if (typeof args.snippet === "boolean" || typeof args.snippet === "number" || typeof args.snippet === "string") {
        snippet = args.snippet && args.snippet !== "0" && args.snippet !== "false" ? "1" : "";
      } else {
        return rpcError(-32602, "Invalid params: snippet must be a boolean", "invalid_payload");
      }
    }
    let pinned: string | undefined;
    if (args.pinned !== undefined) {
      if (typeof args.pinned === "boolean") pinned = args.pinned ? "1" : "0";
      else if (typeof args.pinned === "number") pinned = args.pinned ? "1" : "0";
      else if (typeof args.pinned === "string") pinned = args.pinned;
      else return rpcError(-32602, "Invalid params: pinned must be a boolean", "invalid_pinned");
    }
    // The same implementation REST GET /api/v1/query runs: same FTS ranking, semantic
    // fallback, cursor, limit clamp, fields / max_tokens projection and toon writer.
    const outcome = await executeNoteQuery(ctx, {
      q,
      limit: args.limit === undefined ? undefined : String(args.limit),
      offset: args.offset === undefined ? undefined : String(args.offset),
      cursor: (cursor as { value: string | undefined }).value,
      visibility: visibility.value,
      shared: args.shared ? "1" : undefined,
      status: (status as { value: string | undefined }).value,
      folder: (folder as { value: string | undefined }).value,
      actor: (actor as { value: string | undefined }).value,
      tag: (tag as { value: string | undefined }).value,
      pinned,
      sort_by: (sortBy as { value: string | undefined }).value,
      sort: (sort as { value: string | undefined }).value,
      order: (order as { value: string | undefined }).value,
      fields: (fields as { value: string | undefined }).value,
      max_tokens: args.max_tokens === undefined ? undefined : String(args.max_tokens),
      format: (format as { value: string | undefined }).value,
      snippet,
      validity: args.validity,
      work: (workArg as { value: string | undefined }).value,
    });
    if (!outcome.ok) return rpcError(-32602, `Invalid params: ${outcome.error}`, outcome.error);
    if (outcome.format === "toon") return rawTextResult(outcome.toon);
    return textResult(outcome.payload);
  }
  if (name === "read_note") {
    if (typeof args.id !== "string" || !args.id.trim()) {
      return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
    }
    // A short id prefix (`a897fccc`, `a897fccc-487f`, `a897fccc487f`) resolves exactly as
    // `GET /pages/:id` resolves it.
    const resolved = await resolveMemoId(deps.storage, args.id.trim());
    const parsed = parseReadOptionsFromMcp(args);
    if (!parsed.ok) return rpcError(-32602, "Invalid params: " + parsed.code, parsed.code);
    // R5: archived notes are readable over REST (`GET /pages/:id`), so MCP reads them too;
    // only trash stays out of reach.
    const row = await deps.storage.first<MemoRow>(
      `SELECT ${readColumns(parsed.options)} FROM memos WHERE id = ? AND status IN ('normal', 'archived')`, [resolved.id],
    );
    if (!row) return rpcError(-32004, "Note not found");
    const result = await readNoteCore(ctx, row, { ...parsed.options, contentAlias: true });
    if (!result.ok) {
      const headings = result.extra.available_headings as { text: string }[] | undefined;
      const hint = headings ? "Section not found. Available: " + headings.map(h => h.text).join(" | ") : result.hint;
      return rpcError(-32602, hint, result.code);
    }
    return rawTextResult(result.wire);
  }

  if (name === "get_summary") {
    const auth = c.get("auth");
    const [noteRow] = await deps.storage.batch([
      {
        sql: `SELECT SUM(CASE WHEN status = 'normal' THEN 1 ELSE 0 END) AS notes,
                     SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived
                FROM memos m WHERE ${ACTIVE_NOTE} AND status IN ('normal', 'archived')`,
        params: [],
      },
    ]) as [Array<{ notes: number; archived: number | null }>];
    const tagRow = await deps.storage.first<{ tags: number }>(
      `SELECT COUNT(DISTINCT json_each.value) AS tags FROM memos m, json_each(m.tags_json) WHERE ${ACTIVE_NOTE} AND m.status = 'normal'`,
    );
    const actors = await deps.storage.query<{ last_actor: string }>(
      `SELECT DISTINCT last_actor FROM memos m WHERE ${ACTIVE_NOTE} AND status = 'normal' AND last_actor IS NOT NULL AND last_actor != ''`,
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
              write_budget: {
                day: budget.day,
                day_timezone: budget.day_timezone,
                resets_at: budget.resets_at,
                used: budget.used,
                budget: budget.budget,
                state: budget.state,
              },
              caller: auth.agentId,
            }),
          },
        ],
      },
    });
  }

  if (name === "context_pack") {
    if (args.tags !== undefined) {
      if (!Array.isArray(args.tags) || !args.tags.every((entry) => typeof entry === "string")) {
        return rpcError(-32602, "Invalid params: tags must be an array of strings", "invalid_payload");
      }
      if (args.tags.length > 20) return rpcError(-32602, "Invalid params: at most 20 tags", "invalid_payload");
    }
    if (args.pinned !== undefined && typeof args.pinned !== "boolean") {
      return rpcError(-32602, "Invalid params: pinned must be a boolean", "invalid_payload");
    }
    if (args.max_chars !== undefined && (typeof args.max_chars !== "number" || !Number.isInteger(args.max_chars))) {
      return rpcError(-32602, "Invalid params: max_chars must be an integer", "invalid_payload");
    }
    if (args.limit !== undefined && (typeof args.limit !== "number" || !Number.isInteger(args.limit))) {
      return rpcError(-32602, "Invalid params: limit must be an integer", "invalid_payload");
    }
    const outcome = await readContextPack(ctx, {
      tags: args.tags as string[] | undefined,
      pinned: args.pinned as boolean | undefined,
      max_chars: args.max_chars as number | undefined,
      limit: args.limit as number | undefined,
    });
    if (!outcome.ok) return rpcError(-32602, `Invalid params: ${outcome.error}`, outcome.error);
    return textResult({ ok: true, generated_at: new Date().toISOString(), ...outcome.result });
  }
}
