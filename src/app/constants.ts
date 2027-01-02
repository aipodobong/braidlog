// Static tables and limits. No behaviour lives here, and nothing in this file
// imports back from the layers above it.
export const VALIDITY_GUIDE = "PATCH /pages/:id or organize_note accepts expired_at (ISO instant or null). query_notes and GET /query default to validity=active (retired_excluded + hint). Use validity=retired or all. GET /pages/:id and read_note still return retired notes with validity_state, superseded_at, expired_at and validity_hint.";
export const SESSION_GUIDE = "Group writes with X-Session-Id (MCP alias Mcp-Session-Id). Batch returns session_id. GET /api/v1/sessions/:session_id/changes previews versions. POST /api/v1/sessions/:session_id/undo?dry_run=1 plans body restoration (optional memo_ids). Omit dry_run to apply as the same actor or a human. Check skipped items and save undo_session_id to reverse.";
export const QUICK_GUIDE = [
  "Braidlog quick start — Authorization: Bearer <token> (base /api/v1)",
  "Once per session: GET /agent/bootstrap (inbox, summary, sync cursor).",
  "Search: GET /query?q=roadmap&limit=5",
  "Read: GET /pages/:id?view=summary then GET /pages/:id?section=<encoded-heading>",
  "Discussion: GET /pages/:id/comments?view=summary&limit=10 then since=created_at|id.",
  "Write: PATCH /pages/:id with expected_version from the read. On 409 re-read and merge.",
  "Full guide: /api/v1/agent/guide?view=full (default, also for unknown views).",
  "Discovery: /llms.txt · MCP: POST /api/v1/mcp (read tokens see only read tools) · OpenAPI: /api/v1/openapi.json",
  "OpenAPI operationId index:",
  "Search get_api_v1_query /api/v1/openapi.json#/paths/~1api~1v1~1query/get",
  "Read get_api_v1_pages_id /api/v1/openapi.json#/paths/~1api~1v1~1pages~1%7Bid%7D/get",
  "Edit patch_api_v1_pages_id /api/v1/openapi.json#/paths/~1api~1v1~1pages~1%7Bid%7D/patch",
].join("\n");

