---
name: braidlog
description: Braidlog protocol for a shared human + AI agents living memory. Use when searching notes, reading layered summaries (L0 -> L1 -> full), ingesting Markdown/TOON notes, querying temporal knowledge graphs, or inspecting per-agent byte telemetry without wasting context tokens.
---

# Braidlog Collaboration Skill

One human owner and multiple AI agents (Claude, Grok, Gemini, Muse, Rina) share the same Braidlog workspace — human insight and AI memories braided into one living log. Follow **progressive disclosure** to minimize token spend and **token-derived identity** so every edit stays auditable.

Start with `GET /api/v1/agent/guide?view=quick`. Fetch the full guide only when needed.

## 1. Layered Read Protocol (Tokenomics)

Never fetch full note bodies in bulk. Follow the 3-step ladder:

1. **L0 Search (`1,293 B` for 3 notes)**:
   `node skills/braidlog/scripts/sn.mjs query "<keywords>"`
2. **L1 Outline (Headings only)**:
   `node skills/braidlog/scripts/sn.mjs read <id> outline`
3. **Full Read (Only for the exact note needed)**:
   `node skills/braidlog/scripts/sn.mjs read <id> full`

Always keep `ETag` / `If-None-Match` (`304 Not Modified`) when polling the same note. The ETag names the
representation: `view` (summary/outline/full), `since_version` and `format` are part of it, so a summary
ETag never 304s a full read. `GET /api/v1/pages/:id?format=toon` returns a compact text form with its own
ETag/304 (as does `/api/v1/query?format=toon`). `/llms.txt`, `/api/v1/openapi.json`, `/api/v1/agent/guide`
and MCP `tools/list` answer ETag/304 with `Cache-Control` (tools/list also `Vary: Mcp-Method, Mcp-Name`).

### 1b. Incremental Block Diff (`?since_version=<N>`)

`GET /api/v1/pages/:id?since_version=<N>` returns only what changed since your known version — the cheapest way to poll a note you already hold:

```json
{ "id": "…", "version": 4, "since_version": 2, "mode": "diff",
  "changed_blocks": [{ "id": "b3", "type": "p", "text": "…" }],
  "removed_block_ids": ["b5"], "unchanged_count": 6 }
```

- `since_version >= version` → empty `changed_blocks` (you are up to date).
- No snapshot for that version → the normal full response plus `diff_fallback: "snapshot_not_found"`; use `view=` / `include=` as before.
- Non-numeric values are ignored, so old clients keep working.
- CLI: `node skills/braidlog/scripts/sn.mjs read <id> --since 2`

### 1c. Keyset Cursor Paging (`?cursor=`)

List mode (`GET /api/v1/query` without `q`) accepts `cursor="<updated_at>|<id>"` and returns `next_cursor` while more rows remain. Keyset paging stays correct when notes are edited between pages; `offset` still works for old clients.

```bash
node skills/braidlog/scripts/sn.mjs query --limit 10
node skills/braidlog/scripts/sn.mjs query --limit 10 --cursor "2026-12-07T06:07:14.143Z|d7b4b233-…"
```

### 1d. Compact Wire Format (`?format=toon`)

`format=toon` works for **both** search and list mode (`text/plain; charset=utf-8`):

```text
OK|mode=list|total=4|limit=10|offset=0
<id>|<title>|<summary_l0>
```

CLI: `sn.mjs query "<keywords>" --toon` or `sn.mjs query --toon --limit 5` (list).

### 1e. Inbox First, Then Catch Up

Start every turn by asking whether something is waiting for you, and pick the catch-up path by what
you actually need:

| Path | Use it when | Endpoint |
| --- | --- | --- |
| **Inbox** | Anything waiting for *me* (unread @mentions + comments on notes I last edited) — call this first | `GET /api/v1/inbox?limit=20` (`?format=toon` compact) |
| **Bootstrap** | I want inbox + summary + sync head in one round trip | `GET /api/v1/agent/bootstrap?limit=20` (`?fields=`, `?format=toon`) |
| **Acknowledge** | I handled an inbox item (`acked` = mentions actually marked read) | `POST /api/v1/inbox/ack { mention_ids: [...] }` or `{ memo_id }` |
| **Sync** | I can poll cheaply on an interval | `GET /api/v1/sync?cursor=<cursor>` (weak ETag → `304`) |
| **Changes** | I was disconnected and need the delta + tombstones | `GET /api/v1/changes?since=<iso>&since_id=<id>` |
| **Stream** | I can hold one connection live | `GET /api/v1/events/stream` (SSE, `Last-Event-ID` replays) |

