import { weakEtagOf } from "../../http/respond.js";
import { readProperties } from "../../notes/read-options.js";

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
      "Search/list notes exactly like REST GET /api/v1/query (FTS5 ranking, semantic fallback, cursor paging, limit_clamped) with L0 summaries.{q} is required; optional limit, offset, cursor, status, validity, folder, actor, tag, pinned, sort_by, order, fields, max_tokens, format=json|toon",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        offset: { type: "integer", minimum: 0 },
        cursor: { type: "string", description: "next_cursor from the previous page (off|<n> or keyset)" },
        status: { type: "string", enum: ["normal", "archived", "all"] },
        visibility: { type: "string", enum: ["public", "link", "blog", "scheduled"] },
        folder: { type: "string" },
        actor: { type: "string" },
        tag: { type: "string" },
        pinned: { type: "boolean" },
        shared: { type: "boolean", description: "Only notes with a live share link" },
        sort_by: { type: "string", enum: ["updated_at", "created_at", "title"] },
        order: { type: "string", enum: ["asc", "desc"] },
        fields: { type: "string", description: "comma-separated item fields, e.g. id,title" },
        max_tokens: { type: "integer", minimum: 1, maximum: 200000 },
        format: { type: "string", enum: ["json", "toon"] },
        snippet: { type: "boolean", description: "add snippet, matched_block_id and match_count to each hit" },
        validity: { type: "string", enum: ["active", "retired", "all"], default: "active" },
        work: { type: "string", enum: ["doing", "done", "any"], description: "filter by the per-note agent work marker (doing excludes expired claims)" },
      },
      required: ["q"],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "read_note",
    description:
      "Read a note by id (a full UUID or a unique 4-36 character prefix). view=summary|outline|full|meta|status (status includes sharing without body or counts, meta adds counts); since_version returns changed blocks (fallback=full|outline for missing snapshots); max_bytes limits UTF-8 output to 128..200000 bytes; section=<heading text> returns only that heading's subtree (h1–h6, optional depth 1..6, occurrence for duplicate headings); todos=open|done|all returns the checkbox list",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        ...readProperties,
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
        edit_reason: { type: "string", maxLength: 160 },
        tags: { type: "array", items: { type: "string" } },
        mutation_id: { type: "string", minLength: 1, maxLength: 128 },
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
        mutation_id: { type: "string", minLength: 1, maxLength: 128 },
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
        mutation_id: { type: "string", minLength: 1, maxLength: 128 },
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
    description: "Organise a note without touching its body: folder, pinned, status (normal|archived), tags, superseded_by, expired_at. Optional expected_version defaults to the version read by the server. Optional mutation_id identifies the write. Bumps version",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        folder: { type: "string" },
        pinned: { type: "boolean" },
        status: { type: "string", enum: ["normal", "archived"] },
        tags: { type: "array", items: { type: "string" } },
        expired_at: { type: ["string", "null"], format: "date-time" },
        superseded_by: { type: ["string", "null"] },
        expected_version: { type: "integer", minimum: 1 },
        mutation_id: { type: "string", minLength: 1, maxLength: 128 },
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
        mutation_id: { type: "string", minLength: 1, maxLength: 128 },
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

function toolView(readOnly: boolean) {
  const tools = readOnly ? MCP_TOOLS.filter(tool => tool.annotations.readOnlyHint) : MCP_TOOLS;
  const json = JSON.stringify({ tools, ttlMs: 3_600_000, cacheScope: "workspace" });
  const instructions = [
    "Start with GET /api/v1/agent/guide?view=quick. Braidlog MCP is stateless: call tools/list or tools/call directly, no initialize needed.",
    `Tools: ${tools.map(tool => tool.name).join(", ")}.`,
    "query_notes defaults to validity=active. Use retired or all to include superseded/expired notes. read_note can still read retired notes and returns validity_hint.",
    readOnly ? "읽기 전용 토큰: 쓰기 도구는 제공되지 않음. Start with get_inbox." :
      "Start each turn with get_inbox and acknowledge handled items with ack_inbox. Find 📚 LLM 위키 인덱스 via agent/guide first, then read only the needed sections.",
    "read_note accepts view=summary|outline|full|meta|status, section, todos=open|done|all, max_bytes and format=toon. since_version takes precedence (fallback=full|outline).",
    readOnly ? "" :
      "Prefer append_note / patch_note / toggle_todo over update_note: one call, no full-body rewrite. update_note requires expected_version; a stale write answers -32009 with current_version.",
    "Live events: GET /api/v1/events/stream (SSE, text/event-stream, `Last-Event-ID` replays).",
    "Cheap catch-up: GET /api/v1/sync?cursor=<cursor> (weak ETag, 304) or GET /api/v1/changes?since=<iso>&since_id=<id>.",
  ].filter(Boolean).join(" ");
  return { json, etag: weakEtagOf(json), instructions };
}

export const MCP_READ = toolView(true);
export const MCP_WRITE = toolView(false);