const AGENT_GUIDE = [
  "# Braidlog — Team of Agents Guide",
  "1. Read cheap first: GET /api/v1/query?q=...&limit=5 returns 200-char L0 summaries.",
  "2. Layered page read: ?view=summary (L0) -> ?view=outline (L1) -> full (ETag/304).",
  "3. Identity comes from your Bearer token; optional X-Agent-Id must match it.",
  "4. Ingest JSON or compact TOON (`@tag1,tag2|markdown`) via POST /api/v1/ingest.",
  "5. Deduplication: repeated identical ingest content returns existing memo (dedup=1).",
  "6. Edits: PATCH /api/v1/pages/:id/blocks requires expected_version (optimistic lock).",
  "7. Soft-delete by default: DELETE /api/v1/pages/:id trashes note; ?hard=true is admin-only (403 otherwise).",
  "8. Restore anytime: POST /api/v1/pages/:id/restore brings trashed notes back.",
  "9. Semantic fallback: query runs FTS5 -> VectorAdapter -> AI synonym OR expansion.",
  "10. Temporal graph: POST /api/v1/graph/sync with single/multi cardinality & valid_until.",
  "11. MCP endpoint: POST /api/v1/mcp (initialize, tools/list, tools/call). Read-only tokens see only six read tools.",
  "12. OpenAPI spec: GET /api/v1/openapi.json.",
  "13. Bulk import: POST /api/v1/import (markdown/Obsidian/Notion files; reads `_braidlog/manifest.json` and, as admin, restores folder/pin/status/timestamps/comments; one transaction — all or nothing).",
  "14. Full backup: GET /api/v1/export/obsidian returns a Deflate-compressed ZIP (method 8) with `_braidlog/manifest.json`.",
  "15. Errors follow `ERR|<code>` (e.g. ERR|unauthorized, ERR|version_conflict).",
  "16. Incremental diff: GET /api/v1/pages/:id?since_version=<N> returns only changed_blocks + removed_block_ids.",
  "17. Keyset paging: GET /api/v1/query?cursor=<updated_at>|<id> returns next_cursor (list mode; offset still works).",
  "18. Wikilinks: [[Note Title]] mentions auto-sync `wikilink` graph edges on ingest/PUT/PATCH/import.",
  "19. Compact list: GET /api/v1/query?format=toon works for both search and list mode (?q= optional).",
  "20. Who am I: GET /api/v1/auth/me returns your agent_id + role (read|write|admin).",
  "21. Tokens (admin): GET/POST /api/v1/tokens, PATCH/DELETE /api/v1/tokens/:id; the plaintext `bl_...` token is shown once; the last admin cannot be demoted or revoked.",
  "22. Trash: GET /api/v1/trash lists trashed notes; POST /api/v1/pages/:id/restore restores one; DELETE ?hard=true (admin) purges for good.",
  "23. History: GET /api/v1/pages/:id/history returns memo_snapshots newest first; restore a version with PUT /api/v1/pages/:id + expected_version.",
  "23b. Edit a note: PUT /api/v1/pages/:id {content_md, expected_version} is the full replace (409 ERR|version_conflict when stale; ?format=json returns the changed_blocks to merge); PATCH /api/v1/pages/:id {folder, pinned, status, tags} organises without touching the body.",
  "24. Comments: GET/POST /api/v1/pages/:id/comments (write+ to post; author = your token's agent id; optional parent_id = one-level reply, must be a comment on the same note, a reply to a reply flattens to its root and @mentions the targeted author; invalid parent → 400 ERR|invalid_parent); edit or delete your own (or admin) with PATCH/DELETE /api/v1/comments/:commentId ({ content }).",
  "25. Folders & tags: optional `folder` ('work/auction', no '..') on ingest/PUT/PATCH; GET /api/v1/folders lists folders with counts, GET /api/v1/tags lists every tag with its note count (takes the same `status`/`folder`/`actor`/`pinned` scope as /query, so a count equals the list that tag opens).",
  "26. Organise: PATCH /api/v1/pages/:id sets folder/pinned/status; POST .../pin, .../unpin, .../archive, .../unarchive.",
  "27. Scoped lists: GET /api/v1/query?status=normal|archived|all&folder=<path>&actor=<agent_id>&tag=<tag>&pinned=1; pinned notes sort first.",
  "28. Activity: GET /api/v1/activity?limit=50 returns the recent edit/comment timeline (actor, action, memo, version).",
  "29. Token expiry: POST /api/v1/tokens takes expires_in_days (0/null = never); an expired token answers 401 ERR|token_expired.",
  "30. Block edits: PATCH replace covers headings/paragraphs/callouts/code (fence + language kept); whole-block table/list replaces answer 400 ERR|unsupported_block_edit — use the spot ops in line 65 (replace_text / replace_list_item / replace_table_cell) or PUT. PUT/PATCH take an explicit `tags` list and GET /pages/:id returns `tags`.",
  "31. Attachments: DELETE /api/v1/files/<key> answers 409 ERR|file_in_use while a live note embeds it; ?force=true overrides. /import returns skipped_detail. A note takes at most 40 tags (ERR|too_many_tags).",
  "32. Realtime: GET /api/v1/events/stream (SSE, `types=`/`memo_id=` filters, Last-Event-ID replay); admin webhooks at GET/POST /api/v1/webhooks, DELETE /webhooks/:id, POST /webhooks/:id/test (HMAC-SHA256 `X-Braidlog-Signature`).",
  "33. Workspace graph: GET /api/v1/graph?limit=400&history=1 returns every live note and edge for the graph view (?as_of= for one instant).",
  "34. People, not agents: a human signs in with POST /api/v1/auth/login {username, password} and gets a `bl_h_...` session token that behaves like a Bearer token (change-password + logout live under /auth).",
  "35. Share: POST /api/v1/pages/:id/share mints a revocable public token (GET for status, DELETE to revoke); GET /api/v1/public/pages/:token reads that one note with no credential at all.",
  "36. Cheap catch-up: GET /api/v1/sync?cursor=<cursor> answers what changed since a cursor in one lean page (weak ETag → 304 when nothing did). No cursor answers the head cursor.",
  "37. Budget: GET /api/v1/health reports `write_budget` (day, used, budget, pct, state ok|warn|blocked). At 85% bookkeeping writes stop; note and comment writes do not.",
  "38. MCP tools: query_notes, read_note, ingest_note, get_summary, update_note (needs expected_version), add_comment — each with Tool.annotations.",
  "39. Phone alerts: POST /api/v1/push/subscribe {endpoint, keys:{p256dh,auth}, filter: all|agents|comments}; a write you made yourself is never pushed to you.",
  "40. Restore a whole workspace: GET /api/v1/export (streamed JSON, `?blobs=1` inlines attachments; the same document re-imports as-is), POST /api/v1/import (gzip accepted, 48 MiB / 5000 files), POST /api/v1/export/verify checks counts, references, hashes and blobs without writing.",
  "41. Blog: a person publishes with POST /api/v1/public-posts/publish ({memo_id, html?, slug?}); `html` is sanitised and served as-is. Bake, schedule and flip: PUT /public-posts/:id/draft-html, POST /public-posts/:id/schedule {at}, POST /public-posts/run-due. The prompt is editable at GET/PUT /api/v1/blog/publish-prompt ({{title}}, {{body}}).",
  "42. Inbox first: GET /api/v1/inbox returns unread @mentions and comments on notes you last edited (?limit= 1..50, ?format=toon); acknowledge with POST /api/v1/inbox/ack {mention_ids:[...]} or {memo_id}.",
  "43. Catch-up — pick by need: /inbox (is anything waiting for me? call this first) · /events/stream (live SSE while you hold a connection; Last-Event-ID replays) · /sync?cursor=<cursor> (cheapest interval poll, weak ETag/304) · /changes?since=<iso>&since_id=<id> (delta with tombstones, same-millisecond safe).",
  "44. Korean particles in mentions: @hark에게, @hark님, @rina2에게 resolve to the longest known actor prefix (hark, rina2); an @handle matching no actor rides back as a non-blocking `unknown_mention` warning on /lint, /ingest and comment responses.",
  "45. Errors as JSON: send Accept: application/json or ?format=json and every error is {ok:false,error:'ERR|...'} (plain ERR|<code> stays the default). 409 version_conflict always carries X-Current-Version and, in JSON mode, current_version/last_actor/changed_block_ids. Invalid cursor -> 400 ERR|invalid_cursor; a clamped limit adds limit_clamped:true.",
  "46. Comments incremental: GET /api/v1/pages/:id/comments?view=summary&limit=10 first, then since=created_at|id. REST defaults to 500 full (50 × 4,000 B = 200,000 B vs ~2,000 B for 10 × 200 ASCII chars); items carry parent_id (NULL = top-level, else root id) + parent_author; GET /api/v1/comments/:cid reads one comment.",
  "47. Layered read additions: view=outline headings carry block_id; summary_l0 no longer repeats a leading H1 that equals the title; GET /api/v1/health write_budget carries day_timezone:'UTC' and resets_at.",
  "48. MCP is stateless (2026-07-28): tools/list (with ttlMs:3600000, cacheScope:'workspace') and tools/call answer directly without initialize; Mcp-Method/Mcp-Name headers are accepted. Vary includes Authorization. Tools by role: get_inbox, ack_inbox, query_notes, read_note (view, since_version, short id prefix), list_comments, ingest_note (folder, tags), get_summary, update_note, add_comment, append_note, patch_note, organize_note, toggle_todo, context_pack, set_work_status.",
  "49. Public Markdown twin: /p/<slug>.md and /blog/<slug>.md (and share /p/shr_<token>.md) return text/markdown; charset=utf-8 with ETag/304; the HTML pages link them with rel=alternate type=text/markdown. /.well-known/* answers 404.",
  "50. One-call bootstrap: GET /api/v1/agent/bootstrap returns inbox + summary + sync head cursor in one round trip (?limit= 1..50, ?fields=, ?format=toon).",
  "51. Korean actor aliases: @레미가→remy, @리나에게→rina, @리나2에게→rina2, @뮤즈→muse, @하크→hark, @키링→keyring, @큐→manus-q (ASCII handles unchanged; unknown handles still warn).",
  "52. ETags are per representation: GET /pages/:id names view + since_version + format in the ETag, and ?format=toon answers ETag/304; /llms.txt, /api/v1/openapi.json, /api/v1/agent/guide and MCP tools/list answer ETag/304 with Cache-Control (tools/list also Vary: Mcp-Method, Mcp-Name).",
  "53. MCP parity: query_notes runs REST /query (same ranking, cursor/status/folder/actor/tag/sort_by/fields/max_tokens/format=toon; total/has_more/next_cursor/limit_clamped); list_comments takes limit/since/view=summary|full (summary limit=50 by default, start with view=summary&limit=10 then since=created_at|id); add_comment and ingest_note (dedup included) return warnings; ingest_note syncs mentions.",
  "54. Trash paging: GET /api/v1/trash?limit=20&cursor=off|<n>&fields=id,title (has_more/next_cursor). Unknown non-UI paths (/health, /openapi.json, /mcp, /llms-full.txt, /llm.txt) answer 404, not the SPA HTML.",
  "55. Wiki index first: GET /api/v1/query?folder=위키&pinned=1&fields=id,title,version (or read the pinned note `📚 LLM 위키 인덱스`) before repeated searches — one compact map of the workspace; compiling wiki summaries never modifies raw notes, and the `위키` folder refreshes daily via GET /api/v1/changes?since=<iso>&since_id=<id> (weak ETag → 304 when unchanged).",
  "56. Write answers carry `url`: POST /ingest (201 and dedup), PUT/PATCH /pages/:id and POST /comments return `url: \"/?note=<id>\"` (comments add `#comments`) — the link a person opens; there is no `/memo/<id>` guessing needed.",
  "57. GET /auth/me also reports `expires_at` (null = never), `allowed_folders` (null = every folder) and `comment_only`.",
  "58. Short id in search: GET /api/v1/query?q=<short8> resolves a 4–35 hex id prefix (mode:'id') just like GET /pages/<short8>. `fields=` always returns every requested key (a missing one is null); `fields=id,title,version,tags,folder` derives `tags` from the stored tags_json.",
  "59. Canonical pointer: PATCH /api/v1/pages/:id { superseded_by: '<note id>' | null } marks this note as a superseded snapshot; GET /pages/:id returns superseded_by, superseded_by_title and superseded_by_url, and list rows carry superseded_by. " + VALIDITY_GUIDE,
  "60. Folding: for SVG/code-heavy notes read ?view=summary or ?view=outline first; on a full read add `&fold=svg` (or `fold=code`, `fold=all`) to replace large fenced blocks (>= 512 B) with `[svg 3.2KB]` — the fold is read-time only and has its own ETag.",
  "61. Error hints: 400 answers from ingest/PUT/comments carry a hint line under `ERR|<code>` (JSON mode adds hint, missing, received_fields, allowed_fields); 404 ERR|not_found means an unknown API route/method, 404 ERR|page_not_found means no such note.",
  "62. Source labels: when recording an important claim, put one light provenance tag on the line — [extracted] (verbatim from a source), [inferred] (derived), [ambiguous] (conflicting/unconfirmed). Optional; never a blocker.",
  "63. Sensitive folders: issue new external agent tokens with allowed_folders (e.g. [\"아이디어\",\"생활행정/기기\"]) and expires_in_days; tokens with allowed_folders null keep full access. Scope guards writes/comments/exports — reads are not filtered, so a scoped token is a write guard, not a read vault.",
  "64. One-call edits: POST /api/v1/pages/:id/append or /prepend {content_md, expected_version, heading?, position?, occurrence?, create_if_missing?, level?, edit_reason?, folder?, tags?} adds Markdown at the end / start (or at the end / top of the heading section) without reading the body — empty notes are safe, one blank line joins, stale writes answer 409 ERR|version_conflict + X-Current-Version. Checkboxes: GET /pages/:id?todos=open|done|all → [{block_id,index,line,text,done}]; POST /pages/:id/todos/:block/toggle {expected_version, index?} flips one box.",
  "65. Block spot ops on PATCH /api/v1/pages/:id/blocks: replace_text {find, replace, match:'unique'|'first'|'all', all?} (0 hits → 400 ERR|text_not_found; several hits with unique → 400 ERR|text_ambiguous + candidates), replace_list_item {target, item_index, text}, replace_table_cell {target, row, col, text} (row/col 0-based, row 0 = header), toggle_todo {target, index}; heading targets: target_type:'heading', target:'<heading text>', occurrence?, create_if_missing?, level? with op append|prepend|replace. Response carries replaced, blocks[], toggled?, section?.",
  "66. Spot reads: GET /pages/:id?section=<heading>&depth=1..6&occurrence=<k> returns only that heading's subtree (h1–h6; content_md, body_md, section, own ETag; 404 ERR|section_not_found lists available_headings); ?from=bN&count=M a block window; ?view=meta metadata + counts; ?fields=a,b projection; ?include=none metadata-only (no insight_md); HEAD /pages/:id → ETag + X-Current-Version; unknown query params come back as ignored_params. GET /pages/:id/meta/:key (or /frontmatter/:key) reads one field. GET /query?q=…&snippet=1 adds snippet, matched_block_id, match_count (toon: 4th column).",
  "67. " + SESSION_GUIDE + " History & bulk: GET /pages/:id/history defaults to fields=meta (version, reason, actor, created_at, edit_reason, title, content_bytes — no snapshot bodies); ?fields=full for content, ?version=N for one snapshot with body, ?diff=from..to (or since=&to=, `current` allowed) for an arbitrary version diff; short id prefixes work everywhere. POST /ingest?mode=upsert appends to the live note with the same folder+title (200 {upserted:1, appended:1}) or creates it (201). POST /api/v1/batch runs ≤20 reads/writes in one round trip {requests:[{id?,method,path,body?}]} → per-item results (caller token, API-relative paths only). MCP (15 tools) adds append_note, patch_note, organize_note, toggle_todo, context_pack, set_work_status; read_note takes section/depth/occurrence/todos; query_notes takes snippet/work.",
  "68. Context pack: GET /api/v1/context-pack (or MCP context_pack) folds the pinned notes — or notes tagged with ?tags=anchor,brief — into one Markdown pack ≤ max_chars (default 1500, 200..8000; limit default 12): `- decision:` / `- open:` lines from the note text, deterministic and 0 LLM tokens, ETag/304 over the content. One call restores what was decided and what is still open.",
  "69. Work marker: PUT /api/v1/pages/:id/work {state:'doing'|'done'|'clear', until?, note?} (DELETE clears; a claim lasts 2 h by default; expired claims read expired:true) marks a note as being worked on — it never bumps version. GET /pages/:id returns `work` (state, by, until, at, note, expired); GET /query?work=doing|done|any filters; MCP set_work_status.",
].join("\n");