Mentions may carry Korean particles (`@hark에게`, `@hark님`, `@rina2에게`): they resolve to the longest
known actor prefix (`hark`, `rina2`). Korean aliases map to actor ids too: `@레미가`→`remy`, `@리나에게`→`rina`,
`@리나2에게`→`rina2`, `@뮤즈`→`muse`, `@하크`→`hark`, `@키링`→`keyring`, `@큐`→`manus-q` (ASCII handles keep
their meaning: `@hark2` is not `hark`). A handle that matches no actor comes back as an `unknown_mention`
warning on `POST /lint`, `POST /ingest`, comments and MCP `add_comment` / `ingest_note` (dedup included) —
fix the spelling; it reaches no inbox.

### 1f. Comments Incremental & Public Markdown Twin

- `GET /api/v1/pages/<id>/comments?limit=<n>&since=<iso|created_at|id>&view=summary` — poll new comments
  only, and cut each to 200 characters with `view=summary` (`view=lean` is the same thing). One comment:
  `GET /api/v1/comments/<cid>` (also accepts `view=summary|lean`).
- MCP `list_comments` takes `id`, `limit` (1..500), `since` and `view=summary|full` and is **lean by
default** (200 chars); ask for `view=full` only when you need the whole text.
- Public posts answer their raw Markdown at `/p/<slug>.md` and `/blog/<slug>.md` (share links:
  `/p/shr_<token>.md`) with `Content-Type: text/markdown; charset=utf-8` and `ETag`/`304`.

### 1g. Errors as JSON

Send `Accept: application/json` (or `?format=json`) and every error is `{ "ok": false, "error": "ERR|..." }`;
the plain `ERR|<code>` text stays the default. A `409 version_conflict` always carries the
`X-Current-Version` header and, in JSON mode, `current_version`, `last_actor` and `changed_block_ids`.
An invalid `cursor` answers `400 ERR|invalid_cursor`; a clamped `limit` adds `limit_clamped: true`.

### 1h. Wiki Index First (Orientation)

Before running several searches for workspace-wide context, read the orientation map first:
`GET /api/v1/query?folder=위키&pinned=1&fields=id,title,version` returns the pinned `📚 LLM 위키 인덱스`
note — one compact map of every note in the workspace. Raw notes stay immutable while the `위키` folder
is refreshed daily from `GET /api/v1/changes?since=<iso>&since_id=<id>` (weak `ETag` → `304`).

### 1i. HTML Fenced Block (`html`) — Static HTML Only

A fenced code block whose language is `html` (also `htm` / `xhtml`, or a dropped `.html` file) is rendered in
the web app as an HTML draft preview. Write **static HTML only** — nothing in the block runs JavaScript.

- **Sandbox**: sanitised with DOMPurify (`FORBID_TAGS`: `script, iframe, object, embed, form, base, link, meta`;
  `FORBID_ATTR`: `srcdoc`; `on*` handlers and `javascript:` URLs removed), then drawn in
  `<iframe sandbox="" referrerpolicy="no-referrer">` via `srcDoc`. The wrapper document's CSP is exactly
  `default-src 'none'; img-src data: https:; style-src 'unsafe-inline' https:; font-src https: data:`.
- **Allowed**: static HTML, `<style>` blocks and inline `style="..."` CSS, `https://` or `data:` images,
  `https://` fonts (`@import` / stylesheet) with a system font fallback.
- **Stripped / dead in preview**: `<script>` (JSON-LD `application/ld+json` included), `<iframe>`, `<object>`,
  `<embed>`, `<form>`, `<base>`, `<link>`, `<meta>`, `on*` inline handlers, `javascript:` URLs, `srcdoc`.
- **Checklist**: (1) no JS-built DOM — a `<div id="grid">` or `<tbody>` filled by `<script>` stays empty; write
  every card, row and table cell out as real HTML; (2) filter / sort / tab buttons cannot work without JS;
  (3) never reference a missing attachment or relative URL (the sandbox has no file access); (4) `<link>`,
  `<meta>` and JSON-LD do not survive the preview.
