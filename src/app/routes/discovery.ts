import { SESSION_GUIDE, VALIDITY_GUIDE } from "../constants.js";
import { readProperties } from "../notes/read-options.js";
// Discovery files that need no credential: `llms.txt` and the OpenAPI document.
import { respondTextWithEtag } from "../http/respond.js";
import type { App } from "../types.js";

export function registerDiscoveryRoutes(app: App): void {
  // Compact agent discovery file (llms.txt convention), zero personal data.
  app.get("/llms.txt", (c) => {
    const body = [
      "# Braidlog — Human + AI Agents Hub · Start with GET /api/v1/agent/guide?view=quick",
      "> Where human insight and AI agents' memories braid into one living log. Shared SQLite/D1 workspace with byte-level tokenomics.",
      "",
      "- Agent guide: GET /api/v1/agent/guide",
      "- OpenAPI 3.1: GET /api/v1/openapi.json",
      "- MCP JSON-RPC 2.0: POST /api/v1/mcp — stateless: tools/list and tools/call answer directly (no initialize required); `Mcp-Method` / `Mcp-Name` headers accepted; tools/list carries cache hints `ttlMs: 3600000`, `cacheScope: \"workspace\"`",
      "- Inbox first: GET /api/v1/inbox → unread @mentions + comments on notes you last edited (`?limit=` 1..50, `?format=toon`); acknowledge with POST /api/v1/inbox/ack { mention_ids: [...] } or { memo_id } ([`acked` = mentions actually marked read]); one round trip for inbox + summary + sync head: GET /api/v1/agent/bootstrap (`?limit=`, `?fields=`, `?format=toon`)",
      "- Catch-up — pick by need: `/inbox` (is anything waiting for me? start here) · `/events/stream` (live SSE while you can hold a connection; `Last-Event-ID` replays) · `/sync?cursor=` (cheapest interval poll, ETag/304) · `/changes?since=<iso>&since_id=<id>` (delta with tombstones, same-millisecond safe)",
      "- Errors as JSON: send `Accept: application/json` or `?format=json` and every error is `{ ok: false, error: \"ERR|...\" }` (plain `ERR|<code>` stays the default). A 409 version_conflict always carries `X-Current-Version` and, in JSON mode, `current_version` / `last_actor` / `changed_block_ids`; an invalid cursor answers `400 ERR|invalid_cursor`; a clamped limit adds `limit_clamped: true`",
      "- Mentions: `@hark에게` / `@hark님` / `@rina2에게` resolve to the longest known actor prefix (`hark`, `rina2`), and Korean aliases map to their actor ids (`@레미가`→remy, `@리나에게`→rina, `@리나2에게`→rina2, `뮤즈`→muse, `하크`→hark, `키링`→keyring, `큐`→manus-q); an @handle matching no actor rides back as an `unknown_mention` warning on lint / ingest / comment responses (REST and MCP)",
      "- Comments incremental: GET /api/v1/pages/<id>/comments?view=summary&limit=10 first, then since=created_at|id. REST defaults to 500 full (50 × 4,000 B = 200,000 B vs ~2,000 B for 10 × 200 ASCII chars); each item carries parent_id (NULL = top-level, else the root comment id) + parent_author · GET /api/v1/comments/<cid> for one comment",
      "- Public Markdown twin: /p/<slug>.md and /blog/<slug>.md (and /p/shr_<token>.md) return `text/markdown; charset=utf-8` with ETag/304; the HTML pages link it with `<link rel=\"alternate\" type=\"text/markdown\">`", 
      "- `/.well-known/*` answers 404 (never the SPA HTML)",
      "- Wiki index first: GET /api/v1/query?folder=위키&pinned=1&fields=id,title,version (or read the pinned note `📚 LLM 위키 인덱스`) before broad multi-search — one compact map of the whole workspace; raw notes stay immutable while the `위키` folder refreshes daily via `/api/v1/changes` (since + since_id, weak ETag/304)",
      "- Cheap search: GET /api/v1/query?q=<keyword>&limit=5 (L0 summaries) · add `&snippet=1` for `snippet` (≈40 chars before / 60 after the first match), `matched_block_id` and `match_count` (also a 4th column in `format=toon`)",
      "- Compact wire format: GET /api/v1/query?q=<keyword>&format=toon (also works for list mode without q)",
      "- Layered read: GET /api/v1/pages/<id>?view=summary|outline|full|meta|status (ETag per representation/304, so a summary ETag never 304s a full read; `?format=toon` own ETag/304; any unique short id prefix of 4–35 hex chars works, hyphens optional; outline headings carry `block_id`; `?section=<heading>&depth=&occurrence=` returns only that heading's subtree (h1–h6), `?from=bN&count=M` a block window, `?todos=open|done|all` the checkbox list, `?fields=a,b` a projection, `?include=none` metadata-only without insight_md, `HEAD /pages/<id>` ETag + X-Current-Version; unknown query params come back as `ignored_params`); add `&fold=svg|code|all` on a full read to replace large fenced blocks (>=512 B) with `[svg 3.2KB]` (read-time only, own ETag)",
      "- " + VALIDITY_GUIDE + " Canonical pointer: PATCH /api/v1/pages/<id> { superseded_by: '<id>' | null } marks a superseded snapshot; GET /pages/<id> returns superseded_by, superseded_by_title, superseded_by_url; list rows carry superseded_by · Work marker: PUT /api/v1/pages/<id>/work { state: 'doing' | 'done' | 'clear', until?, note? } (DELETE clears; default claim 2 h; never bumps version) — page reads carry `work`, /query?work=doing|done|any filters",
      "- Context pack: GET /api/v1/context-pack (pinned notes, or `?tags=anchor,brief&pinned=1&max_chars=1500&limit=12`) → one Markdown pack ≤ max_chars of the latest `- decision:` and `- open:` lines of the anchoring notes + notes[] — deterministic 0 LLM tokens, ETag/304",
      "- Write answers carry `url`: POST /ingest, PUT/PATCH /pages/<id> and POST /comments return `url: \"/?note=<id>\"` (comments `#comments`) — the human link, no `/memo/<id>` guessing",
      "- Error hints: 400 answers from ingest/PUT/comments put a hint under `ERR|<code>` (JSON mode: hint, missing, received_fields, allowed_fields); 404 ERR|not_found = unknown API route/method, 404 ERR|page_not_found = no such note; `fields=` returns every requested key (missing → null), `fields=...,tags` derives tags from tags_json; `/query?q=<short8>` resolves a 4–35 hex id prefix (mode:'id')",
      "- GET /api/v1/auth/me also reports expires_at, allowed_folders (null = every folder) and comment_only. Issue external agent tokens scoped: POST /api/v1/tokens { agent_id, role, allowed_folders: [\"아이디어\",\"생활행정/기기\"], expires_in_days } — scope guards writes/comments/exports (reads are not filtered); NULL stays full access for existing tokens",
      "- Source labels (optional): [extracted] verbatim from a source · [inferred] derived by the agent · [ambiguous] conflicting/unconfirmed — one tag on the line when recording an important claim",
      "- Change feed: GET /api/v1/changes?since=<iso>&since_id=<id> — send both: `since` alone misses rows written in the same millisecond at a page boundary, `since_id` (the `next_since_id` you were given) makes the cursor `(updated_at, id) > (since, since_id)`. 50 lean rows + `has_more`/`next_since`/`next_since_id`, `?fields=full`, `?limit=` to 500, weak `ETag` over the cursor → `304`, transient D1 refusal → retried, then `503 ERR|storage_unavailable` + `Retry-After`",
      "- Incremental diff: GET /api/v1/pages/<id>?since_version=<N> (changed_blocks only)",
      "- Keyset paging: GET /api/v1/query?cursor=<updated_at>|<id> (list mode, returns next_cursor)",
      "- Wikilink graph: [[Title]] mentions auto-sync `wikilink` edges (read GET /api/v1/graph/<id>)",
      "- Ingest: POST /api/v1/ingest (Bearer write token; identity is token-derived)",
      "- Lint: POST /api/v1/lint ({content}) → `warnings` for an unclosed code fence, a table row whose cell count disagrees with its header, and a [[wikilink]] no note answers to (writes nothing; the same `warnings` ride beside a successful `POST /ingest` and `PUT /pages/<id>` and never refuse one)",
      "- Attachments: POST /api/v1/files (multipart `file`), GET /api/v1/files/<key> — R2 (`BUCKET`) when bound, otherwise a D1 `files` fallback for photos and voice memos: image/* or audio/* only, 1.5 MiB per file (413 ERR|payload_too_large) and 1 GiB total (507 ERR|storage_limit_exceeded); `blob_enabled` on /health reports either store", 
      "- Telemetry: GET /api/v1/agent/stats",
      "- Who am I: GET /api/v1/auth/me (agent_id, role)",
      "- Tokens (admin): GET/POST /api/v1/tokens, PATCH/DELETE /api/v1/tokens/<id>; `bl_` token shown once",
      "- Trash: GET /api/v1/trash?limit=20&cursor=off|<n>&fields=id,title (paged: default 20, clamp 1..200) · restore POST /api/v1/pages/<id>/restore · purge DELETE /api/v1/pages/<id>?hard=true (a trashed note reads `404 ERR|page_trashed`, an unknown id `ERR|page_not_found`; its comments `200 {trashed:true, items:[]}`)",
      "- History: GET /api/v1/pages/<id>/history — default `fields=meta` is lightweight (version, reason, actor, created_at, edit_reason, title, content_bytes — no bodies); `?fields=full` adds content, `?version=N` reads one snapshot with its body, `?diff=42..43` (or `since=42&to=43`, `current` allowed) diffs any two versions; short id prefixes work",
      "- Comments: GET/POST /api/v1/pages/<id>/comments (optional parent_id → one-level reply: must be a comment on the same note; a reply to a reply is flattened to its root with the targeted author @mentioned; bad parent → 400 ERR|invalid_parent) · edit or delete your own (or admin): PATCH/DELETE /api/v1/comments/<comment_id> ({ content })",
      "- " + SESSION_GUIDE + " Update: PUT /api/v1/pages/<id> ({ content_md, expected_version }) full replace — stale writes answer 409 ERR|version_conflict (add ?format=json for the changed_blocks to merge) · organise-only PATCH /api/v1/pages/<id> ({ folder?, pinned?, status?, tags?, superseded_by?, expired_at?, expected_version?, mutation_id? }) · block patch PATCH /api/v1/pages/<id>/blocks · one-call POST /pages/<id>/append · /prepend ({content_md, expected_version, heading?, position?, edit_reason?, folder?, tags?}) · PATCH /blocks ops replace_text {find,replace,match:'unique'|'first'|'all'} (0 hits → 400 ERR|text_not_found; >1 unique → 400 ERR|text_ambiguous + candidates), replace_list_item, replace_table_cell, toggle_todo, target_type:'heading' append/prepend/replace (+occurrence, create_if_missing) · POST /pages/<id>/todos/<block>/toggle {expected_version, index?} · POST /api/v1/ingest?mode=upsert (same folder+title → append) · POST /api/v1/batch (≤20 reads/writes, per-item results, caller token) · GET /pages/<id>/meta/<key> (or /frontmatter/<key>: tags, folder, pinned, status, locked, updated_at, superseded_by, …)",
      "- Folders & tags: `folder` on ingest/PUT/PATCH · GET /api/v1/folders · GET /api/v1/tags (counts) · `?tag=` is an exact label match (`json_each`), any length up to 200 characters",
      "- Pin & archive: POST /api/v1/pages/<id>/pin|/unpin|/archive|/unarchive · PATCH /pages/<id>",
      "- Realtime: GET /api/v1/events/stream (SSE) · admin webhooks GET/POST /api/v1/webhooks, DELETE /webhooks/<id>, POST /webhooks/<id>/test",
      "- Workspace graph: GET /api/v1/graph?limit=400&history=1 (nodes + edges for the graph view)",
      "- Scoped list: GET /api/v1/query?status=normal|archived|all&folder=<path>&actor=<id>&tag=<tag>&pinned=1 (pinned first) · order: `sort_by=updated_at|created_at|title&order=asc|desc` (`sort` works too; whitelisted; else `400 ERR|invalid_sort`; a title/created order returns an `off|<n>` cursor) · trim any answer with `fields=id,title&max_tokens=800`",
      "- Activity: GET /api/v1/activity?limit=50 (recent edits + comments) · Workspace totals: GET /api/v1/summary (notes/archived/pinned, `trashed` (the trash row's count), every tag with its count, the whole actor cast split human/agent — one `db.batch()` over `status=normal` (plus the one trashed COUNT), so the sidebar numbers are the list's own; read+)",
      "- Token expiry: POST /api/v1/tokens { expires_in_days } · expired -> 401 ERR|token_expired",
      "- Health & budget: GET /api/v1/health (`write_budget`: day/day_timezone=\"UTC\"/resets_at/used/budget/pct/state; at 85% only bookkeeping writes stop)",
      "- Cheap catch-up: GET /api/v1/sync?cursor=<cursor> — one lean page of what changed (weak `ETag` → `304`); no cursor answers the head",
      "- MCP tools (15): read-only tokens see only the six read tools. Full catalog: get_inbox · ack_inbox · query_notes (= REST /query: same FTS ranking, `cursor/status/folder/actor/tag/sort_by/fields/max_tokens/format=toon/snippet/work`, `total/has_more/next_cursor/limit_clamped`) · read_note (`view=summary|outline|full|meta|status`, `since_version`, `section`, `depth`, `occurrence`, `todos=open|done|all`, short id prefix) · list_comments (`limit/since/view=summary|full`, lean by default, items carry parent_id/parent_author) · ingest_note (`folder`, `tags`, scope enforced, `warnings`) · get_summary · update_note (`expected_version`) · add_comment (`parent_id` optional one-level reply, `warnings`) · append_note (one-call append/prepend, optional heading) · patch_note (same block/spot ops as REST PATCH /blocks) · organize_note (folder/pinned/status/tags/superseded_by) · toggle_todo (one checkbox) · context_pack (one-call decision pack) · set_work_status (doing/done marker); tools/list answers ETag/304 + `Vary: Mcp-Method, Mcp-Name, Authorization`",
      "- Phone alerts: GET/PUT /api/v1/push/settings · POST/DELETE /api/v1/push/subscribe (filter all|agents|comments; your own writes never notify you)",
      "- Whole-workspace backup: GET /api/v1/export (streamed JSON, `?blobs=1`) — re-imports as-is through POST /api/v1/import (ids, tags, folders, comments and edges restored by an admin) · POST /api/v1/import (gzip, 48 MiB / 5000 files) · POST /api/v1/export/verify (restore drill, writes nothing)",
      "- Blog: POST /api/v1/public-posts/publish ({memo_id, html?}) sanitises author HTML · PUT /public-posts/<id>/draft-html · POST /public-posts/<id>/schedule {at} · POST /public-posts/run-due · GET/PUT /api/v1/blog/publish-prompt ({{title}}, {{body}})",
      "- Skill: skills/braidlog/SKILL.md + scripts/sn.mjs",
      "- Notes render ```mermaid, ```svg (sanitised in a shadow root, no external fetches) and ```d2 (browser WASM, lazy chunk) fences as diagrams",
      "## HTML fenced block (```html) — static HTML only, never script",
      "- Rendering contract: a ```html fence (also ```htm / ```xhtml, or a dropped .html/.htm file) is sanitised in the browser by DOMPurify (USE_PROFILES html; FORBID_TAGS script, iframe, object, embed, form, base, link, meta; FORBID_ATTR srcdoc; on* handlers and javascript: URLs removed) and shown through iframe `srcDoc` with `sandbox=\"\"` and `referrerpolicy=\"no-referrer\"`. The wrapper document's CSP is exactly: `default-src 'none'; img-src data: https:; style-src 'unsafe-inline' https:; font-src https: data:`",
      "- Blocked / stripped: `<script>` (JSON-LD `application/ld+json` included), `<iframe>`, `<object>`, `<embed>`, `<form>`, `<base>`, `<link>`, `<meta>`, `on*` inline event attributes, `javascript:` URLs, `srcdoc`. No JavaScript in the block ever executes.",
      "- Allowed: static HTML, `<style>` blocks and inline `style=\"...\"` CSS, `https://` or `data:` images, `https://` fonts (`@import`/stylesheet), or the wrapper's system font stack; relative URLs and workspace attachments do not resolve inside the sandbox.",
      "- Checklist (a blank or dead preview usually fails here): (1) no JS-built DOM — a `<div id=\"grid\">` or `<tbody>` filled by `<script>` stays empty; write every card/row as real HTML; (2) filter / sort / tab buttons cannot work without JS — show the data statically instead; (3) never mention or link an attachment that does not exist (no file access in the sandbox); (4) `<link>`, `<meta>` and JSON-LD are stripped from the preview.",
      "- DO: `<table><tbody><tr><td>2025</td><td>12%</td></tr></tbody></table>` plus a `<style>` block. DON'T: `<tbody id=\"t\"></tbody><script>t.innerHTML=...</script>` — the preview shows an empty table.",
      "",
      "Identity comes from the Bearer token only. Errors follow `ERR|<code>`. No credentials in this file.",
    ].join("\n");
    return respondTextWithEtag(c, `${body}\n`, "text/plain; charset=utf-8", {
      cacheControl: "public, max-age=3600",
      vary: "Accept-Encoding",
    });
  });

  app.get("/api/v1/openapi.json", (c) => {
    const jsonBody = (schema: Record<string, unknown>) => ({
      required: true,
      content: { "application/json": { schema } },
    });
    const sessionHeader = { name: "X-Session-Id", in: "header" as const, description: "Optional write group. Invalid values ignored. Defaults to mutation_id or a generated batch ID.", schema: { type: "string" as const, pattern: "^[A-Za-z0-9._:-]{1,64}$" } };
    const sessionPath = { name: "session_id", in: "path" as const, required: true, schema: { type: "string" as const } };
    const doc = app.getOpenAPIDocument({
      openapi: "3.1.0",
      info: {
        title: "Braidlog — Human + AI Agents Collaboration Hub",
        version: "2.0.0",
        description: "Braidlog braids human insight and multiple AI agents' memories into one living log: a shared workspace with byte-level tokenomics and SQLite portability.",
      },
    });
    doc.paths = {
      ...doc.paths,
      "/api/v1/sessions/{session_id}/changes": {
        get: { summary: "Preview session changes (read+)", parameters: [sessionPath], responses: {
          "200": { description: "{ ok, session_id, actor, created_at, items: [{ memo_id, title, pre_version, current_version, restorable, reason, at, error? }] }" },
          "404": { description: "ERR|session_not_found" },
        } },
      },
      "/api/v1/sessions/{session_id}/undo": {
        post: { summary: SESSION_GUIDE, parameters: [sessionPath, { name: "dry_run", in: "query", schema: { type: "integer", enum: [1] } }],
          requestBody: { ...jsonBody({ type: "object", properties: { memo_ids: { type: "array", items: { type: "string" } } } }), required: false },
          responses: {
            "200": { description: "{ ok, session_id, undo_session_id?, dry_run, restored, skipped, items: [{ memo_id, ok, from_version, to_version?, error?, current_version? }] }" },
            "403": { description: "Write permission required. ERR|session_forbidden for another actor." },
            "404": { description: "ERR|session_not_found" },
          },
        },
      },
      "/api/v1/query": {
        get: {
          summary: "Search notes (FTS5 -> Vector -> AI synonym, cached + daily cap) or list notes; ?format=toon compact wire format, ?cursor= keyset paging",
          parameters: [
            { name: "q", in: "query", required: false, schema: { type: "string" } },
            { name: "validity", in: "query", schema: { type: "string", enum: ["active", "retired", "all"], default: "active" } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 50 } },
            { name: "offset", in: "query", required: false, schema: { type: "integer", minimum: 0 } },
            {
              name: "cursor",
              in: "query",
              required: false,
              description: "`<pinned>|<updated_at>|<id>` keyset cursor for list mode (ISO or D1 `YYYY-MM-DD HH:MM:SS`), or `off|<n>` for search results; `next_cursor` and `has_more` say whether more rows remain",
              schema: { type: "string" },
            },
            {
              name: "format",
              in: "query",
              required: false,
              description: "`toon` returns `OK|mode=...|total=...|limit=...|offset=...` + `id|title|summary_l0` lines for search and list mode",
              schema: { type: "string", enum: ["json", "toon"] },
            },
            {
              name: "fields",
              in: "query",
              required: false,
              description: "Comma-separated projection of each item (e.g. `id,title`); over the budget the rest is cut and `truncated: true` rides beside `estimated_tokens`",
              schema: { type: "string" },
            },
            {
              name: "max_tokens",
              in: "query",
              required: false,
              description: "Rough token budget for the answer body; the list is cut to fit and reported with `truncated: true`",
              schema: { type: "integer", minimum: 1, maximum: 200000 },
            },
            {
              name: "status",
              in: "query",
              required: false,
              description: "`normal` (default), `archived` or `all` (both live and archived; trash stays behind /trash)",
              schema: { type: "string", enum: ["normal", "archived", "all"] },
            },
            {
              name: "folder",
              in: "query",
              required: false,
              description: "Exact folder path or any descendant (`work` also matches `work/auction`); `folder=` selects the root",
              schema: { type: "string" },
            },
            {
              name: "actor",
              in: "query",
              required: false,
              description: "Only notes last edited by this agent id",
              schema: { type: "string" },
            },
            {
              name: "tag",
              in: "query",
              required: false,
              description: "Only notes carrying this exact tag (applies across the whole workspace, not just the current page); the label is normalised (line breaks and commas split it) and matched by `json_each`, so any length up to 200 characters works",
              schema: { type: "string" },
            },
            {
              name: "sort_by",
              in: "query",
              required: false,
              description: "List order column: `updated_at` (default), `created_at`, `title` (NOCASE). Aliased as `sort`. Anything else is `400 ERR|invalid_sort`",
              schema: { type: "string", enum: ["updated_at", "created_at", "title"] },
            },
            {
              name: "order",
              in: "query",
              required: false,
              description: "`asc` or `desc` (default `desc`); anything else is `400 ERR|invalid_order`. A `created_at`/`title` order pages by `off|<n>` because the keyset cursor describes the default order only",
              schema: { type: "string", enum: ["asc", "desc"] },
            },
            {
              name: "snippet",
              in: "query",
              required: false,
              description: "`1`: add `snippet` (≈40 chars before + 60 after the first match), `matched_block_id` (`bN`) and `match_count` to every search hit (also a 4th `|snippet` column in `format=toon`)",
              schema: { type: "string", enum: ["1", "0", "true", "false"] },
            },
            {
              name: "work",
              in: "query",
              required: false,
              description: "Filter by the per-note agent work marker: `doing` (active claims only — an expired claim is excluded), `done`, or `any` (any marker)",
              schema: { type: "string", enum: ["doing", "done", "any"] },
            },
          ],
          responses: { "200": { description: "Filtered total and items. When retired matches are hidden, retired_excluded and hint are included.", content: { "application/json": { schema: { type: "object", properties: { retired_excluded: { type: "integer" }, hint: { type: "string" } } } } } } },
        },
      },
      "/api/v1/changes": {
        get: {
          summary: "Change feed for a mirror: lean rows after a cursor, a weak ETag over the answer (304 on If-None-Match), and 503 + Retry-After for a transient D1 refusal",
          parameters: [
            {
              name: "since",
              in: "query",
              required: false,
              description: "ISO timestamp (or epoch milliseconds) of the last row you saw; omit for the first page. `since` alone compares `updated_at > ?`, so rows written in the same millisecond as the boundary are missed — send `since_id` too",
              schema: { type: "string" },
            },
            {
              name: "since_id",
              in: "query",
              required: false,
              description: "The `next_since_id` your last page returned. With `since` it makes the cursor the pair `(updated_at, id) > (since, since_id)`, which is the same-millisecond-safe boundary; `since_id` without `since` is ignored",
              schema: { type: "string" },
            },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 500 } },
            {
              name: "fields",
              in: "query",
              required: false,
              description: "`lean` (default): id, title, tags, version, last_actor, updated_at, folder, pinned, status. `full` adds `summary_l0`, `created_at` and `deleted_at`",
              schema: { type: "string", enum: ["lean", "full"] },
            },
          ],
          responses: {
            "200": { description: "`items`, `deleted`, `has_more`, `next_since`, `next_since_id`, plus a weak `ETag`" },
            "304": { description: "Nothing changed since the `If-None-Match` ETag" },
            "401": { description: "ERR|unauthorized — checked before any row is read" },
            "503": { description: "ERR|storage_unavailable with `Retry-After` (a transient D1 refusal that survived the retry)" },
          },
        },
      },
      "/api/v1/pages/{id}": {
        get: {
          summary: "Read note (ETag per representation / 304, view=summary|outline|full|meta|status, `tags` included, ?since_version=<N> incremental block diff, ?section=<heading> subtree read, ?from=bN&count=M block window, ?todos=open|done|all, ?fields= projection, ?include=none metadata-only, ?format=toon compact wire format; unknown query params are reported back as `ignored_params`)",
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              description: "A full UUID, or a unique prefix of it of 4–35 hex characters (`a897fccc`, `a897fccc-487f`, `a897fccc487f`); an ambiguous prefix answers 404",
              schema: { type: "string" },
            },
            { name: "view", in: "query", required: false, schema: { type: "string", enum: ["summary", "outline", "full", "meta", "status"] } },
            { name: "format", in: "query", required: false, description: "`toon` returns compact text with its own ETag/304", schema: { type: "string", enum: ["json", "toon"] } },
            {
              name: "since_version",
              in: "query",
              required: false,
              description: "Takes precedence over all other modes. Positive integer. Returns `{ mode: \"diff\", changed_blocks, removed_block_ids, unchanged_count }`; falls back to full (or fallback=outline) with `diff_fallback: \"snapshot_not_found\"` when no snapshot exists",
              schema: { type: "integer", minimum: 1 },
            },
            { name: "max_bytes", in: "query", description: "UTF-8 response limit. If required metadata cannot fit, returns 400.", schema: readProperties.max_bytes as { type: "integer"; minimum: number; maximum: number } },
            { name: "fallback", in: "query", description: "Missing snapshot response, default full", schema: readProperties.fallback as { type: "string"; enum: string[] } },
            { name: "with_share", in: "query", description: "1 or true adds shared, share_state and visibility without credentials", schema: { type: "string", enum: ["1", "true", "0", "false"] } },
            { name: "section", in: "query", required: false, description: "heading text (without `#`, h1–h6): return only that section's subtree (`content_md`, `body_md`, `section: {level,text,block_id,line_start,line_end}`) with its own ETag; 404 ERR|section_not_found lists `available_headings`", schema: { type: "string" } },
            { name: "depth", in: "query", required: false, description: "with `section`: how many heading levels below the section heading to include (1..6)", schema: { type: "integer", minimum: 1, maximum: 6 } },
            { name: "occurrence", in: "query", required: false, description: "with `section`: which duplicate heading to pick (1-based, default 1)", schema: { type: "integer", minimum: 1 } },
            { name: "from", in: "query", required: false, description: "block window: start block id (`b12`; omit the value for the first blocks) — returns that block range + `next_block_id`", schema: { type: "string" } },
            { name: "count", in: "query", required: false, description: "with `from`: how many blocks (1..200, default 20)", schema: { type: "integer", minimum: 1, maximum: 200 } },
            { name: "todos", in: "query", required: false, description: "checkbox list only: `open` (default), `done` or `all` → `{ todos: [{block_id,index,line,text,done}], open, done, all }`", schema: { type: "string", enum: ["open", "done", "all"] } },
            { name: "fields", in: "query", required: false, description: "comma-separated projection of the response (id always included; absent keys → null), e.g. `title,tags,folder,updated_at`", schema: { type: "string" } },
            { name: "include", in: "query", required: false, description: "`content_md` (default), `blocks`, `all`, or `none` (metadata-only: no body, no blocks, no insight_md)", schema: { type: "string", enum: ["content_md", "blocks", "all", "none"] } },
            { name: "fold", in: "query", required: false, description: "read-time folding of fenced blocks ≥512 B: `svg`, `code`, `all`", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "Page detail. status, meta and with_share=1 include link and publication state.",
              content: {
                "application/json": { schema: { type: "object", properties: {
                  validity_state: { type: "string", enum: ["active", "superseded", "expired"] },
                  validity_hint: { type: "string" },
                  superseded_at: { type: ["string", "null"], format: "date-time" },
                  expired_at: { type: ["string", "null"], format: "date-time" },
                  shared: { type: ["boolean", "null"] },
                  share_state: { type: "string", enum: ["public", "private", "unknown"] },
                  visibility: { type: ["object", "null"] },
                } } },
                "text/plain": { schema: { type: "string" } },
              },
            },
            "304": { description: "Nothing changed since the If-None-Match ETag" },
            "400": { description: "ERR|invalid_view, ERR|invalid_since_version or another invalid read option" },
            "503": { description: "ERR|storage_unavailable. Retry-After: 2" },
            "404": { description: "`ERR|page_not_found` for an unknown id, `ERR|page_trashed` for a note in the trash (still bodyless; a trashed note is never served), `ERR|section_not_found` with available_headings" },
          },
        },
        head: {
          summary: "Metadata only (no body): ETag, X-Current-Version, X-Updated-At; If-None-Match → 304. Same credential as GET.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Headers only" }, "304": { description: "Not modified" }, "404": { description: "Not found or trashed" } },
        },
        put: {
          parameters: [sessionHeader],
          summary: "Full markdown replace with optimistic locking (`expected_version`), optional folder/pinned/status/tags (max 40 tags), and wikilink graph auto-sync; a frontmatter-only body answers 400 ERR|empty_content; body capped at 1 MiB -> 413 ERR|payload_too_large",
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/NoteWrite" } } } },
          responses: { "200": { description: "Updated" }, "409": { description: "Version conflict — `X-Current-Version` header always; JSON mode adds `current_version`/`last_actor`/`changed_block_ids`" }, "413": { description: "Payload too large" } },
        },
        patch: {
          parameters: [sessionHeader],
          summary: "Organise a note without editing its body: `{ folder?, pinned?, status?, tags?, superseded_by?, expired_at?, mutation_id? }`. Optional `expected_version` defaults to the version read by the server. Bumps `version`, so a concurrent editor gets 409 ERR|version_conflict (with `X-Current-Version`)",
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/NoteOrganize" } } } },
          responses: { "200": { description: "Updated" }, "400": { description: "Invalid folder/pin/status or ERR|invalid_expired_at" }, "409": { description: "Version conflict" } },
        },
        delete: { summary: "Soft delete or admin hard delete (?hard=true; purges unreferenced attachments)", responses: { "200": { description: "Deleted" } } },
      },
      "/api/v1/pages/{id}/blocks": {
        patch: {
          summary: "Optimistic-locked block/spot patch (auto-syncs [[wikilink]] edges). Ops: `replace`|`insert`|`delete` (target `bN`), `replace_text` {find,replace,match:'unique'|'first'|'all'} (0 hits → 400 ERR|text_not_found, >1 with unique → 400 ERR|text_ambiguous + candidates), `replace_list_item` {target,item_index,text}, `replace_table_cell` {target,row,col,text}, `toggle_todo` {target,index}, and section ops with `target_type:'heading'`, `target:'<heading text>'`, `occurrence?`, `create_if_missing?` (append|prepend|replace). Whole-block `replace` of a table/list still answers 400 ERR|unsupported_block_edit — use the spot ops. Response: {ok,id,version,title,url,replaced,blocks[],toggled?,section?}.",
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/BlockPatch" } } } },
          responses: { "200": { description: "Updated" }, "400": { description: "Invalid payload, invalid_target, unsupported_block_edit, text_not_found, text_ambiguous, todo_not_found, section_not_found" }, "409": { description: "Version conflict" } },
        },
      },
      "/api/v1/pages/{id}/append": {
        post: {
          summary: "One-call append to the end of a note (or of a section with `heading`). Optimistic lock: stale expected_version → 409 ERR|version_conflict + X-Current-Version (and the block diff in JSON mode). Empty notes are safe; one blank line separates the old and new blocks; same snapshot/tail path as PUT.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: jsonBody({ type: "object", required: ["content_md", "expected_version"], properties: { content_md: { type: "string" }, expected_version: { type: "integer", minimum: 1 }, heading: { type: "string", description: "append at the end of this heading's section (created when create_if_missing)" }, position: { type: "string", enum: ["end", "start"] }, occurrence: { type: "integer", minimum: 1 }, create_if_missing: { type: "boolean" }, level: { type: "integer", minimum: 1, maximum: 6 }, edit_reason: { type: "string", maxLength: 160 }, folder: { type: "string" }, pinned: { type: "boolean" }, status: { type: "string", enum: ["normal", "archived"] }, tags: { type: "array", items: { type: "string" } } } }),
          responses: { "200": { description: "{ ok, id, version, title, url, appended_blocks[], section?, warnings? }" }, "400": { description: "ERR|invalid_patch_payload|section_not_found" }, "409": { description: "ERR|version_conflict + X-Current-Version" } },
        },
      },
      "/api/v1/pages/{id}/prepend": {
        post: {
          summary: "One-call prepend to the start of a note (or right after a heading with `heading`). Same body, lock and response as /append (`prepended_blocks`).",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: jsonBody({ type: "object", required: ["content_md", "expected_version"], properties: { content_md: { type: "string" }, expected_version: { type: "integer", minimum: 1 }, heading: { type: "string" }, position: { type: "string", enum: ["end", "start"] }, occurrence: { type: "integer", minimum: 1 }, create_if_missing: { type: "boolean" }, edit_reason: { type: "string", maxLength: 160 }, folder: { type: "string" }, pinned: { type: "boolean" }, status: { type: "string", enum: ["normal", "archived"] }, tags: { type: "array", items: { type: "string" } } } }),
          responses: { "200": { description: "{ ok, id, version, title, url, prepended_blocks[], section?, warnings? }" }, "400": { description: "ERR|invalid_patch_payload|section_not_found" }, "409": { description: "ERR|version_conflict + X-Current-Version" } },
        },
      },
      "/api/v1/pages/{id}/todos/{block}/toggle": {
        post: {
          summary: "Flip one checkbox (`- [ ]` ↔ `- [x]`) in block `block` (from GET /pages/:id?todos=open). Body { expected_version, index? } (index = 0-based checkbox within the block). Only that box changes; version+1, snapshot, tail as usual.",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "block", in: "path", required: true, schema: { type: "string", examples: ["b41"] } },
          ],
          requestBody: jsonBody({ type: "object", required: ["expected_version"], properties: { expected_version: { type: "integer", minimum: 1 }, index: { type: "integer", minimum: 0 }, edit_reason: { type: "string", maxLength: 160 } } }),
          responses: { "200": { description: "{ ok, id, version, title, url, block_id, index, done, previous_done, todo }" }, "400": { description: "ERR|invalid_patch_payload|invalid_target|todo_not_found" }, "409": { description: "ERR|version_conflict" } },
        },
      },
      "/api/v1/pages/{id}/meta/{key}": {
        get: {
          summary: "One metadata field by key: title, version, status, folder, pinned, locked, locked_by, locked_at, updated_at, created_at, last_actor, tags, superseded_by(_title|_url), insight_version, insight_updated_at, content_bytes, line_count, block_count, headings, todos_open, todos_done (falls back to body frontmatter keys). Unknown key → 400 ERR|invalid_meta_key with available_keys.",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "key", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "{ ok, id, key, value, source: 'meta'|'frontmatter', version }" }, "400": { description: "ERR|invalid_meta_key" }, "404": { description: "ERR|page_not_found|page_trashed" } },
        },
      },
      "/api/v1/pages/{id}/frontmatter/{key}": {
        get: {
          summary: "Same as /meta/{key} but reads a body YAML frontmatter key first, then the note metadata keys.",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "key", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "{ ok, id, key, value, source, version }" }, "400": { description: "ERR|invalid_meta_key" }, "404": { description: "ERR|page_not_found|page_trashed" } },
        },
      },
      "/api/v1/pages/{id}/lock": { post: { summary: "Freeze a note (human session or admin): locked=1, version unchanged; agents get 423 ERR|note_locked on writes, comments stay open", responses: { "200": { description: "{ ok, id, locked: true, locked_by, locked_at }" }, "403": { description: "ERR|human_only_action" }, "404": { description: "ERR|page_not_found" } } } },
      "/api/v1/pages/{id}/unlock": { post: { summary: "Unfreeze a note (human session or admin)", responses: { "200": { description: "{ ok, id, locked: false }" }, "403": { description: "ERR|human_only_action" }, "404": { description: "ERR|page_not_found" } } } },
      "/api/v1/pages/{id}/insight": { delete: { summary: "Clear the stored AI insight of a note (write+; lock and folder scope apply)", responses: { "200": { description: "{ ok, id, deleted: true }" }, "404": { description: "ERR|page_not_found" } } } },
      "/api/v1/pages/{id}/work": {
        get: { summary: "The per-note agent work marker (doing/done): { ok, id, work: { state, by, until, at, note, expired } | null }", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Work marker" }, "404": { description: "ERR|page_not_found|page_trashed" } } },
        put: {
          summary: "Set the work marker: { state: 'doing' | 'done' | 'clear', until?, note? } — `by` is your token-derived actor; a `doing` claim lasts 2 h by default (until: null = no expiry); never bumps the note version. Write+; read token/comment-only 403",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: jsonBody({ type: "object", required: ["state"], properties: { state: { type: "string", enum: ["doing", "done", "clear"] }, until: { type: ["string", "null"], description: "ISO instant (future) for doing; null = no expiry; omitted = now + 2 h" }, note: { type: "string", maxLength: 120 } } }),
          responses: { "200": { description: "{ ok, id, work, url, caller }" }, "400": { description: "ERR|invalid_work_state|invalid_work_until|invalid_work_note" }, "403": { description: "ERR|forbidden_read_only_token|comment_only_token|folder_scope_denied" }, "404": { description: "ERR|page_not_found|page_trashed" } },
        },
        delete: { summary: "Clear the work marker (same auth as PUT)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "{ ok, id, work: null, cleared: true }" }, "403": { description: "ERR|forbidden_read_only_token" }, "404": { description: "ERR|page_not_found|page_trashed" } } },
      },
      "/api/v1/context-pack": {
        get: {
          summary: "One-click context pack: the pinning notes (pinned, or ?tags=anchor,brief) folded into one Markdown pack ≤ max_chars (default 1500, 200..8000, limit 1..50 default 12) carrying the latest `- decision:` and `- open:` lines per note; deterministic 0 LLM tokens, ETag/304 over the content",
          parameters: [
            { name: "tags", in: "query", required: false, description: "comma-separated tags (any match); leading # accepted", schema: { type: "string" } },
            { name: "pinned", in: "query", required: false, description: "include pinned notes (default true when no tag is given)", schema: { type: "boolean" } },
            { name: "max_chars", in: "query", required: false, schema: { type: "integer", minimum: 200, maximum: 8000 } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 50 } },
          ],
          responses: { "200": { description: "{ ok, generated_at, selection, max_chars, limit, chars, truncated, selected_notes, note_count, omitted_notes, notes[], pack }" }, "304": { description: "Not modified" }, "400": { description: "ERR|invalid_context_pack" } },
        },
      },
      "/api/v1/batch": {
        post: {
          parameters: [sessionHeader],
          summary: "Run up to 20 API reads/writes in one round trip: { requests: [{ id?, method, path, body? }] } — each item is dispatched through the same app with the caller's Bearer token, so auth/guards/locks still apply; item failures (400/404/409) never fail the others. Paths are API-relative (`/pages/<id>`, `/api/v1/...`); absolute URLs, `..` and nested /batch are refused. Each answer body is capped at 64 KB with truncated:true.",
          requestBody: jsonBody({ type: "object", required: ["requests"], properties: { requests: { type: "array", minItems: 1, maxItems: 20, items: { type: "object", required: ["method", "path"], properties: { id: { description: "echoed back on the result" }, method: { type: "string", enum: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] }, path: { type: "string", examples: ["/pages/<id>?view=meta", "/api/v1/pages/<id>/append"] }, body: {} } } } } }),
          responses: { "200": { description: "{ ok, session_id, total, succeeded, failed, limit: 20, results: [{ index, id, method, path, status, ok, body, truncated? }] }" }, "400": { description: "ERR|invalid_batch_payload|batch_too_large|invalid_batch_item" } },
        },
      },
      "/api/v1/pages/{id}/pin": { post: { summary: "Pin a note (pinned notes sort first in /query)", responses: { "200": { description: "Pinned" }, "404": { description: "Not found" } } } },
      "/api/v1/pages/{id}/unpin": { post: { summary: "Remove a pin", responses: { "200": { description: "Unpinned" } } } },
      "/api/v1/pages/{id}/archive": { post: { summary: "Move a note to the archive (status=archived, still readable with ?status=archived|all)", responses: { "200": { description: "Archived" } } } },
      "/api/v1/pages/{id}/unarchive": { post: { summary: "Bring an archived note back to normal", responses: { "200": { description: "Unarchived" } } } },
      "/api/v1/folders": {
        get: { summary: "Distinct folder paths with live-note counts and flattened ancestor `paths`, including folders created before they hold a note (read+; public in the demo)", responses: { "200": { description: "Folders" } } },
        post: {
          summary: "Create an empty folder `{ folder }` (write+; idempotent — an existing folder answers `created: false`)",
          responses: { "201": { description: "Created" }, "200": { description: "Already exists" }, "400": { description: "ERR|invalid_folder" }, "403": { description: "Read-only token or demo" } },
        },
        patch: {
          summary: "Rename or move a folder and its subtree `{ from, to }` (write+; notes keep their place, a rename onto an existing folder merges and answers `merged: true`, a note's version does not move)",
          responses: { "200": { description: "Renamed" }, "400": { description: "ERR|invalid_folder — empty, illegal characters, or a move into itself" }, "403": { description: "Read-only token or demo" }, "404": { description: "ERR|folder_not_found" } },
        },
        delete: {
          summary: "Delete a folder without deleting its notes: `?path=…&mode=parent` hands them to the parent folder (subtree intact), `mode=root` unsorts them into 미분류 (write+)",
          parameters: [
            { name: "path", in: "query", required: true, schema: { type: "string" } },
            { name: "mode", in: "query", required: false, schema: { type: "string", enum: ["parent", "root"] } },
          ],
          responses: { "200": { description: "Deleted" }, "400": { description: "ERR|invalid_folder or ERR|invalid_mode" }, "403": { description: "Read-only token or demo" }, "404": { description: "ERR|folder_not_found" } },
        },
      },
      "/api/v1/tags": { get: { summary: "Every tag with its note count, newest first by count; `status`/`folder`/`actor`/`pinned` take the same scope as /query so a count is exactly the list that tag opens (read+; public in the demo)", responses: { "200": { description: "Tags" } } } },
      "/api/v1/summary": { get: { summary: "The workspace's own totals in one batched read: notes/archived/pinned, `trashed` (COUNT over status='trashed' for the trash row), every tag with its count (`json_each`, the same exact label the tag filter uses) and the whole actor cast with `kind` (human/agent) plus `humans`/`agents` totals, all counted over `status=normal` — the scope /query defaults to, so a count is exactly the list it opens (read+; needs a credential even in the demo)", responses: { "200": { description: "Workspace totals" }, "401": { description: "Unauthorized" } } } },
      "/api/v1/activity": {
        get: {
          summary: "Recent edit/comment timeline across live notes (read+; public in the demo)",
          parameters: [
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200 } },
            { name: "memo_id", in: "query", required: false, schema: { type: "string" } },
            { name: "actor", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Activity timeline" } },
        },
      },
      "/api/v1/pages/{id}/restore": { post: { summary: "Restore privately by default. Explicitly republish the approved link or blog. Existing expires_at is preserved, expired links still return 404. Set expires_in_days or expires_at via POST /pages/{id}/share.",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { content: { "application/json": { schema: { type: "object", properties: {
          republish_link: { type: "boolean", default: false }, republish_blog: { type: "boolean", default: false },
        } } } } }, responses: { "200": { description: "Restored" } } } },
      "/api/v1/pages/{id}/history": {
        get: {
          summary: "Version history: memo_snapshots newest first. Default `fields=meta` returns metadata only (id, version, reason, actor, actor_kind, created_at, edit_reason, title, content_bytes) — no snapshot bodies; `?fields=full` includes `content`; `?version=N` reads one snapshot with its body; `?diff=from..to` (or `since=from&to=to`, `current` allowed) diffs any two versions in one call. Short id prefixes work. In READ_ONLY_DEMO an anonymous read returns `redacted: true` items without `content`.",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200 } },
            { name: "fields", in: "query", required: false, schema: { type: "string", enum: ["meta", "full"] } },
            { name: "version", in: "query", required: false, description: "one snapshot (with content) by version number", schema: { type: "integer", minimum: 1 } },
            { name: "diff", in: "query", required: false, description: "`<from>..<to>` — block diff between two snapshot versions (either may be `current`)", schema: { type: "string", examples: ["42..43", "42..current"] } },
            { name: "since", in: "query", required: false, description: "alias for the `from` side of a diff (with `to`)", schema: { type: "string" } },
            { name: "to", in: "query", required: false, description: "alias for the `to` side of a diff (with `since`)", schema: { type: "string" } },
          ],
          responses: { "200": { description: "Snapshots (meta by default)" }, "400": { description: "ERR|invalid_fields|invalid_version|invalid_diff" }, "404": { description: "Not found / ERR|version_not_found" } },
        },
      },
      "/api/v1/pages/{id}/comments": {
        get: {
          summary: "List comments (read+; 404 if the note is missing or trashed). Incremental: `?since=<iso>` or `<created_at>|<id>`, `?limit=` 1..500, `?view=summary` cuts content to 200 chars; items carry parent_id/parent_author",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 500 } },
            { name: "since", in: "query", required: false, description: "ISO timestamp or `created_at|<id>` pair", schema: { type: "string" } },
            { name: "view", in: "query", required: false, schema: { type: "string", enum: ["full", "summary", "lean"] } },
          ],
          responses: { "200": { description: "Comments" }, "404": { description: "Not found" } },
        },
        post: {
          summary: "Add a comment (write+; author is the token's agent id; 403 in a read-only demo). Optional `parent_id` makes a one-level reply (same note; a reply to a reply flattens to the root and @mentions the targeted author; bad parent → 400 ERR|invalid_parent). An @handle matching no actor returns `warnings: [{ code: \"unknown_mention\" }]`",
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CommentCreate" } } } },
          responses: { "201": { description: "Created" }, "400": { description: "Empty/oversized comment, or ERR|invalid_parent" }, "403": { description: "Read-only token or demo" }, "404": { description: "Not found" } },
        },
      },
      "/api/v1/comments/{cid}": {
        get: {
          summary: "Read one comment by id (read+; 404 ERR|comment_not_found when missing or its note is trashed)",
          parameters: [{ name: "cid", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Comment" }, "404": { description: "ERR|comment_not_found" } },
        },
        patch: {
          summary: "Edit a comment `{ content }` — its author, or an admin (write+; mentions are re-synced from the new text)",
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CommentEdit" } } } },
          responses: { "200": { description: "Edited" }, "400": { description: "Empty or oversized comment" }, "403": { description: "ERR|comment_forbidden" }, "404": { description: "ERR|comment_not_found" } },
        },
        delete: {
          summary: "Delete a comment — its author, or an admin (write+; its inbox mentions go with it, the note's version does not move)",
          responses: { "200": { description: "Deleted" }, "403": { description: "ERR|comment_forbidden" }, "404": { description: "ERR|comment_not_found" } },
        },
      },
      "/api/v1/trash": { get: { summary: "List trashed notes (authenticated read+ only, never public in the demo); paged — `limit` (default 20, clamp 1..200), `cursor` (`off|<n>` from next_cursor), `fields` / `max_tokens` projection", parameters: [
        { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200 } },
        { name: "cursor", in: "query", required: false, description: "`off|<n>` offset cursor from `next_cursor`", schema: { type: "string" } },
        { name: "fields", in: "query", required: false, description: "Comma-separated item fields (e.g. `id,title,deleted_at`)", schema: { type: "string" } },
      ], responses: { "200": { description: "Trashed notes: { ok, total, limit, offset, has_more, next_cursor, items }" }, "400": { description: "ERR|invalid_cursor" }, "401": { description: "Unauthorized" } } } },
      "/api/v1/auth/me": { get: { summary: "Current token identity (agent_id, role, auth_kind, expires_at, allowed_folders, comment_only)", responses: { "200": { description: "Identity" }, "401": { description: "Unauthorized" } } } },
      "/api/v1/tokens": {
        get: { summary: "List agent tokens (admin only; never returns hashes)", responses: { "200": { description: "Tokens" }, "403": { description: "Admin required / read-only demo" } } },
        post: {
          summary: "Issue a token `{ agent_id, role, expires_in_days? }` → `201 { token, expires_at }` — plaintext shown once, only the SHA-256 hash is stored; `0`/`null` = never expires",
          responses: { "201": { description: "Created" }, "400": { description: "Invalid agent_id, role or expiry" }, "403": { description: "Admin required / read-only demo" }, "409": { description: "Agent already has a token" } },
        },
      },
      "/api/v1/tokens/{id}": {
        patch: { summary: "Change a token's role (admin only; the last admin cannot be demoted)", responses: { "200": { description: "Updated" }, "403": { description: "Admin required" }, "404": { description: "Not found" }, "409": { description: "Last admin protected" } } },
        delete: { summary: "Revoke a token (admin only; the last admin cannot be revoked)", responses: { "200": { description: "Revoked" }, "403": { description: "Admin required" }, "404": { description: "Not found" }, "409": { description: "Last admin protected" } } },
      },
      "/api/v1/pages/{id}/reindex": { post: { summary: "Recompute hash/outline/vector index", responses: { "200": { description: "Reindexed" } } } },
      "/api/v1/ingest": { post: { summary: "Create note from Markdown or TOON (auto-syncs [[wikilink]] edges; a non-blocking `warnings` array rides beside `201` when the body has an unclosed fence, a table row with the wrong cell count, a [[link]] no note answers to or an @mention matching no actor; body capped at 1 MiB -> 413). `?mode=upsert` (or body mode:'upsert'): a live note with the same folder + title receives the body appended (200 {upserted:1, appended:1, version+1}); otherwise it is created (201 {upserted:0, created:1})", parameters: [{ name: "mode", in: "query", required: false, schema: { type: "string", enum: ["upsert"] } }], requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Ingest" } }, "text/plain": { schema: { type: "string" } } } }, responses: { "200": { description: "Upserted (appended to the same-title note)" }, "201": { description: "Created" }, "409": { description: "ERR|version_conflict (upsert raced)" }, "413": { description: "Payload too large" } } } },
      "/api/v1/lint": { post: { summary: "Check a Markdown draft without storing it: `{ content }` → `{ warnings, counts }` (read+; stores nothing)", requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["content"], properties: { content: { type: "string" } } } } } }, responses: { "200": { description: "Warnings" }, "400": { description: "ERR|empty_content" }, "401": { description: "Unauthorized" } } } },
      "/api/v1/files": {
        post: {
          summary: "Upload attachment (multipart field `file`; max 10 MB on R2, image/* or audio/* up to 1.5 MiB on the D1 fallback) — write token required",
          responses: { "201": { description: "Created" }, "403": { description: "Read-only token or read-only demo" }, "413": { description: "Payload too large" }, "415": { description: "D1 fallback accepts image/* and audio/* only" }, "501": { description: "Blob storage not configured" }, "507": { description: "D1 fallback storage limit exceeded" } },
        },
      },
      "/api/v1/files/{key}": {
        get: {
          summary: "Serve attachment bytes (immutable cache; safe inline types)",
          responses: { "200": { description: "File bytes" }, "404": { description: "Not found" } },
        },
        delete: {
          summary: "Delete an attachment (admin only; 409 ERR|file_in_use while a non-trashed note links it, ?force=true overrides)",
          parameters: [{ name: "force", in: "query", required: false, schema: { type: "string" } }],
          responses: { "200": { description: "Deleted" }, "403": { description: "Admin role required" }, "404": { description: "Not found" }, "409": { description: "File in use" } },
        },
      },
      "/api/v1/transcribe": {
        post: {
          summary: "Transcribe a voice memo with Workers AI Whisper (multipart field `file`, audio/* up to 10 MB, Korean) → `{ ok, text, model, language }` — write token required; 429 ERR|ai_rate_limited on the daily free limit, 503 ERR|ai_not_configured when the host has no AI binding",
          responses: { "200": { description: "Transcript: { ok, text, model, language }" }, "400": { description: "ERR|missing_file / ERR|empty_file / ERR|invalid_multipart" }, "401": { description: "Unauthorized" }, "413": { description: "ERR|payload_too_large" }, "415": { description: "ERR|unsupported_media_type (audio/* only)" }, "429": { description: "ERR|ai_rate_limited — daily free limit reached" }, "502": { description: "ERR|transcribe_failed" }, "503": { description: "ERR|ai_not_configured" } },
        },
      },
      "/api/v1/import": { post: { summary: "Bulk import Markdown/Obsidian notes in one transaction (all or nothing). Also accepts the JSON backup `GET /api/v1/export` produced, as-is: its notes/comments/edges/attachments rows are converted on the way in. Reads `_braidlog/manifest.json`; an admin token also restores folder, pin, archive state, timestamps, ids and comments. Max 40 tags per note (`400 ERR|too_many_tags`); `skipped_detail` explains every skipped file", responses: { "200": { description: "Imported" }, "400": { description: "Invalid payload or too many tags" }, "500": { description: "ERR|import_failed — the transaction rolled back" } } } },
      "/api/v1/export/obsidian": { get: { summary: "Export all active notes as one Deflate-compressed ZIP (method 8) with `_braidlog/manifest.json`; reads the tables in 200-row keyset chunks and enforces entry count/size limits", responses: { "200": { description: "ZIP archive" }, "413": { description: "ERR|export_too_large" } } } },
      "/api/v1/graph/{id}": { get: { summary: "Read temporal knowledge graph edges (?as_of=)", responses: { "200": { description: "Graph edges" } } } },
      "/api/v1/graph": {
        get: {
          summary: "Whole-workspace graph for the graph view: nodes (live + archived notes) and edges (`history=1` includes ended edges, `as_of=` reads one instant)",
          parameters: [
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 1000 } },
            { name: "edge_limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 10000 } },
            { name: "history", in: "query", required: false, schema: { type: "string", enum: ["1"] } },
            { name: "as_of", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Nodes and edges" } },
        },
      },
      "/api/v1/events/stream": {
        get: {
          summary: "Server-Sent Events stream of note/comment changes (`types=`, `memo_id=`, `Last-Event-ID` replay of the last 200 events)",
          responses: { "200": { description: "text/event-stream" } },
        },
      },
      "/api/v1/webhooks": {
        get: { summary: "List webhook endpoints (admin; the signing secret is never returned)", responses: { "200": { description: "Webhooks" }, "403": { description: "Admin required" } } },
        post: {
          summary: "Register a webhook `{ url, events?, secret?, active? }` → `201 { secret }` (shown once; private/loopback targets refused; deliveries carry `X-Braidlog-Signature: sha256=<hmac>`)",
          responses: { "201": { description: "Created" }, "400": { description: "Invalid URL or events" }, "403": { description: "Admin required" } },
        },
      },
      "/api/v1/webhooks/{id}": { delete: { summary: "Delete a webhook (admin)", responses: { "200": { description: "Deleted" }, "404": { description: "Not found" } } } },
      "/api/v1/webhooks/{id}/test": { post: { summary: "Send one real, signed `webhook.test` delivery (admin)", responses: { "200": { description: "Delivery result" }, "404": { description: "Not found" } } } },
      "/api/v1/agent/stats": { get: { summary: "Per-agent byte telemetry", responses: { "200": { description: "Stats" } } } },
      "/api/v1/app/insights": { post: { summary: "Generate AI insight via Grok / Workers AI", responses: { "200": { description: "Insight" } } } },
      "/api/v1/mcp": { post: { parameters: [sessionHeader, { ...sessionHeader, name: "Mcp-Session-Id" }], summary: "Read-only tokens see only read tools. MCP JSON-RPC 2.0 endpoint — stateless (2026-07-28): tools/list (with `ttlMs`/`cacheScope` cache hints) and tools/call answer directly without initialize; `Mcp-Method`/`Mcp-Name` headers accepted; 15 tools with Tool.annotations (get_inbox, ack_inbox, query_notes, read_note, list_comments, ingest_note, get_summary, update_note, add_comment, append_note, patch_note, organize_note, toggle_todo, context_pack, set_work_status)", requestBody: { required: false, content: { "application/json": { schema: { type: "object", properties: { jsonrpc: { type: "string" }, id: { oneOf: [{ type: "string" }, { type: "number" }, { type: "null" }] }, method: { type: "string" }, params: { type: "object" } } } } } }, responses: { "200": { description: "JSON-RPC response" } } } },
      "/api/v1/agent/guide": { get: { parameters: [{ name: "view", in: "query", schema: { type: "string", default: "full" }, description: "quick for onboarding, full for all other values" }], summary: "Plain-text guide for agents (layered read, inbox, catch-up paths, MCP tools, errors)", responses: { "200": { description: "text/plain guide" } } } },
      "/api/v1/inbox": {
        get: {
          summary: "What is waiting for this actor: unread @mentions + comments on notes it last edited (read+; `?format=toon`, `?limit=` 1..50)",
          parameters: [
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 50 } },
            { name: "format", in: "query", required: false, schema: { type: "string", enum: ["json", "toon"] } },
          ],
          responses: { "200": { description: "Inbox items" }, "401": { description: "ERR|unauthorized" } },
        },
      },
      "/api/v1/inbox/ack": {
        post: {
          summary: "Mark my mentions read (`{ mention_ids: [...] }` or `{ memo_id }`); other actors' mentions are never touched",
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/InboxAck" } } } },
          responses: { "200": { description: "{ ok, acked, read_at }" }, "400": { description: "ERR|invalid_payload" }, "403": { description: "Read-only token or demo" } },
        },
      },
      "/api/v1/graph/sync": {
        post: {
          summary: "Upsert temporal graph edges (`single` supersedes its predecessor; multi keeps history)",
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/GraphSync" } } } },
          responses: { "200": { description: "{ ok, inserted }" }, "400": { description: "ERR|invalid_graph_payload or ERR|unknown_graph_endpoint" } },
        },
      },
      "/api/v1/openapi.json": { get: { summary: "This OpenAPI 3.1 document", responses: { "200": { description: "OpenAPI" } } } },
      "/llms.txt": { get: { summary: "Compact plain-text agent discovery file", responses: { "200": { description: "text/plain" } } } },
      "/api/v1/sync": {
        get: {
          summary: "One-second cursor poll: what changed since `cursor` as lean rows, weak `ETag` → `304`",
          parameters: [
            { name: "cursor", in: "query", required: false, schema: { type: "string" } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 500 } },
          ],
          responses: { "200": { description: "Changes since the cursor" }, "304": { description: "Nothing changed" } },
        },
      },
      "/api/v1/export": { get: { summary: "Streamed JSON backup of the whole workspace (`?blobs=1` inlines attachments); POST /api/v1/import accepts this document as-is and restores it (an admin token brings ids, tags, folders, comments and edges back)", responses: { "200": { description: "application/json stream" } } } },
      "/api/v1/export/verify": { post: { summary: "Restore drill: counts, references, content hashes and attachment blobs (writes nothing)", responses: { "200": { description: "Checks" } } } },
      "/api/v1/push/settings": {
        get: { summary: "This credential's push subscriptions, the VAPID public key and the alert filter", responses: { "200": { description: "Settings" } } },
        put: { summary: "Change the alert filter (`all|agents|comments`) or the enabled flag", responses: { "200": { description: "Updated" }, "400": { description: "Invalid filter" } } },
      },
      "/api/v1/push/subscribe": {
        post: { summary: "Store a browser subscription `{ endpoint, keys:{p256dh,auth}, filter? }`", responses: { "201": { description: "Subscribed" }, "400": { description: "Invalid endpoint or keys" }, "503": { description: "No VAPID keys on this deployment" } } },
        delete: { summary: "Remove one subscription (by `endpoint`) or every subscription of this credential", responses: { "200": { description: "Removed" } } },
      },
      "/api/v1/blog/publish-prompt": {
        get: { summary: "The editable bake prompt (human-only)", responses: { "200": { description: "Prompt" } } },
        put: { summary: "Save a prompt containing `{{title}}` and `{{body}}`", responses: { "200": { description: "Saved" }, "400": { description: "Missing placeholder" } } },
      },
      "/api/v1/public-posts/run-due": { post: { summary: "Make every due scheduled post live now (the cron handler's own function)", responses: { "200": { description: "Flip result" } } } },
      "/blog/{slug}.md": { get: { summary: "Raw Markdown twin of a public post (`text/markdown; charset=utf-8`, ETag/304)", responses: { "200": { description: "Markdown" }, "304": { description: "Not modified" }, "404": { description: "Not found" } } } },
      "/p/{slug}.md": { get: { summary: "Raw Markdown of a public post or share link (`shr_<token>.md`); ETag/304", responses: { "200": { description: "Markdown" }, "304": { description: "Not modified" }, "404": { description: "Not found" } } } },
    };
    doc.components = {
      ...(doc.components ?? {}),
      schemas: {
        Error: {
          type: "object",
          properties: { ok: { type: "boolean", description: "always false" }, error: { type: "string", examples: ["ERR|version_conflict"] } },
          required: ["ok", "error"],
        },
        NoteWrite: {
          type: "object",
          required: ["expected_version", "content_md"],
          properties: {
            mutation_id: { type: "string", minLength: 1, maxLength: 128, description: "Nonblank write ID without control characters. Defaults to a server UUID." },
            expected_version: { type: "integer", minimum: 1 },
            content_md: { type: "string" },
            folder: { type: "string" },
            pinned: { type: "boolean" },
            status: { type: "string", enum: ["normal", "archived"] },
            tags: { type: "array", items: { type: "string" }, maxItems: 40 },
            edit_reason: { type: "string", maxLength: 160 },
          },
        },
        NoteOrganize: {
          type: "object",
          properties: {
            expired_at: { type: ["string", "null"], format: "date-time" },
            superseded_by: { type: "string", nullable: true },
            folder: { type: "string" },
            pinned: { type: "boolean" },
            status: { type: "string", enum: ["normal", "archived"] },
            tags: { type: "array", items: { type: "string" }, maxItems: 40 },
            mutation_id: { type: "string", minLength: 1, maxLength: 128, description: "Nonblank write ID without control characters. Defaults to a server UUID." },
            expected_version: { type: "integer", minimum: 1 },
          },
        },
        BlockPatch: {
          type: "object",
          required: ["expected_version", "ops"],
          properties: {
            expected_version: { type: "integer", minimum: 1 },
            ops: {
              type: "array",
              items: {
                type: "object",
                required: ["op"],
                properties: {
                  op: { type: "string", enum: ["replace", "insert", "delete", "replace_text", "replace_list_item", "replace_table_cell", "toggle_todo", "append", "prepend"] },
                  target: { type: "string", examples: ["b3"] },
                  target_type: { type: "string", enum: ["block", "heading"] },
                  position: { type: "string", enum: ["before", "after"] },
                  text: { type: "string" },
                  find: { type: "string", description: "replace_text: literal substring to find (within one block)" },
                  replace: { type: "string", description: "replace_text: replacement string" },
                  all: { type: "boolean", description: "replace_text: shorthand for match:'all'" },
                  match: { type: "string", enum: ["unique", "first", "all"] },
                  occurrence: { type: "integer", minimum: 1, description: "heading target: which duplicate heading" },
                  create_if_missing: { type: "boolean", description: "heading target: create the heading (default level 2) at the end when missing" },
                  level: { type: "integer", minimum: 1, maximum: 6 },
                  item_index: { type: "integer", minimum: 0, description: "replace_list_item: 0-based item line" },
                  row: { type: "integer", minimum: 0, description: "replace_table_cell: 0-based row (0 = header)" },
                  col: { type: "integer", minimum: 0, description: "replace_table_cell: 0-based column" },
                  index: { type: "integer", minimum: 0, description: "toggle_todo: 0-based checkbox within the block" },
                },
              },
            },
            tags: { type: "array", items: { type: "string" } },
            folder: { type: "string" },
            edit_reason: { type: "string", maxLength: 160 },
          },
        },
        Ingest: {
          type: "object",
          oneOf: [
            { required: ["content"] },
            { required: ["toon"] },
          ],
          properties: {
            content: { type: "string" },
            toon: { type: "string", description: "`@actor|tag1,tag2|markdown` compact form" },
            folder: { type: "string" },
            pinned: { type: "boolean" },
            status: { type: "string", enum: ["normal", "archived"] },
            tags: { type: "array", items: { type: "string" }, maxItems: 40 },
          },
        },
        CommentCreate: {
          type: "object",
          required: ["content"],
          properties: { content: { type: "string", maxLength: 393216 }, parent_id: { type: "string", nullable: true, description: "optional one-level reply target (a comment on the same note)" }, author: { type: "string" }, created_at: { type: "string" } },
        },
        CommentEdit: { type: "object", required: ["content"], properties: { content: { type: "string", maxLength: 393216 } } },
        InboxAck: {
          type: "object",
          properties: { mention_ids: { type: "array", items: { type: "string" }, maxItems: 50 }, memo_id: { type: "string" } },
        },
        GraphSync: {
          type: "object",
          required: ["edges"],
          properties: {
            edges: {
              type: "array",
              items: {
                type: "object",
                required: ["src", "rel", "dst"],
                properties: {
                  src: { type: "string" },
                  rel: { type: "string" },
                  dst: { type: "string" },
                  cardinality: { type: "string", enum: ["single", "multi"] },
                  memo_id: { type: "string" },
                  valid_from: { type: "string" },
                  valid_until: { type: "string" },
                },
              },
            },
          },
        },
      },
    };
    // --- 2026-12-19: complete the document so a generator can build tools from it ---
    const openapi = doc as unknown as {
      paths?: Record<string, Record<string, Record<string, unknown>>>;
      components?: Record<string, unknown>;
      security?: unknown;
      servers?: unknown;
      [key: string]: unknown;
    };
    openapi.paths = openapi.paths ?? {};
    const extraPaths: Record<string, Record<string, Record<string, unknown>>> = {
      "/api/v1/agent/bootstrap": {
        get: {
          summary: "Inbox + workspace summary + sync head cursor in one round trip (?limit= 1..50, ?fields=top-level sections, ?format=toon); ETag/304",
          parameters: [
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 50 } },
            { name: "fields", in: "query", required: false, description: "Comma-separated top-level sections (e.g. `inbox,cursor`)", schema: { type: "string" } },
            { name: "format", in: "query", required: false, schema: { type: "string", enum: ["json", "toon"] } },
          ],
          responses: {
            "200": { description: "{ ok, actor, cursor, limit, inbox: { total, items }, summary: { notes, archived, pinned, trashed, tags, actors, humans, agents, write_budget } }" },
            "304": { description: "Nothing changed since the If-None-Match ETag" },
            "401": { description: "ERR|unauthorized" },
          },
        },
      },
      "/api/v1/auth/login": {
        post: {
          summary: "Human sign-in { username, password } → a `bl_h_...` session token that behaves like a Bearer token",
          requestBody: jsonBody({ type: "object", required: ["username", "password"], properties: { username: { type: "string" }, password: { type: "string" } } }),
          responses: { "200": { description: "{ ok, token, agent_id, role, username, expires_at }" }, "401": { description: "ERR|invalid_credentials" }, "429": { description: "ERR|too_many_attempts" } },
        },
      },
      "/api/v1/auth/logout": {
        post: {
          summary: "Log out — drops the current human session token (`bl_h_...`); an agent token is revoked through DELETE /api/v1/tokens/{id}",
          responses: { "200": { description: "{ ok, revoked, streams_closed }" } },
        },
      },
      "/api/v1/auth/change-password": {
        post: {
          summary: "Change the signed-in person's password { current_password, new_password }; other sessions are revoked",
          requestBody: jsonBody({ type: "object", required: ["current_password", "new_password"], properties: { current_password: { type: "string" }, new_password: { type: "string" } } }),
          responses: { "200": { description: "{ ok, username, sessions_revoked, streams_closed }" }, "400": { description: "ERR|password_too_short|password_too_long" }, "401": { description: "ERR|invalid_credentials" }, "403": { description: "ERR|human_session_required" } },
        },
      },
      "/api/v1/pages/{id}/share": {
        get: {
          summary: "Read the note's public share link state (the token is hidden from read-only and scoped tokens)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "{ ok, id, shared, token?, path?, created_at? }" } },
        },
        post: {
          summary: "Mint a revocable public share token `shr_...` for the note (idempotent: the existing token is returned)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          description: "Approve the current copy. Omission preserves expiry. Use either expires_in_days or a future ISO expires_at within 366 days. Null expires_at removes expiry. After expiry public reads return 404.",
          requestBody: { content: { "application/json": { schema: {
            type: "object", not: { required: ["expires_in_days", "expires_at"] },
            properties: {
              expires_in_days: { type: "integer", minimum: 1, maximum: 365 },
              expires_at: { type: ["string", "null"], format: "date-time" },
            },
          } } } },
          responses: { "201": { description: "{ ok, id, shared, token, path, created_at, expires_at, expired }" }, "400": { description: "ERR|invalid_expires_at or ERR|pii_detected" }, "403": { description: "ERR|folder_scope_denied" }, "404": { description: "ERR|page_not_found" } },
        },
        delete: {
          summary: "Revoke the note's public share link",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "{ ok, id, shared: false, revoked }" } },
        },
      },
      "/api/v1/public/pages/{token}": {
        get: {
          summary: "Read a shared note by its revocable token (no credential at all)",
          parameters: [{ name: "token", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "{ ok, id, title, content_md, tags, created_at, updated_at }" }, "404": { description: "ERR|share_not_found" } },
        },
      },
      "/api/v1/public-posts/publish": {
        post: {
          summary: "Publish a note to the public blog { memo_id, html?, slug? } (human session); author HTML is sanitised",
          requestBody: jsonBody({ type: "object", required: ["memo_id"], properties: { memo_id: { type: "string" }, html: { type: "string" }, slug: { type: "string" } } }),
          responses: { "201": { description: "Published post" }, "400": { description: "ERR|bad_request|invalid_html" }, "403": { description: "Human session required" }, "409": { description: "ERR|already_published" } },
        },
      },
      "/api/v1/public-posts/{id}/draft-html": {
        put: {
          summary: "Save the author HTML of a post's draft (`{ html }`, sanitised)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: jsonBody({ type: "object", required: ["html"], properties: { html: { type: "string" } } }),
          responses: { "200": { description: "Draft saved" }, "400": { description: "ERR|invalid_html|empty_html" }, "404": { description: "ERR|page_not_found" } },
        },
      },
      "/api/v1/public-posts/{id}/schedule": {
        post: {
          summary: "Schedule a post to go live at `{ at }` (ISO timestamp at least a minute ahead; the minute cron flips it)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: jsonBody({ type: "object", required: ["at"], properties: { at: { type: "string" } } }),
          responses: { "200": { description: "Scheduled" }, "400": { description: "ERR|invalid_schedule|schedule_in_past" }, "404": { description: "ERR|page_not_found" } },
        },
        delete: { summary: "Cancel a scheduled publish", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "{ ok, id, canceled: true }" }, "404": { description: "ERR|page_not_found" } } },
      },
      "/api/v1/avatars": { get: { summary: "Every actor avatar in one read map { ok, total, avatars: { actor: value } } (read+)", responses: { "200": { description: "Avatar map" } } } },
      "/api/v1/avatars/{actor}": {
        put: {
          summary: "Set one actor's avatar (`{ avatar_value }` — one of the three accepted shapes); human session or admin",
          parameters: [{ name: "actor", in: "path", required: true, schema: { type: "string" } }],
          requestBody: jsonBody({ type: "object", required: ["avatar_value"], properties: { avatar_value: { type: "string" } } }),
          responses: { "200": { description: "Saved" }, "400": { description: "ERR|invalid_actor|invalid_avatar_value" }, "403": { description: "ERR|avatar_forbidden" }, "413": { description: "ERR|avatar_too_large" } },
        },
        delete: { summary: "Reset an actor's avatar to the deterministic picture (human session or admin)", parameters: [{ name: "actor", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "{ ok, actor, deleted }" }, "403": { description: "ERR|avatar_forbidden" } } },
      },
      "/api/v1/auth/users": {
        get: { summary: "List human accounts (admin only; never returns hashes)", responses: { "200": { description: "{ ok, total, items: [{ username, agent_id, role, created_at, updated_at, password_changed_at }] }" }, "403": { description: "Admin required" } } },
        post: {
          summary: "Create a human account, or reset its password { username, password, agent_id?, role? } (admin only; a reset revokes that person's sessions)",
          requestBody: jsonBody({ type: "object", required: ["username", "password"], properties: { username: { type: "string" }, password: { type: "string" }, agent_id: { type: "string" }, role: { type: "string", enum: ["read", "write", "admin"] } } }),
          responses: { "201": { description: "Created" }, "200": { description: "Password reset" }, "400": { description: "ERR|invalid_username|password_too_short|invalid_agent_id|invalid_role" }, "403": { description: "Admin required" } },
        },
      },
      "/api/v1/blog/settings": {
        get: { summary: "Read the blog configuration (human session)", responses: { "200": { description: "{ ok, settings }" }, "403": { description: "Human session required" } } },
        put: { summary: "Update blog settings (human session; validated keys from skin/site_title/social_*/adsense_*/newsletter_enabled/custom_domain/indexnow_key/…)", requestBody: jsonBody({ type: "object" }), responses: { "200": { description: "{ ok, settings }" }, "400": { description: "ERR|bad_request|invalid_skin|invalid_setting_key|invalid_setting_value|invalid_setting_url|invalid_domain" }, "403": { description: "Human session required" } } },
      },
      "/api/v1/blog/publish-prompt/reset": { post: { summary: "Reset the editable publish prompt to the default (human session)", responses: { "200": { description: "{ ok, prompt, is_default: true, placeholders }" } } } },
      "/api/v1/blog/split-series": { post: { summary: "Split a long note into 2..10 series drafts for review { memo_id, parts? } (human session; PII scanned)", requestBody: jsonBody({ type: "object", required: ["memo_id"], properties: { memo_id: { type: "string" }, parts: { type: "integer", minimum: 2, maximum: 10 } } }), responses: { "200": { description: "Series drafts" }, "400": { description: "ERR|bad_request|pii_detected" }, "404": { description: "ERR|page_not_found" } } } },
      "/api/v1/blog/subscribe": { post: { summary: "Subscribe an email to the public blog newsletter { email } (public; double-opt-in token returned)", requestBody: jsonBody({ type: "object", required: ["email"], properties: { email: { type: "string" } } }), responses: { "200": { description: "Subscribed" }, "400": { description: "ERR|invalid_email" } } } },
      "/api/v1/blog/og": { get: { summary: "Open Graph card image for a post (`?slug=` / `?title=`; SVG/PNG)", responses: { "200": { description: "OG image" } } } },
      "/api/v1/blog/analytics": { get: { summary: "Blog visit analytics (human session)", responses: { "200": { description: "Analytics" }, "403": { description: "Human session required" } } } },
      "/api/v1/public-posts/unpublish": { post: { summary: "Unpublish a post by { memo_id | post_id | slug } (human session; deletes the public post row)", requestBody: jsonBody({ type: "object", properties: { memo_id: { type: "string" }, post_id: { type: "string" }, slug: { type: "string" } } }), responses: { "200": { description: "{ ok, unpublished: true }" }, "400": { description: "ERR|bad_request|invalid_body" }, "404": { description: "ERR|page_not_found" } } } },
      "/api/v1/public-posts/{id}/bake": { post: { summary: "Bake a post: `{ use_ai? }` — AI via the editable prompt or the deterministic Markdown→HTML bake; sanitised and stored as draft (live posts update immediately)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], requestBody: jsonBody({ type: "object", properties: { use_ai: { type: "boolean" } } }), responses: { "200": { description: "{ ok, id, source: 'ai'|'gfm', model, removed, baked_at, bytes }" }, "404": { description: "ERR|page_not_found" } } } },
      "/api/v1/public-posts/{id}/preview": { get: { summary: "The post as it would be served right now (human session; private, no-store, noindex)", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "text/html preview" }, "404": { description: "ERR|page_not_found" } } } },
      "/api/v1/public-posts/by-memo/{memoId}": { get: { summary: "Public blog status for a memo (human session): { ok, published, post }", parameters: [{ name: "memoId", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Status" } } } },
      "/api/v1/push/key": { get: { summary: "The VAPID public key for browser push subscriptions ({ ok, key, enabled })", responses: { "200": { description: "Key" } } } },
      "/api/v1/push/test": { post: { summary: "Send a test push notification to this credential's subscriptions", responses: { "200": { description: "Delivery result" }, "503": { description: "ERR|push_not_configured" } } } },
      "/api/v1/proxy/image": {
        get: {
          summary: "Same-origin image proxy for external https images (SSRF-checked, https only, image/* only, 1.5 MiB cap, redirects followed up to 3)",
          parameters: [{ name: "url", in: "query", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Image bytes" }, "400": { description: "ERR|invalid_url" }, "403": { description: "ERR|blocked_target" }, "413": { description: "ERR|image_too_large" }, "415": { description: "ERR|not_an_image" }, "502": { description: "ERR|upstream_failed" } },
        },
      },
    };
    for (const [path, ops] of Object.entries(extraPaths)) {
      if (!openapi.paths[path]) openapi.paths[path] = ops;
    }
    // Public endpoints opt out of the global bearer requirement, so a generated client does not
    // demand a token for a document anyone may read.
    const publicPaths = [
      "/llms.txt",
      "/api/v1/openapi.json",
      "/api/v1/health",
      "/api/v1/auth/login",
      "/api/v1/public/pages/{token}",
      "/api/v1/proxy/image",
    ];
    for (const publicPath of publicPaths) {
      for (const op of Object.values(openapi.paths[publicPath] ?? {})) {
        if (op && typeof op === "object" && !("security" in op)) op.security = [];
      }
    }
    // operationId for every operation (Hono's plain routes carried none: 0 of 69).
    const opId = (path: string, method: string) =>
      `${method}_${path.replace(/^\/+/, "").replace(/[{}]/g, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`;
    for (const [path, item] of Object.entries(openapi.paths)) {
      if (!item || typeof item !== "object") continue;
      for (const method of ["get", "post", "put", "patch", "delete", "head", "options"]) {
        const op = (item as Record<string, Record<string, unknown>>)[method];
        if (op && typeof op === "object" && typeof op.operationId !== "string") {
          op.operationId = opId(path, method);
        }
      }
    }
    openapi.components = {
      ...(openapi.components ?? {}),
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "Agent token (`bl_...`) or human session token (`bl_h_...`) in `Authorization: Bearer <token>`.",
        },
      },
    };
    openapi.security = [{ bearerAuth: [] }];
    openapi.servers = [{ url: "/", description: "This deployment" }];
    return respondTextWithEtag(c, JSON.stringify(openapi), "application/json; charset=utf-8", {
      cacheControl: "public, max-age=600",
      vary: "Accept-Encoding",
    });
  });
}