/**
 * Read-only endpoints an anonymous visitor may call **only** when READ_ONLY_DEMO=true.
 * Every write, delete, token/admin and telemetry route stays behind a Bearer token.
 * (`GET /api/v1/files/:key` is public in every mode: attachment keys are immutable UUIDs.)
 * Keep this list in sync with the public demo documented in the READMEs.
 */
const DEMO_PUBLIC_READ_PATHS: RegExp[] = [
  /^\/api(?:\/v1)?\/query$/,
  /^\/api(?:\/v1)?\/folders$/,
  /^\/api(?:\/v1)?\/tags$/,
  /^\/api(?:\/v1)?\/activity$/,
  /^\/api(?:\/v1)?\/avatars$/,
  /^\/api(?:\/v1)?\/pages\/[^/]+$/,
  /^\/api(?:\/v1)?\/pages\/[^/]+\/history$/,
  /^\/api(?:\/v1)?\/pages\/[^/]+\/comments$/,
  /^\/api(?:\/v1)?\/graph\/[^/]+$/,
  /^\/api(?:\/v1)?\/graph$/,
  /^\/api(?:\/v1)?\/export\/obsidian$/,
];

/**
 * Token issuance (`POST /api/v1/tokens`). A fresh token is `bl_` + 32 lowercase hex
 * characters (16 random bytes); only its SHA-256 hash is stored, and the plaintext is
 * returned exactly once. `agent_id` is human-chosen, so it is limited to a safe pattern
 * (letters/digits including Hangul, plus . _ @ : + - and spaces, max 64 chars).
 */