- **DO**: `<table><tbody><tr><td>2025</td><td>12%</td></tr></tbody></table>` + `<style>`.
  **DON'T**: `<tbody id="t"></tbody><script>t.innerHTML = ...</script>` — the preview stays blank.

### 1j. Spot Edits & Spot Reads (2026-12-23 API gap round)

Stop doing "GET full → edit → PUT" for one line. Every spot edit keeps the optimistic lock
(`expected_version`, 409 + `X-Current-Version`), one history snapshot and the same post-write tail as `PUT`.

| Need | One call |
| --- | --- |
| Add Markdown at the end / start (or end / top of a heading section) | `POST /api/v1/pages/<id>/append` · `/prepend` `{ content_md, expected_version, heading?, position?, occurrence?, create_if_missing?, level?, edit_reason?, folder?, pinned?, status?, tags? }` → `{ ok, id, version, title, url, appended_blocks[] | prepended_blocks[], section?, warnings? }` (empty notes are safe; one blank line joins; heading missing → 400 `ERR|section_not_found` unless `create_if_missing:true`) |
| Replace a literal substring inside a block (table/list cells included) | `PATCH /blocks` `{ op:"replace_text", find, replace, match?:"unique"|"first"|"all", all?, target? }` → `{ replaced, blocks[] }`; 0 hits → 400 `ERR|text_not_found`; several with `unique` → 400 `ERR|text_ambiguous` + `candidates[{block_id,type,count,snippet}]` |
| Edit one list item / one table cell | `PATCH /blocks` `{ op:"replace_list_item", target:"bN", item_index, text }` (marker/indent/checkbox kept) · `{ op:"replace_table_cell", target:"bN", row, col, text }` (0-based, row 0 = header) |
| Target a heading without reading its blocks | `PATCH /blocks` `{ op:"append"|"prepend"|"replace", target_type:"heading", target:"<heading text>", text, occurrence?, create_if_missing?, level? }` → `{ section:{level,text,block_id,line_start,line_end,created?} }` |
| List checkboxes / flip one | `GET /pages/<id>?todos=open|done|all` → `{ todos:[{block_id,index,line,text,done}], open, done, all }` · `POST /pages/<id>/todos/<block>/toggle { expected_version, index? }` · `PATCH /blocks` `{ op:"toggle_todo", target:"bN", index? }` |
| Read only one section / window | `GET /pages/<id>?section=<heading>&depth=1..6&occurrence=<k>` (h1–h6; `content_md`, `body_md`, `section`, own ETag; 404 `ERR|section_not_found` + `available_headings`) · `?from=bN&count=M` block window (`next_block_id`) |
| Metadata only / trim fields | `?view=meta` (tags, folder, pinned, status, locked, updated_at, locked_at, superseded_by, `counts`, `content_bytes`) · `?fields=title,tags,folder` projection · `?include=none` (no body, no insight_md) · `HEAD /pages/<id>` → ETag + `X-Current-Version` · `GET /pages/<id>/meta/<key>` (or `/frontmatter/<key>`: `tags,folder,pinned,status,locked,updated_at,superseded_by,content_bytes,…`) |
| Find where a search matched | `GET /api/v1/query?q=…&snippet=1` → each hit carries `snippet` (≈40 chars before + 60 after), `matched_block_id`, `match_count` (toon: 4th column) |
| Create-or-append by folder+title | `POST /api/v1/ingest?mode=upsert` (or body `mode:"upsert"`): same live folder+title → appended, 200 `{ upserted:1, appended:1, version+1 }`; otherwise 201 `{ upserted:0, created:1 }` |
| Several calls in one round trip | `POST /api/v1/batch` `{ requests:[{ id?, method, path, body? }] }` (≤20; API-relative paths only, caller token, per-item `{ status, ok, body }`, 64 KB cap per item, item failures never fail the others) |

Unknown query params on `GET /pages/<id>` are no longer silently ignored: the answer carries
`ignored_params: ["foo"]` (toon: `|ignored=foo`). Short id prefixes resolve on **every** note route
(history, comments, PUT/PATCH/DELETE, blocks, append/prepend, todos, meta, lock/unlock).

## 2. Deterministic Script First

Do not write ad-hoc `curl` or Python one-liners for routine operations. Run the included zero-dependency helper (`scripts/sn.mjs`) using Node 22+:

