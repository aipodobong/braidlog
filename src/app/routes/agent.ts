import { blogTransition } from "../../lib/blog-lifecycle.js";
// Agent-facing surfaces: the guide, byte telemetry, insights and the MCP endpoint.
import { AGENT_GUIDE, QUICK_GUIDE, MAX_COMMENT_BYTES, MAX_TAGS, MAX_TAG_LEN } from "../constants.js";
import { batchChanges, errText, errWithHint } from "../errors.js";
import { readTextWithLimit } from "../http/body.js";
import { noteWebUrl } from "../http/note-url.js";
import { etagMatches, respondJsonWithEtag, respondTextWithEtag, weakEtagOf } from "../http/respond.js";
import { intParamClamped, isoSinceParam } from "../../lib/params.js";
import { parseFieldsParam } from "../../lib/search.js";
import { buildLocalInsight, diffBlocks, extractHeadingsL1, extractSummaryL0, extractTags, extractTitle, markdownToBlocks, normalizeFolder, normalizeTags, publicBlocks, sha256Hex, stripFrontmatter } from "../../lib/note-utils.js";
import { carriesScope, checkNoteScope, checkNoteWrite, checkTokenWrite, knownMentionActors, syncMentions, unknownMentionWarnings } from "../notes/guardrails.js";
import { parseWorkInput, workFromRow, type WorkColumns } from "../../lib/note-work.js";
import { readContextPack } from "../notes/context-pack.js";
import { mergeTags, parseExplicitTags, parseMemoMeta, tagsTooLong } from "../notes/meta.js";
import { commitNoteContent, parseEditReason } from "../notes/commit.js";
import { createWriteTimer } from "../notes/after-write.js";
import { BLOCK_OPS, applyBlockOps, type BlockOp } from "../../lib/note-edit.js";
import { applyDocumentEdge, extractSection } from "../../lib/note-section.js";
import { filterTodos, normalizeTodoFilter, parseTodos, toggleTodoInContent } from "../../lib/note-todos.js";
import { resolveCommentParent, withReplyMention } from "../notes/comment-thread.js";
import { ackAgentInbox, readAgentInbox } from "./inbox.js";
import { outlineHeadings, resolveMemoId } from "./notes.js";
import { executeNoteQuery } from "./query.js";
import { readWorkspaceSummary } from "./summary.js";
import { formatSyncCursor } from "./sync.js";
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
    name: "get_inbox",
    description: "What is waiting for me: unread @mentions and comments on notes I last edited (optional limit 1..50)",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 50 } } },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "ack_inbox",
    description: "Mark my mentions read ({ mention_ids: [...] } or { memo_id })",
    inputSchema: {
      type: "object",
      properties: {
        mention_ids: { type: "array", items: { type: "string" } },
        memo_id: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "query_notes",
    description:
      "Search/list notes exactly like REST GET /api/v1/query (FTS5 ranking, semantic fallback, cursor paging, limit_clamped) with L0 summaries.{q} is required; optional limit, offset, cursor, status, folder, actor, tag, pinned, sort_by, order, fields, max_tokens, format=json|toon",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        offset: { type: "integer", minimum: 0 },
        cursor: { type: "string", description: "next_cursor from the previous page (off|<n> or keyset)" },
        status: { type: "string", enum: ["normal", "archived", "all"] },
        folder: { type: "string" },
        actor: { type: "string" },
        tag: { type: "string" },
        pinned: { type: "boolean" },
        sort_by: { type: "string", enum: ["updated_at", "created_at", "title"] },
        order: { type: "string", enum: ["asc", "desc"] },
        fields: { type: "string", description: "comma-separated item fields, e.g. id,title" },
        max_tokens: { type: "integer", minimum: 1, maximum: 200000 },
        format: { type: "string", enum: ["json", "toon"] },
        snippet: { type: "boolean", description: "add snippet, matched_block_id and match_count to each hit" },
        work: { type: "string", enum: ["doing", "done", "any"], description: "filter by the per-note agent work marker (doing excludes expired claims)" },
      },
      required: ["q"],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "read_note",
    description:
      "Read a note by id (a full UUID or a unique 4-36 character prefix). view=summary|outline|full; since_version returns only changed blocks; section=<heading text> returns only that heading's subtree (h1–h6, optional depth 1..6, occurrence for duplicate headings); todos=open|done|all returns the checkbox list",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        view: { type: "string", enum: ["summary", "outline", "full"] },
        since_version: { type: "integer", minimum: 1 },
        section: { type: "string", description: "heading text (without '#') of the section to read" },
        depth: { type: "integer", minimum: 1, maximum: 6 },
        occurrence: { type: "integer", minimum: 1 },
        todos: { type: "string", enum: ["open", "done", "all"] },
      },
      required: ["id"],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_comments",
    description:
      "List the comments on a note (id accepts a short prefix). Start with view=summary&limit=10, then since=created_at|id. REST defaults to 500 full (50 × 4,000 B = 200,000 B). MCP defaults to limit=50. Lean by default: view=summary cuts each content to 200 chars; pass view=full for the whole text; optional limit 1..500 and since=<iso> or <created_at>|<id>; items carry parent_id (NULL = top-level, else the root comment id) and parent_author",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 500 },
        since: { type: "string", description: "ISO timestamp or created_at|<id> pair" },
        view: { type: "string", enum: ["summary", "lean", "full"] },
      },
      required: ["id"],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "ingest_note",
    description: "Create note (optional folder and tags; a scoped token is bound to its folders)",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string" },
        folder: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["content"],
    },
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
    description:
      "Comment on a note without editing it (the way a comment-only agent proposes a change). Optional parent_id makes it a one-level reply: it must be a comment on the same note, and a reply to a reply is flattened to its thread root (the targeted author is @mentioned in the text)",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, content: { type: "string" }, parent_id: { type: "string" } },
      required: ["id", "content"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "append_note",
    description:
      "Append Markdown to a note in one call (no full-body rewrite, no read first). Optional heading puts the text at the end of that section; position:'start' prepends instead. expected_version is required — a stale write answers -32009 with current_version",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        content: { type: "string" },
        expected_version: { type: "integer", minimum: 1 },
        heading: { type: "string" },
        position: { type: "string", enum: ["end", "start"] },
        occurrence: { type: "integer", minimum: 1 },
        create_if_missing: { type: "boolean" },
        edit_reason: { type: "string", maxLength: 160 },
      },
      required: ["id", "content", "expected_version"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "patch_note",
    description:
      "Edit a note's blocks in one call with expected_version — same engine as REST PATCH /pages/:id/blocks: replace|insert|delete (target bN), replace_text {find,replace,match:'unique'|'first'|'all'}, replace_list_item {target,item_index,text}, replace_table_cell {target,row,col,text}, toggle_todo {target,index}, or target_type:'heading' with append|prepend|replace. Optional folder, pinned, status, tags, edit_reason",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        expected_version: { type: "integer", minimum: 1 },
        ops: {
          type: "array",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["replace", "insert", "delete", "replace_text", "replace_list_item", "replace_table_cell", "toggle_todo", "append", "prepend"] },
              target: { type: "string" },
              target_type: { type: "string", enum: ["block", "heading"] },
              position: { type: "string", enum: ["before", "after"] },
              text: { type: "string" },
              find: { type: "string" },
              replace: { type: "string" },
              all: { type: "boolean" },
              match: { type: "string", enum: ["unique", "first", "all"] },
              occurrence: { type: "integer", minimum: 1 },
              create_if_missing: { type: "boolean" },
              item_index: { type: "integer", minimum: 0 },
              row: { type: "integer", minimum: 0 },
              col: { type: "integer", minimum: 0 },
              index: { type: "integer", minimum: 0 },
            },
            required: ["op"],
          },
        },
        folder: { type: "string" },
        pinned: { type: "boolean" },
        status: { type: "string", enum: ["normal", "archived"] },
        tags: { type: "array", items: { type: "string" } },
        edit_reason: { type: "string", maxLength: 160 },
      },
      required: ["id", "expected_version", "ops"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "organize_note",
    description: "Organise a note without touching its body: folder, pinned, status (normal|archived), tags, superseded_by. Optional expected_version guard; bumps version",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        folder: { type: "string" },
        pinned: { type: "boolean" },
        status: { type: "string", enum: ["normal", "archived"] },
        tags: { type: "array", items: { type: "string" } },
        superseded_by: { type: ["string", "null"] },
        expected_version: { type: "integer", minimum: 1 },
      },
      required: ["id"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "toggle_todo",
    description: "Flip one checkbox (- [ ] / - [x]) in a note: { id, block_id, index?, expected_version }. block_id and index come from read_note todos or GET /pages/:id?todos=open",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        block_id: { type: "string" },
        index: { type: "integer", minimum: 0 },
        expected_version: { type: "integer", minimum: 1 },
        edit_reason: { type: "string", maxLength: 160 },
      },
      required: ["id", "block_id", "expected_version"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "context_pack",
    description:
      "One-call memory restore: the latest decisions and open items of the pinned notes (or notes tagged `tags`, e.g. [\"anchor\"]) folded into one Markdown pack <= max_chars (default 1500). Deterministic, 0 LLM tokens; returns { pack, notes[], selection, chars, truncated }",
    inputSchema: {
      type: "object",
      properties: {
        tags: { type: "array", items: { type: "string" }, description: "select notes carrying any of these tags" },
        pinned: { type: "boolean", description: "include pinned notes (default true when no tag is given)" },
        max_chars: { type: "integer", minimum: 200, maximum: 8000 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "set_work_status",
    description:
      "Mark a note as being worked on (`doing`, optional until ISO + note) or finished (`done`), or clear it (`clear`). The marker carries your token-derived actor and never bumps the note version — claim before editing a shared note, mark done when finished so another agent does not start the same job",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        state: { type: "string", enum: ["doing", "done", "clear"] },
        until: { type: ["string", "null"], description: "ISO instant for a `doing` claim (default now + 2 h; null = no expiry)" },
        note: { type: "string", maxLength: 120 },
      },
      required: ["id", "state"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
] as const;

/** The MCP protocol revisions this stateless endpoint speaks (newest first). */
const MCP_PROTOCOL_VERSIONS = ["2026-07-28", "2025-03-26"] as const;
/** `tools/list` cache hint: the tool list is workspace-wide and changes only with a deploy. */
const MCP_TOOLS_TTL_MS = 3_600_000;
// The tools list is static for a deploy: serialise it once at module load so tools/list (and its
// ETag) does not re-stringify ~10 KB of schema on every call (T-08, 2026-12-29 token/speed audit).
const MCP_TOOLS_RESULT_JSON = JSON.stringify({ tools: MCP_TOOLS, ttlMs: MCP_TOOLS_TTL_MS, cacheScope: "workspace" });
const MCP_TOOLS_RESULT_ETAG = weakEtagOf(MCP_TOOLS_RESULT_JSON);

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
  const { deps, actorSet, lintNote, safeSyncWikilinkEdges, syncInboundWikilinks, authenticate, emitChange, writeBudget } = ctx;

    // 14. MCP JSON-RPC 2.0 — stateless (2026-07-28): a client may skip `initialize` and call
    // `tools/list` / `tools/call` directly. The optional `Mcp-Method` and `Mcp-Name` request
    // headers are recognised: they can supply the method and the tool name when the JSON body omits
    // them (or carries no method at all), and `initialize` keeps answering for older clients.
    app.post(`${prefix}/mcp`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      // The answer depends on the stateless routing headers, so any cache key must include them.
      c.header("Vary", "Mcp-Method, Mcp-Name");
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
              instructions: [
                "Start with GET /api/v1/agent/guide?view=quick. Braidlog MCP is stateless: call tools/list or tools/call directly, no initialize needed.",
                "Tools: get_inbox, ack_inbox, query_notes, read_note, list_comments, ingest_note, get_summary, update_note, add_comment, append_note, patch_note, organize_note, toggle_todo.",
                "Start each turn with get_inbox; ack what you handled with ack_inbox. read_note accepts view=summary|outline|full, since_version, section=<heading>, todos=open|done|all and a short id prefix.",
                "Prefer append_note / patch_note / toggle_todo over update_note: one call, no full-body rewrite. update_note requires expected_version; a stale write answers -32009 with current_version.",
                "Live events: GET /api/v1/events/stream (SSE, text/event-stream, `Last-Event-ID` replays).",
                "Cheap catch-up: GET /api/v1/sync?cursor=<cursor> (weak ETag, 304) or GET /api/v1/changes?since=<iso>&since_id=<id>.",
              ].join(" "),
            },
          });
        }
        if (method === "tools/list") {
          // Cache at the HTTP layer too: the result is workspace-wide and changes only with a
          // deploy, so the ETag is computed over the result (not the request id).
          const etag = MCP_TOOLS_RESULT_ETAG;
          const headers = { ETag: etag, "Cache-Control": "private, max-age=3600", Vary: "Mcp-Method, Mcp-Name" };
          if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304, headers);
          return c.body(`${'{"jsonrpc":"2.0","id":'}${JSON.stringify(rpcId)},"result":${MCP_TOOLS_RESULT_JSON}}`, 200, {
            ...headers,
            "Content-Type": "application/json; charset=utf-8",
          });
        }
        if (method === "tools/call") {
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
          if (name === "ack_inbox") {
            const auth = c.get("auth");
            if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
            if (auth.role === "read") return rpcError(-32003, "Read-only token cannot acknowledge mentions", "forbidden_read_only_token");
            if (args.mention_ids !== undefined && (!Array.isArray(args.mention_ids) || !args.mention_ids.every((id) => typeof id === "string"))) {
              return rpcError(-32602, "Invalid params: mention_ids must be an array of strings", "invalid_payload");
            }
            if (args.memo_id !== undefined && typeof args.memo_id !== "string") {
              return rpcError(-32602, "Invalid params: memo_id must be a string", "invalid_payload");
            }
            const ids = Array.isArray(args.mention_ids) ? (args.mention_ids as string[]).slice(0, 50) : [];
            const memoId = typeof args.memo_id === "string" ? args.memo_id : "";
            if (ids.length === 0 && !memoId) return rpcError(-32602, "Invalid params: mention_ids or memo_id is required", "invalid_payload");
            const result = await ackAgentInbox(deps.storage, auth.agentId, { mentionIds: ids, memoId });
            if (!result.ok) return rpcError(-32603, "Inbox is unavailable", "mentions_unavailable");
            return textResult({ ok: true, acked: result.acked, read_at: result.read_at });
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
            // R5: archived notes are readable over REST (`GET /pages/:id`), so MCP reads them too;
            // only trash stays out of reach.
            const row = await deps.storage.first<{
              id: string;
              title: string;
              content: string;
              summary_l0: string;
              headings_json: string;
              version: number;
              status: string;
            } & WorkColumns>(
              "SELECT id, title, content, summary_l0, headings_json, version, status, work_state, work_actor, work_until, work_at, work_note FROM memos WHERE id = ? AND status IN ('normal', 'archived')",
              [resolved.id],
            );
            if (!row) return rpcError(-32004, "Note not found");
            const rowWork = workFromRow(row);
            const view = typeof args.view === "string" ? args.view.trim().toLowerCase() : "full";
            if (view !== "summary" && view !== "outline" && view !== "full") {
              return rpcError(-32602, "Invalid params: view must be summary, outline or full", "invalid_view");
            }
            if (args.since_version !== undefined && (typeof args.since_version !== "number" || !Number.isInteger(args.since_version) || args.since_version < 1)) {
              return rpcError(-32602, "Invalid params: since_version must be a positive integer", "invalid_since_version");
            }
            if (args.todos !== undefined) {
              if (typeof args.todos !== "string" || !["open", "done", "all"].includes(args.todos.trim().toLowerCase())) {
                return rpcError(-32602, "Invalid params: todos must be open, done or all", "invalid_todos");
              }
              const filter = normalizeTodoFilter(args.todos);
              const parsedTodos = parseTodos(row.content);
              const filteredTodos = filterTodos(parsedTodos.todos, filter);
              return textResult({
                ok: true,
                id: row.id,
                title: row.title,
                version: row.version,
                filter,
                total: filteredTodos.length,
                open: parsedTodos.open,
                done: parsedTodos.done,
                all: parsedTodos.total,
                todos: filteredTodos,
              });
            }
            if (args.section !== undefined) {
              if (typeof args.section !== "string" || !args.section.trim()) {
                return rpcError(-32602, "Invalid params: section must be a non-empty string", "invalid_section");
              }
              if (args.depth !== undefined && (typeof args.depth !== "number" || !Number.isInteger(args.depth) || args.depth < 1 || args.depth > 6)) {
                return rpcError(-32602, "Invalid params: depth must be an integer 1..6", "invalid_depth");
              }
              if (args.occurrence !== undefined && (typeof args.occurrence !== "number" || !Number.isInteger(args.occurrence) || args.occurrence < 1)) {
                return rpcError(-32602, "Invalid params: occurrence must be a positive integer", "invalid_occurrence");
              }
              const slice = extractSection(row.content, {
                heading: args.section,
                occurrence: args.occurrence as number | undefined,
                depth: (args.depth as number | undefined) ?? null,
              });
              if (!slice.found) {
                return rpcError(-32602, `Section not found. Available: ${slice.available.map((h) => h.text).join(" | ")}`, "section_not_found");
              }
              return textResult({
                ok: true,
                id: row.id,
                title: row.title,
                version: row.version,
                mode: "section",
                section: {
                  level: slice.level,
                  text: slice.text,
                  block_id: slice.block_id,
                  line_start: slice.line_start + 1,
                  line_end: slice.line_end,
                },
                content_md: slice.content_md,
                body_md: slice.body_md,
              });
            }
            if (view === "summary") {
              return textResult({ id: row.id, title: row.title, summary_l0: row.summary_l0, version: row.version, work: rowWork });
            }
            if (view === "outline") {
              return textResult({ id: row.id, title: row.title, headings: outlineHeadings(row), version: row.version, work: rowWork });
            }
            if (typeof args.since_version === "number") {
              const sinceVersion = args.since_version;
              if (sinceVersion >= row.version) {
                return textResult({
                  id: row.id,
                  version: row.version,
                  since_version: sinceVersion,
                  mode: "diff",
                  changed_blocks: [],
                  removed_block_ids: [],
                  unchanged_count: markdownToBlocks(row.content).length,
                });
              }
              const snapshot = await deps.storage.first<{ content: string }>(
                "SELECT content FROM memo_snapshots WHERE memo_id = ? AND version = ? ORDER BY created_at DESC LIMIT 1",
                [row.id, sinceVersion],
              );
              if (snapshot) {
                const diff = diffBlocks(snapshot.content, row.content);
                return textResult({
                  id: row.id,
                  version: row.version,
                  since_version: sinceVersion,
                  mode: "diff",
                  changed_blocks: publicBlocks(diff.changed_blocks),
                  removed_block_ids: diff.removed_block_ids,
                  unchanged_count: diff.unchanged_count,
                });
              }
              return textResult({
                id: row.id,
                title: row.title,
                content: row.content,
                version: row.version,
                status: row.status,
                diff_fallback: "snapshot_not_found",
              });
            }
            return textResult({ id: row.id, title: row.title, content: row.content, version: row.version, status: row.status, work: rowWork });
          }
          if (name === "ingest_note") {
            const auth = c.get("auth");
            if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
            if (auth.role === "read") return rpcError(-32003, "Read-only token cannot create notes", "forbidden_read_only_token");
            if (typeof args.content !== "string") {
              return rpcError(-32602, "Invalid params: content must be a string", "invalid_content");
            }
            // Optional folder and tags, validated exactly like REST ingest.
            let folder = "";
            if (args.folder !== undefined) {
              if (typeof args.folder !== "string") return rpcError(-32602, "Invalid params: folder must be a string", "invalid_folder");
              const normalized = normalizeFolder(args.folder);
              if (normalized === null) return rpcError(-32602, "Invalid params: invalid folder", "invalid_folder");
              folder = normalized;
            }
            let explicitTags: string[] = [];
            if (args.tags !== undefined) {
              if (!Array.isArray(args.tags) || !args.tags.every((tag) => typeof tag === "string")) {
                return rpcError(-32602, "Invalid params: tags must be an array of strings", "invalid_tags");
              }
              explicitTags = normalizeTags(args.tags);
            }
            // The same guard as REST ingest: a comment-only token creates nothing, and a scoped
            // token may only create inside its folders (the folder it asked for, or the root for
            // an unscoped token).
            const guard = checkTokenWrite(auth, { targetFolder: folder, bodyWrite: true });
            if (guard) return rpcError(-32003, guard.body, guard.body.replace(/^ERR\|/, ""));
            const content = stripFrontmatter(args.content);
            if (!content.trim()) return rpcError(-32602, "Empty content", "empty_content");
            const tags = [...new Set([...normalizeTags(explicitTags), ...extractTags(content)])];
            if (tags.some((tag) => tag.length > MAX_TAG_LEN)) return rpcError(-32602, "Tag is too long", "tag_too_long");
            if (tags.length > MAX_TAGS) return rpcError(-32602, "Too many tags", "too_many_tags");
            const hash = await sha256Hex(content);
            const existing = await deps.storage.first<{ id: string; version: number; status: string; folder: string | null; tags_json: string }>(
              "SELECT id, version, status, folder, tags_json FROM memos WHERE ingest_hash = ?",
              [hash],
            );
            if (existing) {
              const dedupGuard = checkTokenWrite(auth, { targetFolder: existing.folder ?? "", bodyWrite: false });
              if (dedupGuard) return rpcError(-32003, dedupGuard.body, dedupGuard.body.replace(/^ERR\|/, ""));
              // The same non-blocking warnings REST ingest gives (lint + unknown mentions), on a
              // dedup hit too: a repeated body with a typo'd @handle still deserves the warning.
              const dedupLint = await lintNote(content, extractTitle(content));
              const dedupWarnings = dedupLint.warnings.length ? { warnings: dedupLint.warnings } : {};
              const dedupActors = await knownMentionActors(deps, await actorSet());
              await syncMentions(deps, {
                memoId: existing.id,
                sourceType: "note",
                sourceId: existing.id,
                content,
                mentionedBy: auth.agentId,
                knownActors: dedupActors,
              });
              let tagsApplied = 0;
              if (explicitTags.length > 0) {
                let prevTags: string[] = [];
                try {
                  const parsed = JSON.parse(existing.tags_json || "[]") as unknown;
                  if (Array.isArray(parsed)) prevTags = parsed.filter((tag): tag is string => typeof tag === "string");
                } catch {
                  prevTags = [];
                }
                const merged = [...new Set([...prevTags, ...normalizeTags(explicitTags)])];
                if (merged.length > MAX_TAGS) return rpcError(-32602, "Too many tags", "too_many_tags");
                if (merged.length !== prevTags.length) {
                  await deps.storage.execute("UPDATE memos SET tags_json = ? WHERE id = ?", [JSON.stringify(merged), existing.id]);
                  tagsApplied = 1;
                }
              }
              const tagPatch = tagsApplied ? { tags_applied: 1 } : {};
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
                return textResult({ ok: true, id: existing.id, version: existing.version, dedup: 1, restored: 1, ...tagPatch, ...dedupWarnings });
              }
              await safeSyncWikilinkEdges(existing.id, content);
              return textResult({ ok: true, id: existing.id, version: existing.version, dedup: 1, ...tagPatch, ...dedupWarnings });
            }
            const id = crypto.randomUUID();
            const now = new Date().toISOString();
            const title = extractTitle(content);
            try {
              await deps.storage.execute(
                "INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, ingest_hash, created_at, updated_at, folder, pinned) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'normal', ?, ?, ?, ?, 0)",
                [id, content, title, extractSummaryL0(content), JSON.stringify(extractHeadingsL1(content)), JSON.stringify(tags), auth.agentId, hash, now, now, folder],
              );
            } catch {
              const race = await deps.storage.first<{ id: string; version: number }>("SELECT id, version FROM memos WHERE ingest_hash = ?", [hash]);
              if (race) {
                return textResult({ ok: true, id: race.id, version: race.version, dedup: 1 });
              }
              return rpcError(-32603, "Could not create the note", "ingest_failed");
            }
            // M2: a new MCP note gets the same vector + wikilink work as a REST ingest.
            if (deps.vector) {
              await deps.vector.upsert(id, `${title}\n${extractSummaryL0(content)}\n${content.slice(0, 2000)}`, { title }).catch(() => {});
            }
            await safeSyncWikilinkEdges(id, content);
            await syncInboundWikilinks(title, id).catch(() => 0);
            // M2: a new MCP note gets the same mention inbox + lint warnings as REST ingest.
            const newLint = await lintNote(content, title);
            const newActors = await knownMentionActors(deps, await actorSet());
            await syncMentions(deps, {
              memoId: id,
              sourceType: "note",
              sourceId: id,
              content,
              mentionedBy: auth.agentId,
              knownActors: newActors,
            });
            await emitChange(c, "note.created", { id, title, version: 1 }, auth.agentId, { via: "mcp", folder, tags });
            return textResult({
              ok: true,
              id,
              version: 1,
              dedup: 0,
              actor: auth.agentId,
              folder,
              tags,
              ...(newLint.warnings.length ? { warnings: newLint.warnings } : {}),
            });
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
          if (name === "append_note") {
            const auth = c.get("auth");
            if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
            if (auth.role === "read") return rpcError(-32003, "Read-only token cannot edit notes", "forbidden_read_only_token");
            if (typeof args.id !== "string" || !args.id.trim()) return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
            if (typeof args.content !== "string" || !args.content.trim()) return rpcError(-32602, "Invalid params: content must be a non-empty string", "empty_content");
            if (typeof args.expected_version !== "number" || !Number.isInteger(args.expected_version) || args.expected_version < 1) {
              return rpcError(-32602, "Invalid params: expected_version must be a positive integer", "invalid_expected_version");
            }
            if (args.heading !== undefined && typeof args.heading !== "string") return rpcError(-32602, "Invalid params: heading must be a string", "invalid_payload");
            if (args.position !== undefined && args.position !== "end" && args.position !== "start") {
              return rpcError(-32602, "Invalid params: position must be end or start", "invalid_payload");
            }
            if (args.occurrence !== undefined && (typeof args.occurrence !== "number" || !Number.isInteger(args.occurrence) || args.occurrence < 1)) {
              return rpcError(-32602, "Invalid params: occurrence must be a positive integer", "invalid_payload");
            }
            if (args.create_if_missing !== undefined && typeof args.create_if_missing !== "boolean") {
              return rpcError(-32602, "Invalid params: create_if_missing must be a boolean", "invalid_payload");
            }
            const reason = parseEditReason(args.edit_reason);
            if (!reason.ok) return rpcError(-32602, "Invalid params: edit_reason must be at most 160 characters", "invalid_edit_reason");
            const resolved = await resolveMemoId(deps.storage, args.id.trim());
            const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [resolved.id]);
            if (!row) return rpcError(-32004, "Note not found");
            const guard = checkNoteWrite(auth, row, { targetFolder: row.folder ?? null });
            if (guard) return rpcError(-32003, guard.body, guard.body.replace(/^ERR\|/, ""));
            if (args.expected_version !== row.version) {
              return rpcError(-32009, "Version conflict", `ERR|version_conflict current_version=${row.version}`);
            }
            const position = args.position === "start" ? "start" : "end";
            const composed = applyDocumentEdge(row.content, {
              contentMd: stripFrontmatter(args.content),
              position,
              heading: typeof args.heading === "string" && args.heading.trim() ? args.heading : undefined,
              occurrence: args.occurrence as number | undefined,
              createIfMissing: args.create_if_missing === true,
            });
            if (!composed.ok) {
              return rpcError(-32602, `Section not found: ${composed.available.map((h) => h.text).join(" | ")}`, "section_not_found");
            }
            const committed = await commitNoteContent({
              c,
              ctx,
              row,
              auth,
              nextContent: composed.content,
              expectedVersion: Number(args.expected_version),
              reason: position === "start" ? "prepend" : "append",
              route: "mcp.append_note",
              via: "mcp",
              editReason: reason.value,
              timer: createWriteTimer(),
              meta: {},
            });
            if (!committed.ok) {
              if (committed.code === "conflict") return rpcError(-32009, "Version conflict", "ERR|version_conflict");
              return rpcError(-32602, `Could not append: ${committed.code}`, committed.code);
            }
            return textResult({
              ok: true,
              id: committed.id,
              version: committed.version,
              title: committed.title,
              url: noteWebUrl(committed.id),
              added_blocks: publicBlocks(diffBlocks(row.content, composed.content).changed_blocks),
              ...(composed.section ? { section: composed.section } : {}),
            });
          }
          if (name === "patch_note") {
            const auth = c.get("auth");
            if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
            if (auth.role === "read") return rpcError(-32003, "Read-only token cannot edit notes", "forbidden_read_only_token");
            if (typeof args.id !== "string" || !args.id.trim()) return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
            if (typeof args.expected_version !== "number" || !Number.isInteger(args.expected_version) || args.expected_version < 1) {
              return rpcError(-32602, "Invalid params: expected_version must be a positive integer", "invalid_expected_version");
            }
            if (
              !Array.isArray(args.ops) ||
              args.ops.length === 0 ||
              !args.ops.every((op) => op && typeof op === "object" && typeof (op as { op?: unknown }).op === "string" && BLOCK_OPS.has((op as { op: string }).op))
            ) {
              return rpcError(-32602, "Invalid params: ops must be a non-empty array of known ops", "invalid_patch_payload");
            }
            const reason = parseEditReason(args.edit_reason);
            if (!reason.ok) return rpcError(-32602, "Invalid params: edit_reason must be at most 160 characters", "invalid_edit_reason");
            const meta = parseMemoMeta(args as { folder?: unknown; pinned?: unknown; status?: unknown });
            if (!meta.ok) return rpcError(-32602, `Invalid params: ${meta.code}`, meta.code);
            const explicitTags = parseExplicitTags(args.tags);
            if (!explicitTags.ok) return rpcError(-32602, `Invalid params: ${explicitTags.code}`, explicitTags.code);
            const resolved = await resolveMemoId(deps.storage, args.id.trim());
            const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [resolved.id]);
            if (!row) return rpcError(-32004, "Note not found");
            const guard = checkNoteWrite(auth, row, { targetFolder: meta.folder ?? null });
            if (guard) return rpcError(-32003, guard.body, guard.body.replace(/^ERR\|/, ""));
            if (args.expected_version !== row.version) {
              return rpcError(-32009, "Version conflict", `ERR|version_conflict current_version=${row.version}`);
            }
            const applied = applyBlockOps(row.content, args.ops as BlockOp[]);
            if (!applied.ok) {
              const detail = applied.extra ? JSON.stringify({ error: applied.code, ...applied.extra }) : applied.code;
              return rpcError(-32602, `Edit refused: ${detail}`, applied.code);
            }
            const committed = await commitNoteContent({
              c,
              ctx,
              row,
              auth,
              nextContent: applied.content,
              expectedVersion: Number(args.expected_version),
              reason: "patch",
              route: "mcp.patch_note",
              via: "mcp",
              editReason: reason.value,
              timer: createWriteTimer(),
              meta: { folder: meta.folder, pinned: meta.pinned, status: meta.status },
              explicitTags: explicitTags.tags,
            });
            if (!committed.ok) {
              if (committed.code === "conflict") return rpcError(-32009, "Version conflict", "ERR|version_conflict");
              return rpcError(-32602, `Edit refused: ${committed.code}`, committed.code);
            }
            return textResult({
              ok: true,
              id: committed.id,
              version: committed.version,
              title: committed.title,
              url: noteWebUrl(committed.id),
              replaced: applied.replaced,
              blocks: applied.blocks,
              ...(applied.toggled ? { toggled: applied.toggled } : {}),
              ...(applied.section ? { section: applied.section } : {}),
            });
          }
          if (name === "organize_note") {
            const auth = c.get("auth");
            if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
            if (auth.role === "read") return rpcError(-32003, "Read-only token cannot organise notes", "forbidden_read_only_token");
            if (typeof args.id !== "string" || !args.id.trim()) return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
            if (args.expected_version !== undefined && (typeof args.expected_version !== "number" || !Number.isInteger(args.expected_version) || args.expected_version < 1)) {
              return rpcError(-32602, "Invalid params: expected_version must be a positive integer", "invalid_expected_version");
            }
            const meta = parseMemoMeta(args as { folder?: unknown; pinned?: unknown; status?: unknown });
            if (!meta.ok) return rpcError(-32602, `Invalid params: ${meta.code}`, meta.code);
            const explicitTags = parseExplicitTags(args.tags);
            if (!explicitTags.ok) return rpcError(-32602, `Invalid params: ${explicitTags.code}`, explicitTags.code);
            if (meta.folder === undefined && meta.pinned === undefined && meta.status === undefined && explicitTags.tags === undefined && args.superseded_by === undefined) {
              return rpcError(-32602, "Invalid params: send at least one of folder, pinned, status, tags, superseded_by", "invalid_patch_payload");
            }
            const resolved = await resolveMemoId(deps.storage, args.id.trim());
            const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [resolved.id]);
            if (!row) return rpcError(-32004, "Note not found");
            let supersededBy: string | null | undefined = undefined;
            if (args.superseded_by !== undefined) {
              if (args.superseded_by === null || args.superseded_by === "") supersededBy = null;
              else if (typeof args.superseded_by === "string") {
                const target = await resolveMemoId(deps.storage, args.superseded_by);
                if (target.ambiguous || target.id === row.id) return rpcError(-32602, "Invalid params: superseded_by must name one other live note", "invalid_superseded_by");
                const live = await deps.storage.first<{ id: string }>("SELECT id FROM memos WHERE id = ? AND status != 'trashed'", [target.id]);
                if (!live) return rpcError(-32602, "Invalid params: superseded_by names no live note", "invalid_superseded_by");
                supersededBy = live.id;
              } else {
                return rpcError(-32602, "Invalid params: superseded_by must be a string or null", "invalid_superseded_by");
              }
            }
            const guard = checkNoteWrite(auth, row, { targetFolder: meta.folder ?? null });
            if (guard) return rpcError(-32003, guard.body, guard.body.replace(/^ERR\|/, ""));
            if (args.expected_version !== undefined && args.expected_version !== row.version) {
              return rpcError(-32009, "Version conflict", `ERR|version_conflict current_version=${row.version}`);
            }
            const folder = meta.folder ?? (row.folder ?? "");
            const pinned = meta.pinned === undefined ? Number(row.pinned ?? 0) : meta.pinned ? 1 : 0;
            const status = meta.status ?? (row.status === "archived" ? "archived" : "normal");
            let tags: string[] = [];
            try {
              const parsedTags = JSON.parse(row.tags_json || "[]") as unknown;
              if (Array.isArray(parsedTags)) tags = parsedTags.filter((t): t is string => typeof t === "string");
            } catch {
              tags = [];
            }
            if (explicitTags.tags !== undefined) {
              tags = mergeTags(explicitTags.tags, row.content);
              if (tags.length > MAX_TAGS) return rpcError(-32602, "Too many tags", "too_many_tags");
              if (tagsTooLong(tags)) return rpcError(-32602, "Tag is too long", "tag_too_long");
            }
            const nextVersion = row.version + 1;
            const now = new Date().toISOString();
            const nextSupersededBy = supersededBy === undefined ? (row.superseded_by ?? null) : supersededBy;
            const organizeRes = await deps.storage.batch([
              {
                sql: "UPDATE memos SET folder = ?, pinned = ?, status = ?, tags_json = ?, superseded_by = ?, last_actor = ?, updated_at = ?, version = ? WHERE id = ? AND version = ? AND status != 'trashed'",
                params: [folder, pinned, status, JSON.stringify(tags), nextSupersededBy, auth.agentId, now, nextVersion, row.id, row.version],
              },
              ...(status === "archived" ? await blogTransition(deps.storage, row.id, "archived", nextVersion) : []),
              {
                sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at)
                      SELECT ?, ?, ?, ?, 'organize', ?, ?
                      WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND status != 'trashed')
                        AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
                params: [crypto.randomUUID(), row.id, row.version, row.content, auth.agentId, now, row.id, nextVersion, row.content, row.id, row.version],
              },
            ]);
            if (batchChanges(organizeRes[0]) !== 1) {
              const after = await deps.storage.first<{ version: number; folder: string; pinned: number; status: string }>(
                "SELECT version, folder, pinned, status FROM memos WHERE id = ?",
                [row.id],
              );
              if (!after || Number(after.version) !== nextVersion || (after.folder ?? "") !== folder || Number(after.pinned) !== pinned || after.status !== status) {
                return rpcError(-32009, "Version conflict", "ERR|version_conflict");
              }
            }
            await emitChange(c, "note.organized", { id: row.id, title: row.title, version: nextVersion }, auth.agentId, {
              via: "mcp",
              folder,
              pinned: Boolean(pinned),
              status,
            });
            return textResult({
              ok: true,
              id: row.id,
              version: nextVersion,
              folder,
              pinned: Boolean(pinned),
              status,
              tags,
              superseded_by: nextSupersededBy,
              updated_at: now,
              url: noteWebUrl(row.id),
            });
          }
          if (name === "toggle_todo") {
            const auth = c.get("auth");
            if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
            if (auth.role === "read") return rpcError(-32003, "Read-only token cannot edit notes", "forbidden_read_only_token");
            if (typeof args.id !== "string" || !args.id.trim()) return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
            if (typeof args.block_id !== "string" || !args.block_id.trim()) return rpcError(-32602, "Invalid params: block_id must be a non-empty string", "invalid_target");
            if (typeof args.expected_version !== "number" || !Number.isInteger(args.expected_version) || args.expected_version < 1) {
              return rpcError(-32602, "Invalid params: expected_version must be a positive integer", "invalid_expected_version");
            }
            if (args.index !== undefined && (typeof args.index !== "number" || !Number.isInteger(args.index) || args.index < 0)) {
              return rpcError(-32602, "Invalid params: index must be a non-negative integer", "invalid_payload");
            }
            const reason = parseEditReason(args.edit_reason);
            if (!reason.ok) return rpcError(-32602, "Invalid params: edit_reason must be at most 160 characters", "invalid_edit_reason");
            const resolved = await resolveMemoId(deps.storage, args.id.trim());
            const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [resolved.id]);
            if (!row) return rpcError(-32004, "Note not found");
            const guard = checkNoteWrite(auth, row, { targetFolder: row.folder ?? null });
            if (guard) return rpcError(-32003, guard.body, guard.body.replace(/^ERR\|/, ""));
            if (args.expected_version !== row.version) {
              return rpcError(-32009, "Version conflict", `ERR|version_conflict current_version=${row.version}`);
            }
            const toggled = toggleTodoInContent(row.content, {
              block_id: args.block_id.trim(),
              index: args.index === undefined ? undefined : Number(args.index),
            });
            if (!toggled.ok) {
              return rpcError(
                -32602,
                toggled.code === "todo_not_found"
                  ? `No checkbox at index ${String(args.index ?? 0)} in block ${args.block_id} (found ${toggled.block_checkboxes ?? 0}); read the note with todos:"all" first`
                  : `Block not found: ${args.block_id}`,
                toggled.code,
              );
            }
            const committed = await commitNoteContent({
              c,
              ctx,
              row,
              auth,
              nextContent: toggled.content,
              expectedVersion: Number(args.expected_version),
              reason: "patch",
              route: "mcp.toggle_todo",
              via: "mcp",
              editReason: reason.value,
              timer: createWriteTimer(),
              meta: {},
            });
            if (!committed.ok) {
              if (committed.code === "conflict") return rpcError(-32009, "Version conflict", "ERR|version_conflict");
              return rpcError(-32602, `Could not toggle: ${committed.code}`, committed.code);
            }
            return textResult({
              ok: true,
              id: committed.id,
              version: committed.version,
              title: committed.title,
              url: noteWebUrl(committed.id),
              block_id: toggled.todo.block_id,
              index: toggled.todo.index,
              done: toggled.todo.done,
              previous_done: toggled.previous_done,
              todo: toggled.todo,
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
          if (name === "set_work_status") {
            const auth = c.get("auth");
            if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
            if (auth.role === "read") return rpcError(-32003, "Read-only token cannot set work status", "forbidden_read_only_token");
            if (auth.commentOnly) return rpcError(-32003, "Comment-only token cannot set work status", "comment_only_token");
            if (typeof args.id !== "string" || !args.id.trim()) return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
            if (typeof args.state !== "string") return rpcError(-32602, "Invalid params: state must be doing, done or clear", "invalid_work_state");
            const parsed = parseWorkInput({ state: args.state, until: args.until, note: args.note }, Date.now());
            if (!parsed.ok) return rpcError(-32602, `Invalid params: ${parsed.hint}`, parsed.error);
            const resolved = await resolveMemoId(deps.storage, args.id.trim());
            const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [resolved.id]);
            if (!row) return rpcError(-32004, "Note not found");
            const scopeGuard = checkNoteScope(auth, row.folder ?? "");
            if (scopeGuard) return rpcError(-32003, "Folder scope denied", "folder_scope_denied");
            if (parsed.state === null) {
              await deps.storage.execute(
                "UPDATE memos SET work_state = NULL, work_actor = NULL, work_until = NULL, work_at = NULL, work_note = NULL WHERE id = ?",
                [row.id],
              );
              return textResult({ ok: true, id: row.id, work: null, cleared: true, url: noteWebUrl(row.id) });
            }
            const now = new Date().toISOString();
            await deps.storage.execute(
              "UPDATE memos SET work_state = ?, work_actor = ?, work_until = ?, work_at = ?, work_note = ? WHERE id = ?",
              [parsed.state, auth.agentId, parsed.until, now, parsed.note, row.id],
            );
            const work = workFromRow({ work_state: parsed.state, work_actor: auth.agentId, work_until: parsed.until, work_at: now, work_note: parsed.note });
            return textResult({ ok: true, id: row.id, work, url: noteWebUrl(row.id), caller: auth.agentId });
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
            if (carriesScope(auth)) {
              const row = await deps.storage.first<{ folder: string | null }>("SELECT folder FROM memos WHERE id = ?", [id]);
              const folder = String(row?.folder ?? "");
              const allowed = (auth.allowedFolders ?? []).map((entry) => entry.replace(/^\/+|\/+$/g, ""));
              const within = allowed.some((entry) => folder === entry || folder.startsWith(`${entry}/`));
              if (!within) return rpcError(-32003, "Folder scope denied", "folder_scope_denied");
            }
            // Optional one-level reply (same rules as REST POST /pages/:id/comments).
            const parent = await resolveCommentParent(deps.storage, id, args.parent_id);
            if (!parent.ok) return rpcError(-32602, "Invalid params: parent_id must name a comment on this note", "invalid_parent");
            const commentText = parent.normalized ? withReplyMention(text, parent.targetAuthor) : text;
            if (new TextEncoder().encode(commentText).byteLength > MAX_COMMENT_BYTES) {
              return rpcError(-32602, "Comment is too long", "comment_too_long");
            }
            const commentId = crypto.randomUUID();
            const now = new Date().toISOString();
            const parentAuthor = parent.parentId
              ? ((await deps.storage.first<{ author: string }>("SELECT author FROM comments WHERE id = ?", [parent.parentId]))?.author ?? null)
              : null;
            await deps.storage.execute(
              "INSERT INTO comments (id, memo_id, content, author, created_at, updated_at, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
              [commentId, id, commentText, auth.agentId, now, now, parent.parentId],
            );
            // Same mention sync and warnings as REST POST /pages/:id/comments: an MCP comment that
            // @mentions an actor must reach that actor's inbox, and an unknown handle rides back
            // as an `unknown_mention` warning instead of disappearing.
            const commentHumans = await actorSet();
            const commentActors = await knownMentionActors(deps, commentHumans);
            await syncMentions(deps, {
              memoId: id,
              sourceType: "comment",
              sourceId: commentId,
              content: commentText,
              mentionedBy: auth.agentId,
              knownActors: commentActors,
            });
            const mentionWarnings = unknownMentionWarnings(commentText, commentActors);
            await emitChange(c, "comment.created", { id, version: null }, auth.agentId, { comment_id: commentId, via: "mcp" });
            return textResult({
              ok: true,
              id,
              comment_id: commentId,
              author: auth.agentId,
              created_at: now,
              parent_id: parent.parentId,
              parent_author: parentAuthor,
              ...(mentionWarnings.length ? { warnings: mentionWarnings } : {}),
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