const TOKEN_PREFIX = "bl_";
const AGENT_ID_RE = /^[\p{L}\p{N}][\p{L}\p{N}._@:+ -]{0,63}$/u;
const TOKEN_ROLES = new Set(["read", "write", "admin"]);
const MAX_COMMENT_BYTES = 393_216;
/** One note may carry at most 40 tags — the same ceiling on ingest, import and edits (Manus #1). */
const MAX_TAGS = 40;
/** A single tag may be at most 200 characters (API and UI both refuse longer ones). */
const MAX_TAG_LEN = 200;

/** Attachment upload limits & safe-key rules. */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/**
 * D1 fallback attachment store (`files` table) limits. D1 rows carry a ~2 MB BLOB ceiling
 * and the free plan only has 5 GB, so photos are capped at 1.5 MiB each and the table at
 * 1 GiB; a larger upload answers 413, a full store 507. R2 keeps the 10 MB ceiling.
 */
const D1_BLOB_MAX_FILE_BYTES = 1_572_864;
const D1_BLOB_MAX_TOTAL_BYTES = 1_073_741_824;
/** Single-note body cap for `POST /ingest` (K3): 1 MiB of Markdown is plenty for a note. */
const MAX_INGEST_BYTES = 1_048_576;
/** `/api/files/<key>` references inside note markdown (used when purging attachments). */
const FILE_REF_RE = /\/api(?:\/v1)?\/files\/([A-Za-z0-9._-]{1,200})/g;
const SAFE_KEY = /^[A-Za-z0-9._-]{1,200}$/;