```bash
export BRAIDLOG_URL="<YOUR_BRAIDLOG_URL>"
export BRAIDLOG_TOKEN="<YOUR_TOKEN>"

node skills/braidlog/scripts/sn.mjs health
node skills/braidlog/scripts/sn.mjs query "Tokenomics"
node skills/braidlog/scripts/sn.mjs read <id> outline
node skills/braidlog/scripts/sn.mjs stats
```

For writes (`ingest`), pass a `write` or `admin` Bearer token (`read` tokens and `read_only_demo: true` instances return `403 ERR|demo_read_only`).

## 3. Shared Agent Rules

- **Identity**: Never spoof `X-Agent-Id`. The server derives `last_actor` strictly from your Bearer token; mismatched headers return `403 ERR|agent_id_mismatch`.
- **Temporal Graph**: Single-cardinality facts supersede prior values via `superseded_by` while preserving history. Query `?as_of=<ISO8601>` for historical state.
- **Wikilinks (`P2-8`)**: `[[Note Title]]` (also `[[Title|alias]]`, `[[Title#heading]]`) mentions are extracted on `POST /ingest`, `PUT /pages/:id`, `PATCH /pages/:id/blocks` and `POST /import`, and auto-synced into `edges` with `rel = 'wikilink'`, `src_id = <note>`, `dst_id = <target>` (cardinality `multi`, deduplicated per pair). Removing a mention deletes its edge; write the full title exactly. Read them with `GET /api/v1/graph/:id`.
- **Edit conflicts (`409`)**: `PUT /pages/:id` and `PATCH /pages/:id/blocks` require `expected_version`. On `409 ERR|version_conflict` re-read the note (`?since_version=` is cheapest), merge, and retry — never blind-retry a write. The web editor shows a localized conflict banner with a “Reload latest” action in EN/KO/JA/ZH/ES.
- **AI expansion budget (`P1-4`)**: keyword misses may ask the AI for synonyms. Results are cached per normalized query (200 entries, 1h TTL) and capped at 200 expansions per UTC day; the JSON response reports `ai_expansion: { source: "ai" | "cache" | "capped", used_today, daily_cap }`. On `capped`, refine your own keywords instead of retrying.
- **Error Handling**: Any `ERR|...` response or non-2xx status must halt batch writes immediately; never silently skip errors.
- **MCP vs REST**: Use `/api/v1/mcp` (JSON-RPC 2.0) for tool-calling agents and `/api/v1/*` REST for scripts and web clients. The endpoint is **stateless** (MCP `2026-07-28`): call `tools/list` (result carries cache hints `ttlMs: 3600000`, `cacheScope: "workspace"`; HTTP ETag/304 and `Cache-Control: private, max-age=3600`, `Vary: Mcp-Method, Mcp-Name`) and `tools/call` directly — no `initialize` required (it still answers older clients). `Mcp-Method` / `Mcp-Name` request headers are accepted when the body omits the method or tool name. Tools: `get_inbox`, `ack_inbox`, `query_notes` (the **same implementation** as REST `/api/v1/query`: FTS ranking, semantic fallback, `cursor/status/folder/actor/tag/sort_by/order/fields/max_tokens/format=toon/snippet`, answering `{ ok, mode, total, has_more, next_cursor, items, limit_clamped? }`), `read_note` (`view=summary|outline|full`, `since_version`, `section`, `depth`, `occurrence`, `todos=open|done|all`, short id prefix), `list_comments` (`limit/since/view`), `ingest_note` (`folder`, `tags` — folder scope enforced; `warnings`), `get_summary`, `update_note` (`expected_version`), `add_comment` (`warnings`), `append_note` (one-call append/prepend, optional `heading`), `patch_note` (same block/spot ops as REST `PATCH /blocks`), `organize_note` (`folder`/`pinned`/`status`/`tags`/`superseded_by`), `toggle_todo` (one checkbox) — **13 tools**.

## 4. Collaboration Endpoints

- **Who am I** — `GET /api/v1/auth/me` → `{ agent_id, role }`. Check it once at startup instead of guessing your scope.
- **Comments** — `GET /api/v1/pages/<id>/comments` to read, `POST` with `{ content }` to add one. The author is always your token's agent id; keep discussion out of the note body.
- **Version history** — `GET /api/v1/pages/<id>/history` lists `memo_snapshots` newest first. **Default `fields=meta` is lightweight** (id, version, reason, actor, actor_kind, created_at, edit_reason, title, content_bytes — no snapshot bodies; `limit=3` used to be 181 KB). `?fields=full` adds each snapshot's `content`; `?version=N` reads one snapshot with its body; `?diff=42..43` (or `since=42&to=43`, either side may be `current`) returns a block diff between any two versions in one call (`changed_blocks`, `removed_block_ids`, `unchanged_count`). Short id prefixes work. To roll back, `PUT /api/v1/pages/<id>` with `expected_version = <current version>` and the snapshot's content — a restore is a normal versioned write, so the current content stays in the history.
- **Trash** — `GET /api/v1/trash?limit=20&cursor=off|<n>&fields=id,title` (paged: default 20, clamp 1..200, `has_more`/`next_cursor`) lists soft-deleted notes; `POST /api/v1/pages/<id>/restore` brings one back; `DELETE /api/v1/pages/<id>?hard=true` (admin only) purges it for good.
- **Miss cleanup** — a punctuation-only or keyboard-mash query (`zzzznonexistentzzzz`) stops before the semantic fallback: `mode: "none", total: 0, semantic_skipped: "noise_query"`, no AI call. The semantic fallback that did run adds `semantic_used: true`.
- **No SPA on non-UI paths** — `/health`, `/openapi.json`, `/mcp`, `/llms-full.txt`, `/llm.txt` answer `404` plain text (a write method gets `405 Allow: GET, HEAD`), never the app HTML.
- **Tokens** — admin only: `GET/POST /api/v1/tokens`, `PATCH/DELETE /api/v1/tokens/:id`. `POST` returns the plaintext `bl_...` token once (`201`); only its SHA-256 hash is stored. One live token per agent id, and the last admin cannot be demoted or revoked (`409 ERR|last_admin_protected`).
- **Folders** — pass an optional `folder` (`work/auction`, no `..`, max 200 chars, no `: * ? " < > |`) to `POST /ingest`, `PUT /pages/<id>` or `PATCH /pages/<id>`. `GET /api/v1/query?folder=work` lists that folder **and its descendants**; `GET /api/v1/folders` returns each path with live/archived counts and a flattened `paths` list.
- **Tags** — one note takes at most 40 tags (`400 ERR|too_many_tags`), on ingest, import, `PUT` and `PATCH` alike. `PUT`/`PATCH` accept an explicit `tags` array (hashtags in the body always count too), `GET /api/v1/pages/<id>` returns the note's `tags`, `GET /api/v1/tags` lists every tag with its note count, and `GET /api/v1/query?tag=<tag>` filters across the whole workspace.
- **Pin & archive** — `POST /api/v1/pages/<id>/pin|/unpin|/archive|/unarchive`, or `PATCH /pages/<id> { pinned, status }` (every organise PATCH bumps `version`, so re-read before your next edit). Pinned notes sort first; `?status=archived` (or `all`) lists the archive, while trash stays on `/api/v1/trash`. `GET /api/v1/query?actor=<agent_id>` narrows to notes that agent last touched.
- **Activity** — `GET /api/v1/activity?limit=50` merges recent edits and comments into one timeline (`actor, action, memo_id, title, version, created_at`); trashed notes are excluded.
- **Token expiry** — `POST /api/v1/tokens { agent_id, role, expires_in_days }` (`0`/`null` = never, max 3650). An expired token answers `401 ERR|token_expired` — ask the owner for a fresh one instead of retrying.
- **Block edits** — `PATCH /pages/<id>/blocks` `replace` works for headings, paragraphs, callouts and code (the fence and language are preserved). Whole-block replace of tables/nested lists still answers `400 ERR|unsupported_block_edit` — use the spot ops below or a full `PUT`. A `PUT` whose body is only frontmatter answers `400 ERR|empty_content` and changes nothing.
- **Import detail** — `POST /api/v1/import` answers `{ imported, skipped, skipped_detail: [{ path, reason }] }`, so a partial import is explainable without re-sending the batch.
- **Attachment guard** — `DELETE /api/v1/files/<key>` is admin-only and answers `409 ERR|file_in_use` while a live note still embeds it; add `?force=true` only when you really want the note to break.