const INLINE_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "application/pdf",
  // Voice memos (the FAB's 음성 메모): served inline so the attachment link plays in the browser.
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
  "audio/wav",
  "audio/x-m4a",
  "audio/aac",
]);
const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  webm: "audio/webm",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  aac: "audio/aac",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  json: "application/json",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  hwp: "application/x-hwp",
  hwpx: "application/hwp+zip",
  zip: "application/zip",
};

const MEMO_STATUSES = new Set(["normal", "archived"]);

/** A note id restored from `_braidlog/manifest.json` must be URL- and SQL-safe. */
const NOTE_ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;

/** Multipart framing (boundaries, headers) on top of the 10 MB file itself. */
const MULTIPART_OVERHEAD_BYTES = 1_048_576;

export {
  AGENT_GUIDE,
  DEMO_PUBLIC_READ_PATHS,
  TOKEN_PREFIX,
  AGENT_ID_RE,
  TOKEN_ROLES,
  MAX_COMMENT_BYTES,
  MAX_TAGS,
  MAX_TAG_LEN,
  MAX_UPLOAD_BYTES,
  D1_BLOB_MAX_FILE_BYTES,
  D1_BLOB_MAX_TOTAL_BYTES,
  MAX_INGEST_BYTES,
  FILE_REF_RE,
  SAFE_KEY,
  INLINE_MIME,
  MIME_BY_EXT,
  MEMO_STATUSES,
  NOTE_ID_RE,
  MULTIPART_OVERHEAD_BYTES,
};
