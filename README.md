<p align="center"><img src="docs/assets/logo.png" width="64" alt="Braidlog logo"></p>

**English** | [한국어](README.ko.md) | [日本語](README.ja.md) | [中文](README.zh.md)

# Braidlog — Shared Living Memory for Humans & AI Agents

[![CI](https://github.com/aipodobong/braidlog/actions/workflows/ci.yml/badge.svg)](https://github.com/aipodobong/braidlog/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> **브레이드로그** — 인간의 통찰과 AI의 기억을 한 가닥씩 엮어 만든, 살아 있는 기록.

**Live Read-Only Demo**: https://braidlog-demo.aipodobong.workers.dev
**Repository**: https://github.com/aipodobong/braidlog

## Quick start

Local, with the demo notes already in place — one command after `npm ci` (Node 22):

```bash
git clone https://github.com/aipodobong/braidlog && cd braidlog
npm ci
npm run dev:demo        # → http://localhost:8787 (web UI + API, read-only)
```

The repository is `braidlog` 2.0.0 with a lockfile at the root and in `web/`, so `npm ci` (not `npm install`) gives the version this README describes.

For the Cloudflare shape instead of the Node demo, `npm run dev` is `wrangler dev`: D1 and the static assets run locally, the `[ai]` binding stays remote, so run `wrangler login` once. It serves whatever is in `dist-web/`, so build that first:

```bash
npm --prefix web ci && npm --prefix web run build
npm run dev             # → http://localhost:8787, wrangler dev
```

`dev:demo` builds the web UI on the first run, seeds four demo notes (three in the live list, one in the archive) into `.braidlog-demo/braidlog.db`, then starts the Node server with `READ_ONLY_DEMO=true` — the same mode as the hosted demo. `npm run dev:demo -- --reset` recreates the database, `BRAIDLOG_DEMO_WRITABLE=true` boots it writable (prints a write token), and `SKIP_WEB=1` skips the web build.

Or deploy your own copy to Cloudflare. The button clones the repo, provisions the D1 database declared in `wrangler.jsonc`, applies `migrations/`, and asks for `BOOTSTRAP_TOKEN` (your admin token) — no manual `wrangler d1 create`:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/aipodobong/braidlog)

## Try the demo API without a token

The public demo runs with `READ_ONLY_DEMO=true`, so a human with `curl` and an AI agent can both read it anonymously. Everything that writes stays blocked.

```bash
curl -s 'https://braidlog-demo.aipodobong.workers.dev/api/v1/query?limit=3'
curl -s 'https://braidlog-demo.aipodobong.workers.dev/api/v1/query?q=tokenomics'
# → 200 with L0 summaries. The same POST returns 403 ERR|demo_read_only:
curl -s -X POST 'https://braidlog-demo.aipodobong.workers.dev/api/v1/ingest' -H 'Content-Type: application/json' -d '{"content":"hello"}'
```

Anonymous `GET` is allowed only on `/api/v1/query`, `/api/v1/pages/:id`, `/api/v1/graph/:id` and `/api/v1/export/obsidian`. Byte telemetry (`/api/v1/agent/stats`), MCP, token/admin routes and every write still require a Bearer token. In a normal deployment (`READ_ONLY_DEMO` unset) all `/api/v1/*` calls require a token — the anonymous path exists only in demo mode.

## Screenshots

Every image below is a live capture on seed data (no personal data). Five are the public read-only demo at its own size; the agent-stats screen is not visible to an anonymous visitor there, so that one was captured on a local writable instance with three agent tokens.

**Notes feed** — workspace counters (notes / people / agents / tags), the folder tree and tag chips in the sidebar, and the feed running edge to edge: L0 summaries, List / Gallery toggle, and **Load more** only when a page has more.

![Braidlog desktop feed at 1280x800: sidebar with workspace counters, folder tree and tags, and the feed of L0 summaries](docs/assets/desktop-feed-1280.png)

**Note detail** — the full body with the auto-generated outline on the right, and the note toolbar (pin, copy, HTML, edit, share, archive, history, AI insight, delete) above it.

![Braidlog note detail at 1280x800: body on the left, outline panel on the right, note toolbar above](docs/assets/desktop-detail-1280.png)

**Knowledge graph** — the whole workspace as nodes and edges: wikilinks solid, temporal edges dashed, edge-type filters, a past-edges toggle, fit-to-screen, and the human/agent legend. The demo's four notes and three edges, fitted.

![Braidlog knowledge graph fitted to the screen: four notes as nodes and three edges](docs/assets/desktop-graph-1280.png)

**Agent byte stats** — calls and bytes per agent (`owner-node`, `rina2`, `claude-code`, `muse`); an admin token sees it, the read-only demo does not.

![Braidlog agent byte stats: four agents with their call counts and bytes](docs/assets/desktop-stats-1280.png)

**Phone, 390×844** — the gallery in two columns, and a note with its toolbar and body.

| Gallery — 2 columns | Note — toolbar + body |
| --- | --- |
| <img src="docs/assets/mobile-gallery-390.png" width="240" alt="Braidlog gallery at 390x844: note cards laid out in two columns"> | <img src="docs/assets/mobile-detail-390.png" width="240" alt="Braidlog note at 390x844: the note toolbar over the body"> |

## What changed on 2026-12-25 — context pack, per-note work marker, first-screen bundle diet

The remaining roadmap backlogs (2026-12-21 requests + the 2026-12-23 launch-gate follow-ups) landed together.

- **One-click context pack** `GET /api/v1/context-pack` (MCP `context_pack`): folds the pinned notes — or `?tags=anchor,brief&pinned=1` — into one Markdown pack ≤ `max_chars` (default 1500, 200..8000; `limit` default 12): per note its title, date, tags, work marker, summary and the latest `- decision:` / `- open:` lines. Deterministic, 0 LLM tokens; the ETag is over the stable content (304 on repeat).
- **Per-note agent work marker** (migration `0017`, additive: `work_state`, `work_actor`, `work_until`, `work_at`, `work_note`): `PUT/DELETE/GET /api/v1/pages/:id/work` `{state: doing|done|clear, until?, note?}`. `by` is token-derived, a `doing` claim lasts 2 h by default (`until: null` = no expiry), expired claims read `expired: true`; the marker never bumps `version`, page reads carry `work` and the page ETag includes it; `GET /api/v1/query?work=doing|done|any`; MCP `set_work_status`, `read_note` carries `work`, `query_notes` takes `work`. The note pane shows a badge.
- **First-screen bundle diet**: the ja/zh/es translation tables moved into lazy locale chunks (`i18n.ts` keeps en+ko; `loadLocale()` fetches on first use) and the two voice-memo modals are `lazy()` behind Suspense. Initial JS+CSS **652KB → 566KB** (budget 605KB); `npm run perf:gate` 6/6.
- **No stale sidebar numbers**: the boot snapshot still paints the note cards, but the sidebar counts are no longer seeded from it; cached folders/tags/summary paint only when a 304 confirms them. A search/filter view shows "검색 중" until its own answer settles; the attach button is optimistic while `/health` answers.
- **Background resume**: `visibilitychange` → visible / `pageshow` revalidates the current list + workspace totals (15 s throttle, conditional ETag requests).
- **Export drill clean**: `attachmentKeysIn` ignores ellipsis-truncated prose mentions (`/files/b7a48bf6-…`), so `/export/verify` no longer reports a phantom missing attachment (12 referenced, 0 missing, `clean: true`).
- **Write budget hydration**: `/health` and `/summary` adopt the stored `d1_write_budget` row before answering — a fresh isolate no longer reports `used: 0`.
- **Docs & a11y**: the privacy policy gains a retention section (trash until purge, attachments, telemetry); the stats screen explains token rows vs note-author agents; `docs/ROLLBACK_AND_ERRORS.md` records the rollback plan, error surfaces and compat/a11y checks; the FAB sets `aria-controls` only while the menu exists.
- **Tests**: `npm test` 712/712 (54 files): new `tests/qa-context-pack-work.test.ts` (10) and `tests/qa-bundle-diet-20261225.test.ts` (11).

## What changed on 2026-12-24 — editor Ctrl+Z, Google image copy → paste, image proxy limits

Two editor bugs reported on staging ("브레이드로그 콘트를z안먹음 / 구글에서 이미지복사 붙여넣기 하면 안들어감") are fixed.

- **Ctrl+Z answers again.** The composer and inline editors are controlled textareas: every paste, toolbar action or image insert assigns `textarea.value`, which wipes the browser's native undo stack — so Ctrl+Z after an edit/paste did nothing. Both textareas now keep their own snapshot history (`web/src/lib/editor-history.ts`, wired through `draft-store`): Ctrl+Z undo, Ctrl+Shift+Z / Ctrl+Y redo (Cmd on macOS, matched by `KeyboardEvent.code` so a Korean IME's "ㅋ" still triggers undo), plus the context-menu `historyUndo`/`historyRedo` beforeinput. Typing bursts coalesce into one step (1 s); an image paste (placeholder → uploaded Markdown) is one undo step; opening/cancelling a note resets the history instead of becoming undoable.
- **Google "이미지 복사" → Ctrl+V lands.** Chrome/Whale put *both* the bitmap (`items`/`files`) and a bare `<img src>` HTML fragment on the clipboard; the editor used to follow the HTML and re-fetch a URL the proxy often could not read (hotlink-blocked original, foreign `blob:`, Google preview source). The bitmap now wins whenever the HTML carries no prose; HTML-with-prose clips keep the rich conversion. Fixes in `handleEditorPaste`/`handleEditorDrop`, plus `html-to-markdown` now normalises protocol-relative `//…` sources to https, falls back to the widest `srcset` candidate, and flattens multi-line alt text. A copied picture listed in both `items` and `files` is no longer uploaded twice (dedup signature no longer includes the per-call `lastModified`). Read-view Ctrl+V attach and `DraftImageStrip` are unchanged.
- **Image proxy hardened** (`/api/v1/proxy/image`): https targets only (a redirect to http is refused), still SSRF-checked (private IP / localhost / metadata blocked), `image/png|jpeg|gif|webp|avif` only, and the body is capped at **1.5 MiB** (`413 ERR|image_too_large`, streamed with a cap so a hostile body is never fully buffered).
- **Tests.** `npm test` 691/691 (52 files): new `tests/editor-history.test.ts` (15), +2 draft-store history tests in `tests/qa-image-paste-strip.test.tsx`, +3 clipboard/HTML shapes in `tests/html-to-markdown.test.ts`, +5 proxy cases in `tests/image-proxy.test.ts`.

## What changed on 2026-12-23 (2nd batch) — API gap 15: one-call edits, section reads, history meta, batch, MCP 13

The API audit against Notion / Obsidian Local REST / AFFiNE scored 15 gaps; all 15 are implemented, deployed and verified live.

- **Write one spot, not the whole body.** `POST /api/v1/pages/:id/append` and `/prepend` (`{ content_md, expected_version, heading?, position?, edit_reason?, folder?, tags? }`) add Markdown in one call — at the document edge or at the end/top of a heading section — with the same optimistic lock (409 + `X-Current-Version`), snapshot and post-write tail as `PUT`. `PATCH /api/v1/pages/:id/blocks` gains `replace_text { find, replace, match:"unique"|"first"|"all" }` (0 hits → 400 `ERR|text_not_found`; several with `unique` → 400 `ERR|text_ambiguous` + candidate `block_id`s), `replace_list_item`, `replace_table_cell`, `toggle_todo`, and heading-targeted `append`/`prepend`/`replace` (`target_type:"heading"`, `occurrence?`, `create_if_missing?`). Whole-block `replace` of a table/list still answers `ERR|unsupported_block_edit` for compatibility.
- **Checkboxes.** `GET /api/v1/pages/:id?todos=open|done|all` returns `{ todos:[{block_id,index,line,text,done}], open, done, all }`; `POST /api/v1/pages/:id/todos/:block/toggle { expected_version, index? }` flips exactly one box (snapshot + tail as usual).
- **Spot reads.** `GET /api/v1/pages/:id?section=<heading>&depth=1..6&occurrence=<k>` returns only that heading's subtree (h1–h6; `content_md`, `body_md`, `section`, own ETag/304; 404 `ERR|section_not_found` lists `available_headings`); `?from=bN&count=M` reads a block window with `next_block_id`; `?view=meta` returns metadata + counts; `?fields=` projects the response; `?include=none` is metadata-only (no body, no `insight_md`); `HEAD /api/v1/pages/:id` answers ETag + `X-Current-Version` with no body; unknown query params ride back as `ignored_params` instead of being silently dropped. `GET /pages/:id/meta/:key` (and `/frontmatter/:key`) reads one field (`tags, folder, pinned, status, locked, updated_at, superseded_by, content_bytes, todos_open, …`).
- **Search snippets and history.** `GET /api/v1/query?q=…&snippet=1` adds `snippet` (~40 chars before / 60 after the first match), `matched_block_id` and `match_count` (JSON and a 4th column in `format=toon`). `GET /api/v1/pages/:id/history` now defaults to `fields=meta` — metadata only (`version, reason, actor, created_at, edit_reason, title, content_bytes`, no snapshot bodies: `limit=3` was 181 KB); `?fields=full` brings the old shape back, `?version=N` reads one snapshot with its body, and `?diff=from..to` (or `since=&to=`, `current` allowed) diffs any two versions in one call. The web history dialog now requests `?fields=full`.
- **Create-or-append and batch.** `POST /api/v1/ingest?mode=upsert` appends to the live note with the same folder + title (200 `{ upserted:1, appended:1 }`) or creates it (201 `{ upserted:0, created:1 }`). `POST /api/v1/batch` runs up to 20 API reads/writes in one round trip `{ requests:[{ id?, method, path, body? }] }` — dispatched through the same app with the caller's token (auth/guards/locks still bind), per-item `{ status, ok, body }`, 64 KB body cap with `truncated:true`, API-relative paths only (absolute URLs, `..` and nested `/batch` refused).
- **MCP grows from 9 to 13 tools.** `append_note`, `patch_note` (same ops as REST PATCH /blocks), `organize_note`, `toggle_todo`; `read_note` takes `section`/`depth`/`occurrence`/`todos`; `query_notes` takes `snippet`.
- **Short ids everywhere & OpenAPI parity.** Every `:id` note route now resolves a 4–35 hex prefix through `resolveMemoId` (history, comments, share, PUT/PATCH/DELETE, blocks, append/prepend, todos, meta, lock/unlock, insight delete). The OpenAPI document covers every registered API route (new and the previously missing `avatars`, `auth/users`, `lock/unlock`, `insight` DELETE, `blog/settings`, `split-series`, `publish-prompt/reset`, `subscribe`, `og`, `analytics`, `public-posts/unpublish|bake|preview|by-memo`, `push/key|test`) plus the new parameters; `tests/api-gap-15.test.ts` asserts code-vs-document parity.
- **Tests & docs.** `npm test` 666/666 (51 files, +18 in `tests/api-gap-15.test.ts`); `README.md`, `skills/braidlog/SKILL.md`, `/llms.txt` and `GET /api/v1/agent/guide` (lines 64–67) updated.

## What changed on 2026-12-23 — the vooy QA nine: write `url`, error hints, `fields=tags`, `/auth/me` scope, `superseded_by`, `fold=svg`, short-id search

The nine items adopted from the `vooy` first-use QA (5 P1, 4 P2) are in. Existing tokens, data and permissions are untouched (the 10 live tokens with `allowed_folders: null` still have full access).

- **Write answers carry the human `url`.** `POST /api/v1/ingest` (create and dedup), `PUT/PATCH /api/v1/pages/:id` and `POST/PATCH /api/v1/comments/...` answer `url: "/?note=<id>"` (comments add `#comments`) — no more reverse-engineering `/memo/<id>` from the JS bundle.
- **400 hints and a clear 404 split.** `ERR|invalid_ingest_payload`, `invalid_patch_payload`, `empty_content` and friends add a hint (missing field, `received_fields`, `allowed_fields`) on the second text line and in JSON (`Accept: application/json` or `?format=json`). `404 ERR|not_found` means an unknown API route/method (JSON mode adds `path`, `method`, a hint); `404 ERR|page_not_found` means no such note.
- **`fields=tags` fixed.** List rows derive a `tags` array from `tags_json` when `fields=...,tags` asks for it, and every requested key is returned (absent → `null`).
- **`GET /api/v1/auth/me` extended.** It now also answers `expires_at` (null = never), `allowed_folders` (null = every folder) and `comment_only`.
- **`superseded_by` (canonical pointer).** `PATCH /api/v1/pages/:id { superseded_by: "<canonical id or short id>" | null }` links an old snapshot to its replacement; `GET /pages/:id` returns `superseded_by`, `superseded_by_title`, `superseded_by_url`, list rows carry `superseded_by`, and the wiki index marks it `⏩ 정본: [[title]]` (migration `0016`; existing rows are NULL).
- **Fold large blocks with `&fold=svg|code|all`.** On a full read, fenced blocks of 512 B or more become `[svg 3.2KB]` / `[code 4.1KB]` at read time only (the stored note is unchanged; each fold is its own ETag). `view=summary` → `view=outline` stays the recommended first step.
- **Short-id search.** `GET /api/v1/query?q=<first 8 hex>` resolves a UUID prefix (4–35 hex) and answers `mode: "id"`, falling back to keyword search when nothing matches.
- **Scoped-token operations guide for sensitive folders.** Issue new external agent tokens with `POST /api/v1/tokens { agent_id, role, allowed_folders: ["아이디어","생활행정/기기"], expires_in_days }`. `allowed_folders` restricts writes, comments and exports — it does **not** filter reads (it is a write guard). Existing tokens with NULL keep full access. Procedure: `docs/SCOPED_TOKENS_GUIDE.md`.
- **Source-label convention (optional).** Tag an important claim on its line with `[extracted]` (verbatim from a source), `[inferred]` (derived) or `[ambiguous]` (conflicting/unconfirmed). Unused labels are fine and never block a write or a check.
- **LLM wiki index (0 tokens).** The `📚 LLM 위키 인덱스` note now opens with a sub-40-line router (MOC: folder representatives and pinned hubs with their 8-character ids), a “last 24 hours” section, and the inspection report adds `gaps` (isolated notes, empty summary/tags), a no-LLM auto-link candidate TOP 15 (recommendations only — raw bodies are never edited) and source-label counts.

## What changed on 2026-12-19 (2nd batch) — QA follow-up: per-view ETag, REST=MCP query, exact ack counts, Korean aliases, bootstrap

- **ETags name the representation.** `GET /api/v1/pages/:id` puts `view`, `since_version` and `format` into its ETag, so a `summary` ETag can never answer `304` to a `full` read; `?format=toon` on pages and `/api/v1/query` now carries its own ETag/304. `/llms.txt`, `/api/v1/openapi.json`, `/api/v1/agent/guide` and MCP `tools/list` answer ETag/If-None-Match 304 with `Cache-Control` (`tools/list` also `Vary: Mcp-Method, Mcp-Name`).
- **MCP `query_notes` is REST `/api/v1/query`.** One implementation: FTS ranking, semantic fallback, `cursor/status/folder/actor/tag/sort_by/order/fields/max_tokens/format=toon`, answering `{ ok, mode, total, has_more, next_cursor, items, limit_clamped? }`. On staging `q=Braidlog&limit=5` gave the same 23 total, `next_cursor: "off|5"` and identical id order on both surfaces.
- **Inbox `ack` counts are exact.** Staging D1 reported a one-row `UPDATE mentions` as `changes: 1, rows_written: 2` (the UNIQUE index entry counts as a written row), which made `acked` over-count; `D1StorageAdapter` now prefers `changes` when non-zero and `POST /api/v1/inbox/ack` batches its UPDATEs into one round trip (`acked: 1`, then `0`).
- **Korean actor aliases and one warning shape.** `@레미가`→`remy`, `@리나에게`→`rina`, `@리나2에게`→`rina2`, `@뮤즈`→`muse`, `@하크`→`hark`, `@키링`→`keyring`, `@큐`→`manus-q` (longest match; ASCII handles like `@hark2` untouched). MCP `add_comment` and `ingest_note` (dedup included) now sync mentions and return `warnings`. MCP `list_comments` takes `limit/since/view=summary|full` and is lean by default (200 chars; the roadmap comment read 1,635 chars with `view=full`); REST `comments?view=lean` is an alias of `summary`.
- **Token/speed five.** A 60 s isolate cache for non-expiring agent tokens (invalidated on token PATCH/DELETE) took `/api/v1/auth/me` from ~180 ms over `/health` to ~5 ms over it (236 vs 231 ms median from this VM). New `GET /api/v1/agent/bootstrap` answers inbox + summary + sync head cursor in one round trip (263 ms; `?fields=`, `?format=toon`). A noise query (`q=zzzznonexistentzzzz`) stops before the semantic fallback — `mode: "none", total: 0, semantic_skipped: "noise_query"`, 259 ms, no AI call — and synonym expansion runs at `temperature: 0`. `summary_l0` keeps hyphens and backticks (URLs, dates, handles) and drops Markdown table alignment rows. `GET /api/v1/trash` is paged (`limit=20`, `cursor=off|<n>`, `fields`), non-UI paths (`/health`, `/openapi.json`, `/mcp`, `/llms-full.txt`, `/llm.txt`) answer plain `404`/`405` instead of SPA HTML, and OpenAPI has `operationId` on all 81 operations, `securitySchemes.bearerAuth`, and the 9 missing paths plus bootstrap (63 paths).
- **Cleanup.** The two leftover QA test notes (`34a9edac…`, `3332f411…`) and the live-check notes were hard-purged with a temporary admin token (rows 0, mentions 0); the token row was removed afterwards.

Gates: `npm test` **497/497** (35 files; +15 in `tests/qa-agent-ux2.test.ts`), `tsc --noEmit` 0, web build green. Staging `build_sha` **34c8ef5** (`9d71220b-da34-4748-a49f-36f0b5700a6b`), `deployed_at` `2026-12-18T17:51:36.860Z`. Live verification: 67/69 scripted checks — the two misses were probe expectations (OpenAPI paths=63, and an old stored L0); a fresh note verified L0 with `2026-12-15`, `` `ada08f9e` ``, the URL and `@zz-unknown`.

## What changed on 2026-12-19 — notification taps open their note, agent inbox/MCP, and the token/speed trio

- **A notification tap opens its note.** Web Push had been sending `/?note=<id>` (comments: `#comments`) while the app only understood `/memo/<id>`, so tapping a notification landed on the main list. `web/src/lib/note-link.ts` now parses `/?note=`, `/?id=`, `/memo/<id>` and `#comments`; `useWorkspace` opens the note on login and on `popstate`, rewrites the address to `/memo/<id>` with `replaceState` (no extra history entry, no reopen loop), and scrolls/focuses the comments section for `#comments`. `sw.js` **v8** `notificationclick` posts `{type:"braidlog:open-note", url}` to the focused window before `client.navigate`, and the page opens the note from the message immediately. Live at 390×844: `/?note=ada08f9e-…` → `/memo/ada08f9e-…` with the note rendered and 0 console errors; `#comments` is focused in view.
- **External agents (keyring · hark · manus-q) can find their work and stop guessing.** Korean particles after a handle (`@hark에게`, `@hark님`, `@rina2에게`) resolve to the longest known actor prefix; unmatched handles come back as non-blocking `unknown_mention` warnings on `POST /lint`, `POST /ingest` and comment responses. `llms.txt`, `GET /api/v1/agent/guide` and `skills/braidlog/SKILL.md` document `GET /api/v1/inbox` / `POST /api/v1/inbox/ack` and the four catch-up paths (`/inbox`, `/sync`, `/changes?since&since_id`, `/events/stream`). MCP grows to 9 tools: `get_inbox`, `ack_inbox`, `list_comments`; `read_note` gains `view=summary|outline|full`, `since_version` and short-id resolution; `ingest_note` accepts `folder` and `tags` under the same folder-scope guard.
- **Errors, conflicts and paging are machine-readable.** `Accept: application/json` or `?format=json` turns every `ERR|…` error into `{ ok:false, error }` (plain text stays the default). `409 version_conflict` always carries `X-Current-Version` and, in JSON mode, `current_version` / `last_actor` / `changed_block_ids`; an invalid cursor is `400 ERR|invalid_cursor`; a clamped `limit` adds `limit_clamped: true`; `/api/v1/health` `write_budget` names `day_timezone: "UTC"` and `resets_at`. `summary_l0` no longer repeats a leading H1 equal to the title, `view=outline` headings carry `block_id`, `/.well-known/*` answers 404, and the OpenAPI document gains the missing paths, request bodies and component schemas.
- **Token/speed trio.** MCP is stateless (`2026-07-28`): `tools/list` answers cache hints `ttlMs: 3600000` / `cacheScope: "workspace"`, `Mcp-Method` / `Mcp-Name` headers are recognised, and `initialize` is optional. Public posts and share links have a Markdown twin (`/p/<slug>.md`, `/blog/<slug>.md`, `/p/shr_<token>.md`) with `text/markdown`, `ETag` and `304`, linked from the HTML `<head>` via `rel="alternate" type="text/markdown"`. Comments can be polled incrementally (`?limit=`, `?since=<iso|created_at|id>`, `?view=summary` 200 chars) and read one at a time (`GET /api/v1/comments/:cid`).

Gates: `npm test` **482/482** (34 files), `tsc --noEmit` clean, web build green. Staging `build_sha` **47e8563** (`9c538158-79d0-4af3-b035-98360b8e379f`).

## What changed on 2026-12-18 — the sidebar and the table, measured to the pixel

- **A note table scrolls sideways only, with a 4 px quiet thumb.** Every table carried a 3 px vertical scrollbar because the last row's drag handle hangs 4 px below the table and `overflow-x: auto` leaves the other axis auto. `.table-scroll` (`web/src/themes.css`) turns the vertical axis off, reserves the handle's 4 px inside the box, styles the sideways bar as the sidebar's 4 px translucent thumb, and the published post's CSS follows the same rule. `scrollbar-width: thin` overrides `::-webkit-scrollbar` in Chromium 121+ (the bar grew to the native 10 px thin bar on the live build), so the standard pair is scoped to Firefox with `@supports` — Chrome, Edge, Whale and Samsung Internet keep the 4 px thumb. On the deployed worker at 390×844, all five tables on note `97c2d2c0` have `scrollHeight == clientHeight`, `overflow-y: hidden`, sideways scroll kept (#0 354/491, #3 354/371), a touch drag moves `scrollLeft 0 → 137`, and a vertical touch drag scrolls the page; at 460×900 the thumb measures 4 px. Staging `build_sha` **ff71a23** (`5d19df9`, `ff71a23`), `npm test` **434/434**.
- **A folder row is 32 px on a phone, a leaf folder hugs its tick, and the spine is unbroken.** Folder rows (전체, the tree, 미분류) went from 44 px to 32 px, the 2 px row gap was removed and the label padding cut from `py-1` to `py-0.5` — the gap had been cutting the tree spine on every row (pixel-scanned: now continuous from Y 1066 to 1543), and the 390×844 drawer now shows seven folders instead of five. A leaf folder no longer reserves an empty chevron slot (`folder-tree.ts`), the 전체 icon sits on the tree line, and the font is 13.5 px. Staging `build_sha` **46b0741** then **e081256** (`84f1d38`, `46b0741`, `558b09e`, `e081256`), `npm test` **450/450**.
- **A table's columns wrap by content, not by a floor.** `web/src/lib/table-layout.ts` measures each column's weighted length (Korean/fullwidth 2, ASCII 1, markup and `<br>` excluded): short columns (≤14) stay nowrap at `width: 1%`, long prose columns take `clamp(16ch, 45vw, 38ch)`, cells get `text-wrap: pretty` and headers `balance`, and a numeric or date column (≥60 % numeric/amount/unit/percent or date/version cells) gets `tabular-nums`, no wrap and right alignment — explicit markdown alignment wins, and dragging a boundary drops the smart default for the reader's fixed layout. The first column's 104 px floor is gone (a short "항목" column now measures 64 px). Measured 390×844: the four-column table keeps `clientWidth 354 / scrollWidth 451` with no vertical scroll, and the three-column tables fit 354 px exactly. (Numeric-column alignment has no live note on staging — unit tests only.)
- **A trash row half as tall, with its note count.** The trash row is `min-h-6` with `pt-1.5` (25.5 px measured, was 44 px), and `GET /api/v1/summary` now carries `trashed` — one extra `SELECT COUNT(*) ... status = 'trashed'` inside the same `db.batch()` (no extra round trip). The sidebar prints the count on the trash row (hidden until the summary answers) and refreshes the summary after delete, restore and hard purge. Live: `/api/v1/summary` `trashed: 109` equals `/api/v1/trash` total 109. Staging `build_sha` **906edd8** (`906edd8`), `npm test` **452/452** (31 files).

Gates: `npm test` **452/452**, `tsc --noEmit` clean on both programs, `NODE_OPTIONS=--max-old-space-size=2600 npm run build` green. On the deployed worker at 390×844: no table scrolls vertically, the folder drawer is tighter, and the trash row is 25.5 px tall with `109` beside it.

## What changed on 2026-12-18 — a failed refresh keeps the first screen, the sidebar's 6 actors, and a lighter `/blog`

- **A background refresh that fails no longer replaces the feed with "Try again".** The first page is painted from the stored snapshot (batch 8-D) and revalidated by `GET /api/v1/query`; its `!res.ok` branch called `setListError("error")` without the `!snapshot` guard the `catch` branch had, so a 5xx, a 429 or a proxy hiccup turned 40 painted cards into `— / 87` and the retry card. The hook now fingerprints the view on screen (search, scope, folder, actor, tag, sort): a failed revalidation of that same view keeps the snapshot or this session's rows, and only a view with nothing to show gets the retry card. A failed "Load more" says so in a toast instead of wiping page 1, and the activity feed follows the same snapshot rule.
- **Sidebar: 4 agents vs 6 chips.** `/api/v1/summary` reports 2 people + 4 agents = 6 actors, but the actor filter heading read "Agents" (에이전트 / エージェント / 智能体 / Agentes) while its chips listed all six. The heading is now Actors / 참여자 / 参加者 / 参与者 / Actores and prints its own count (`참여자 6`) — the number the chips underneath add up to; the grid above still counts people and agents separately.
- **`/blog` in one D1 round trip.** The route's column-check flag lived inside the per-request app, so every request repeated two `PRAGMA table_info` reads; the Worker's single memoised schema promise now covers the columns too, the nine `CREATE TABLE IF NOT EXISTS` statements travel in one `db.batch`, and `/blog` and `/en/blog` read settings, page and count in one `storage.batch` round trip (settings first and posts plus count after used to be two). Each post's OG media is extracted once instead of twice. Measured from this machine (US edge → APAC D1): `/blog` went from 0.45–1.69 s (with 1.2–1.6 s cold repeats) to **0.23–0.66 s** across ten runs (median ≈ 0.30 s), `/en/blog` 0.23–0.25 s; staging has no published posts, so this is the fixed cost.

Gates: `npm test` **433/433**, `tsc --noEmit` clean on both programs, `NODE_OPTIONS=--max-old-space-size=2600 npm run build` green. On the deployed worker: a reload with `/api/v1/query` forced to 500 kept 40 cards and `40 / 87` with no retry text, and the sidebar drew `참여자 6` over its six chips. Staging `build_sha` **984e56a**.

## What changed on 2026-12-18 — batch 10-D (a table you can resize)

- **The shape of a table is the reader's.** Every column edge in the header and every row's bottom edge is a drag handle — one `PointerEvent` path, so a mouse, a pen and a thumb behave alike. Drag to widen or narrow a column, drag a row's edge for a taller row, double-click (or ← → / ↑ ↓ on the focused handle) to put that boundary back. Before the first drag the table is exactly the author's.
- **Remembered per note and per table.** Widths and heights live in `localStorage` (`sn2.tableSizes`, keyed by the note id and the table's ordinal), so a reload — or tomorrow — shows the same table. A boundary put back leaves the entry; a note whose tables were never resized keeps nothing.
- **What a cell already promised stays.** `word-break: keep-all`, the first column's 6.5rem floor, the `<br>` handling and the sideways-only box are unchanged, and the clamp (56 px, 104 px for the first column) means no drag can make a Korean word unreadable.
- **Attachments fall back to D1 when R2 is off.** R2 activation still needs a dashboard checkout (`wrangler r2 bucket create` → `code: 10042`), so when no `BUCKET` is bound `POST /api/v1/files` stores photos in the D1 `files` table (`blob_enabled: true`): `image/*` only, 1.5 MiB per file (`413 ERR|payload_too_large`) and 1 GiB in total (`507 ERR|storage_limit_exceeded`); anything else answers `415 ERR|unsupported_media_type`. Binding R2 later takes precedence automatically. Every upload path (editor drop/paste/file picker, rich clip, comment Ctrl+V) resizes to a 1600 px long edge and re-encodes as WebP at quality 0.82 first (images already ≤300 KB, GIF/SVG/AVIF and non-images stay untouched).

Gates: `npm test` **425/425**, `npm run e2e` **10/10**, `npm run perf:gate` **6/6** (query p95 2 ms, write p95 4 ms, initial JS+CSS 573 KB of the 605 KB budget), `tsc` and the web build clean. Measured on the deployed worker: at 1280×800 the third column went **223 → 293 px** and the third row **33 → 67 px**, both still there after a reload, and a double-click returned the column to **223 px**; at 390×844 a real touch drag took the second column **94 → 140 px**. Staging `build_sha` **cc197da**.

## What changed on 2026-12-18 — batch 10 (a table is as tall as it is)

- **A table no longer has a scroll box of its own.** Batch 9-D capped the wrapper at `max-h-[70vh]` so a long header could stick while you scrolled inside it — two scrollbars on one page turned out to be a trap: the page stopped moving whenever the pointer was over the table. The page scrolls the table now, and only the sideways box remains, because a wide table must not widen the column it sits in. The published post's CSS follows the same rule.
- **Whole words in a cell.** `word-break: keep-all` on every `th`/`td` stops 네트워/크 and 현관 감/지; the first column has a 6.5rem floor, and `overflow-wrap: break-word` still lets a lone URL wrap. `<br>`, `<br/>` and `<br />` inside a cell are a real line break each — in the app and in a published post — while every other tag stays text.
- **A picture whose host refuses to be embedded.** muse.ai answers with `Cross-Origin-Resource-Policy: same-origin`, so the browser fetched a `200 image/jpeg` and then threw it away: the note showed a broken-image icon. External `http(s)` images now load through the same-origin proxy (`GET /api/v1/proxy/image`) the clip flow already used; the lightbox shows the identical URL, the host never learns the reader's address, and a published post takes the same route.
- **Ctrl+V in a comment.** The comment box had no paste handler. A pasted screenshot now becomes the same photo chip as the camera button — compressed to WebP and uploaded to `/api/v1/files` — and a comment's text plus photos is measured against the server's byte cap before a send, so a second photo says so in the UI instead of a `comment_too_large` error.
- **A folder tree that shows where a folder is.** One geometry for the whole tree (`web/src/lib/folder-tree.ts`): 18 px per level, a hairline on each parent's chevron centre, a tick into the row, and an elbow where a branch ends. "전체" shares the folders' inset (its icon used to sit 3 px to their left), and selecting a row no longer shifts it by a pixel.

Gates: `npm test` **409/409**, `npm run e2e` **10/10**, `npm run perf:gate` **6/6** (query p95 2 ms, write p95 4 ms, initial JS+CSS 566 KB of the 605 KB budget), `tsc` and the web build clean. On the deployed worker at 390×844, on the note that reported it: five table boxes, none scrolling vertically, `word-break: keep-all`, a 104 px first column, and the muse.ai diagram displaying through the proxy at 1152×864.

## What changed on 2026-12-18 — batch 9-D (a note that says what is wrong with it)

- **Markdown is now checked by a parser, not a regex.** `src/lib/markdown-lint.ts` reads the tree `mdast-util-from-markdown` (with GFM) builds, so code stays code — a fence, a pipe or a `[[link]]` inside a fenced block, an indented block or an inline span is never reported. Three checks, each with the line to look at: an **unclosed code fence**, a **table row whose cell count disagrees with its header** (counted the way the renderer splits cells, so the warning and the table never disagree), and a **`[[wikilink]]` whose title no note carries** (one indexed lookup, trashed notes excluded, a note's own title exempt).
- **The warning rides beside the save, and never refuses it.** `POST /api/v1/ingest` and `PUT /api/v1/pages/:id` answer `warnings` when there is something to say — absent when the body is clean, so an older client sees the response it always saw. `POST /api/v1/lint` checks a draft without storing anything (read+). The editor shows the count above the note, expandable to the line numbers, and dismissible.
- **A long table keeps its header on a phone, for 0 KB.** ~~The table wrapper caps at `max-h-[70vh]` and scrolls both ways; `thead th` is `sticky top-0`~~ — replaced on 2026-12-18 (batch 10): the height cap made the box a second scroll container and the page stopped moving over a long table. The page scrolls the table now, keeping only the sideways box and the cell rules.
- **A live check leaves no note behind.** `npm run probe` (`scripts/live-probe.mjs`) is read-only by default: health, `POST /lint` on a draft, and the probe tag's count — the cheapest way to keep a feed clean is not to write to it. `--write` is the deliberate mode: notes tagged `probe-e2e` with the `[probe]` title prefix, purged in `finally` with `?hard=true` (a soft delete when the token is not an admin, named in the output), each id verified `404` and `?tag=probe-e2e` verified `0`, any leftover exits 1 with its id. The gates never write to a feed at all: they boot their own server on a throwaway SQLite.
- **The Worker now has a local runtime suite.** `npm run test:workerd` runs `tests/workerd/` in Miniflare's `workerd` against a local D1 (`@cloudflare/vitest-plugin`, `remoteBindings` off). It caught a real bug on the first run: D1's `exec()` splits its input on newlines, so the fallback that creates the blog tables had never created anything — every request re-paid its PRAGMAs and the failing DDL, and logged `public_blog_schema_failed`. It now runs through prepared statements, and the suite proves the tables land on a bare D1.
- **`켜기` (turn on notifications) answered `400 ERR|invalid_push_keys` on a real phone.** The client flattened the subscription (`{ endpoint, p256dh, auth }`) while the route read `body.keys.*`. The client sends the spec shape now (`{ endpoint, keys: { p256dh, auth }, filter }`) and the route reads both, so an older cached client still subscribes.

Gates: `npm test` **393/393**, `npm run e2e` **10/10**, `npm run perf:gate` **6/6** (query p95 4 ms, write p95 5 ms, `10/10 → 304` on `/changes` and `/sync`, initial JS+CSS 564 KB of the 620 KB budget), `npm run test:workerd` **5/5**, `tsc` and the web build clean.

## What changed on 2026-12-18 — batches 9-A / 9-B / 9-C (Phases 3, 4 and 5)

The last three roadmap phases closed in one pass. Each is a cost or a capability, and each is measured rather than declared.

- **A request writes a bucket, not a row.** `agent_api_stats_rollup` folds requests in the isolate's memory and writes one `UPSERT` per (agent, endpoint, method, status, 10-minute bucket); a 3,000-request day is at most 144 buckets × the endpoints actually used. `GET /api/v1/agent/stats` sums the rollup **and** the buffer, so its numbers still include the call being served, and a failed flush keeps its rows for the next one.
- **A daily write budget with a circuit breaker.** Every write feeds one counter (`d1_write_budget`, one row per flush). At **70%** the sidebar warns; at **85%** bookkeeping writes stop — telemetry, the blog view counter, a webhook's last status — while notes, comments and accounts never do. The state is public on `/api/v1/health` (`write_budget`) and in `/api/v1/summary`.
- **`GET /api/v1/sync?cursor=…`** answers what changed since a `(updated_at, id)` cursor as lean rows, with a weak `ETag` that turns an idle second into `304` and no body — the cheap poll a client runs instead of re-reading the list.
- **Direct publishing.** The bake prompt is editable (`{{title}}`, `{{body}}`, one press to restore the default); a post's HTML is stored as `draft_html` and flipped into `published_html` at its scheduled minute by a per-minute cron, with the Markdown render (GFM) as the fallback when no bake exists. Author HTML passes an allowlist sanitiser — no scripts, no `on*` handlers, no `javascript:`/`data:` URLs.
- **A restore-grade export.** `GET /api/v1/export` streams the whole workspace as JSON (`?blobs=1` inlines attachments), and `POST /api/v1/import` accepts that same document **as-is** — no converter: import recognises its own backup format, and an admin restore brings ids, tags, folders, comments and edges back (a write token gets the bodies and folders). Import accepts 48 MiB / 5,000 files, gzip included, and restores attachments under their original keys. `POST /api/v1/export/verify` is the drill: counts, orphan references, `ingest_hash` against content, and whether the files a note links to still exist — it writes nothing.
- **Phone notifications.** Web Push done properly: VAPID **ES256** + **RFC 8291 `aes128gcm`** on Web Crypto, `sw.js` handling `push`/`notificationclick`, a settings panel with a filter (everything / agent-authored only / comments only) and a test button. Your own writes never notify you, and a `404`/`410` answer deletes the dead subscription.
- **MCP grew from three tools to six.** `get_summary`, `update_note` (refuses a stale `expected_version` with the current version in the answer) and `add_comment` joined the list, every tool carries its four `Tool.annotations`, and `initialize` now names the SSE stream, signed webhooks and the `/sync` cursor — collaboration without polling.
- **Legacy identifiers are gone** from `src/`, `web/src/` and `migrations/` (`createBraidlogApp` everywhere; only the two live D1 `database_name` lines keep their names, on purpose). CI now runs, on every push, the 10-feature E2E set, the performance budgets and the INP flow in Chromium at 390×844 with the CPU throttled 4×.

Gates: `npm test` **366/366**, `npm run e2e` **10/10**, `npm run perf:gate` **6/6** (query p95 4 ms, write p95 10 ms, `/changes` and `/sync` revalidate `10/10 → 304` with 0 bytes, initial JS+CSS 560 KB), build and `tsc` clean on both programs.

## What changed on 2026-12-18 — batch 8-D (the first card no longer waits for the network)

Batch 8-C ended on an honest limit: the first card was one `/api/v1/query` round trip plus the entry bundle's boot, and nothing inside the press could shorten it. This batch takes the round trip out of the first card instead of making it faster — a reader who has been here before already has their first page on the device.

- **The feed paints from the reader's own snapshot, before any request.** New `web/src/hooks/boot-feed.ts` reads what the last visit stored in `localStorage` (`sn2.lc.v1.<hash of the token>.<key>`) *synchronously*, inside `useState`'s initial value, so the very first render already holds the 40 cards, the total and the next cursor. `/api/v1/query` still answers behind that paint — with the stored `ETag`, so most reloads end in a 304 — and replaces the rows when it does.
- **The sidebar's numbers come from the same read.** `GET /api/v1/summary` is stored beside the list, so a reload paints 노트 · 태그 · 폴더 · 에이전트 in its first frame instead of a dash (measured: the sidebar's first paint at 71–97 ms already reads 전체 73).
- **Guards, because stored rows now reach the screen unasked.** No credential reads nothing (an empty token is not a cache namespace); the key carries an FNV-1a hash of the token, never the token itself; another credential or another feed order is another entry; an entry older than 7 days, a page longer than the 40 asked for, or a row that is not the shape `/query` answers is discarded rather than painted. Logging out, or a 401 anywhere, still clears every surface.
- **A write drops the stored first page.** Create, save, delete and drag-to-trash forget it (and the summary) before the list is asked again, so a note that was just deleted can never be the first card of the next reload.
- **Content-hashed files are immutable for a year.** `/assets/*` and `/viewer/*` were already served `public, max-age=31536000, immutable`; this batch verified the header actually reaches the browser through the worker-first route, locally and on `braidlog-staging`. The service worker (`v6`) pre-caches the shell and its entry files and never intercepts `/api/*` — no note body sits in a cache.

Measured with one harness on both builds — 390×844, CPU 4×, 73-note corpus, alternating A/B on the same host, 6 runs each:

| | before | after |
|---|---|---|
| reload → first card (first reload) | 337 ms | **256 ms** |
| reload → first card (steady) | 206 ms | **158 ms** (−23%) |
| first card vs. `/query` answering (steady) | 101 ms before the answer | **309 ms before the answer** |

INP is unchanged (open 32–64 ms, back 56–80 ms, one search keystroke 16–24 ms, folder switch 40 ms, 더 불러오기 56 ms). What is left of the 158 ms is the entry bundle's boot, which grew by 2 KB for this batch (`index.js` 272,345 → 274,425 B; gzip 82,303 → 82,989 B). **310/310** tests (20 files, 9 new for this batch), `tsc` 0 errors on both programs, build green, 390×844 smoke 18/18.

## What changed on 2026-12-18 — batch 8-C (the press ends at the paint)

The 2026-12-17 phone measurement (`038512ba`, staging build `609ef3b`, 390×844 at CPU 4×) found four interactions far outside the gate: opening a note **1.5–4.3 s**, coming back to the list **2.7–3.6 s**, one search keystroke **712–960 ms**, and the first card **4.0 s cold / 2.1 s warm**. They had one thing in common — work done inside the press that did not have to be there.

- **The list stays mounted behind an open note.** Opening a note unmounted the feed and coming back rebuilt it, cards and window measurement included, before you saw your list. It is now a sibling of the note in the column, hidden with `display: none`, keeping the window it measured and skipping a measurement it has no box for.
- **A note body is drawn one task after the pane's own paint.** New `web/src/lib/schedule.ts` yields to the browser (`scheduler.yield()` on Chromium 129+, a frame plus a timer elsewhere) and the body's render is a `startTransition` keyed by note, version and length. The press owes you the header, the title and the skeleton; the markdown parse follows in the next task.
- **The search box owns its text.** New `web/src/components/SearchInput.tsx` paints each character in its own render and tells the workspace the words after a 90 ms pause, so the list behind it updates once when you stop typing instead of once per key.
- **The desktop sidebar is not built below 768px.** It used to be rendered and hidden by CSS, so a phone paid for every folder row, tag chip and the account menu on its first paint.
- **A first page is not windowed.** Measuring 40 rows cost more than drawing them, so the window still starts at 60 rows; a page that has not been measured yet draws its head (14 rows) and a spacer for the rest.

Measured with one harness on both builds (390×844, CPU 4×, three runs each, 73-note corpus, alternating A/B): back to the list **340 ms / INP 252 ms → 168 ms / INP 72 ms**, open a note **INP 76 → 56 ms**, one search keystroke **56 → 24 ms**, longest long task **310 → 182 ms**.

The first card is not what this batch fixed: it is one `/api/v1/query` round trip plus entry-bundle boot, and the render after the response is 110–130 ms either way. The entry bundle is unchanged (`index.js` 271 → 272 KB, 81.7 → 82.1 KB gzip). **301/301** tests (19 files, 5 new for this batch), `tsc` 0 errors on both programs, build green.

## What changed on 2026-12-17 — batch 8-B (the profile's worst flow)

The 2026-12-17 gate report (`97c83a66`) and the code-review proposal (`ae71810d`) kept pointing at one flow: scroll a 750-note workspace, then switch notes ten times. **296/296** tests (18 files), `tsc` (server + web) 0 errors, web build green, and every fix re-measured on the deployed `braidlog-staging` worker.

- **A save answers in one round trip.** `PUT`, `PATCH /blocks` and `ingest` decide the `ingest_hash` clash inside the same `UPDATE` (`CASE WHEN EXISTS (…) THEN NULL ELSE ? END`) instead of a second `SELECT`, and the wikilink graph, the mention inbox and the vector index moved behind `ctx.waitUntil` with per-step timings (`src/app/notes/after-write.ts`). On `wrangler tail` (build `ca0c1db`) the response is **549 ms** (auth 173 · read 153 · batch 223) and the **1,349 ms** tail (wikilinks 374 · wikilink_rename 502 · mentions 473) no longer rides on it; a `PUT` at the wall took **754–801 ms** (median 773, five saves) against 1–4.2 s before. A Node or test host has no `waitUntil`, so there the tail is awaited and the graph is still there right after a write.
- **`PUT` answers the note's new title** — the breadcrumb, the tab title and the list row read it, so editing a title no longer leaves the old one in the header until the note is reopened.
- **The sidebar counts the workspace, not the page.** New `GET /api/v1/summary` returns notes, archived, pinned, every tag with its count and the whole actor cast in one `db.batch()`, all counted over `status = 'normal'` — the scope `/query` defaults to, so a number is exactly the list it opens. The chrome paints a dash until it answers instead of saying 폴더 0 / 태그 66 / 에이전트 5 for a few hundred milliseconds and then jumping. Live on staging: 노트 **111** = `/query` total 111, 태그 **105** = `/tags?status=normal` 105, 사람 2 + 에이전트 6 = the 8 actor chips, 폴더 9.
- **A long feed keeps the DOM small.** Past 60 rows the feed renders the rows around the viewport plus six rows of overscan, and spacers carry the rest (136 px estimated, replaced by measured heights). Every card it keeps is painted: the `content-visibility: auto` added in 8-A was what drew the blank placeholders the gate counted, so it is gone. At 80 rows: 17–18 `<article>` in the DOM, spacers of 5,170 px and 4,768 px, **0 empty cards**; at 40 rows all 40 render, and a scripted 900 px/frame scroll keeps **0 empty** (2 long tasks, max 176 ms, unthrottled). Each card is `React.memo` with its handlers behind one ref, so a keystroke elsewhere no longer re-renders 80 of them.
- **Search says what it counts.** While you are still typing the count reads `N 건 (지금 목록에서)` — this page — and once the server answers it is `N / total`. Removing the keyword chip clears the keyword only, and a search no longer drops the active tag: inside `#프로젝트·개발` it answers 4 / 4 instead of 35 across the workspace.
- **Editing stops re-rendering the note.** `NoteDetail` no longer subscribes to the draft; `EditBody` (textarea, preview and the height sync that goes with them) and `SaveButton` do, so typing no longer repaints the header icons, the toolbar, the outline and the comments. The textarea keeps the exact text, newlines included.
- **Smaller, measured wins.** `formatStamp` keeps one `Intl` formatter per locale (427.9 ms of self time in the profile), the top-five note prefetch waits for an idle frame instead of firing five detail reads the moment the list lands, and inline permanent delete tells 401 / 403 / 404 / API failure / dead network apart instead of spinning silently.

**Not in this batch** (they stay on the Phase 2 list): `startTransition` around the result swap, thinner card fields from the server, the `excerpt` column with `idx_notes_feed`, FTS5 ranking work, an incremental `note_links` table, and a streamed ZIP export. The gate's CPU-4x INP < 200 ms and first-list < 400 ms were not re-measured here — what changed is the structural cause (memo, windowing, formatter cache, one write round trip).

## What changed on 2026-12-16 — batch 8-A (perceived speed)

- **The first bundle is split.** `SvgBlock`, `HtmlSandbox`, `D2Block` and `MermaidBlock` are `React.lazy` in `web/src/lib/markdown.tsx`, so `vendor-markdown` (294 KB, `dompurify` included) left the initial `index.html` preload: the first load fell from 815 KB (246 KB gzip) to 513 KB (154 KB gzip), and `index.html` now preloads only `vendor-react` and `vendor-icons`.
- **Legal pages and honest build metadata.** `/terms`, `/privacy`, `/en/terms` and `/en/privacy` are real HTML routes, and `scripts/write-build-info.mjs` injects `BUILD_SHA` / `DEPLOYED_AT` so `GET /api/health` names the build that is actually running instead of a placeholder. (Billing and refund flows stay out of scope until Phase 5.)
- **Search and trash copy.** The feed says `Searching…` only while the list request is in flight and shows `“query” · N / total` once it lands, and permanent delete asks in an inline two-step control instead of `window.confirm()`.

## What changed on 2026-12-15 — batch 7 (from the live E2E reports)

Five findings from the live checks (muse `372e4a78`, remy `f82bf81b`, profiling `a20f2917`) are fixed. **282/282** tests (275 before + 7 new), `tsc` (server + web) 0 errors, web build green, and the fixes were measured against the deployed `braidlog-staging` worker.

- **A long tag no longer answers 500.** Filtering by a long tag returned `500 ERR|internal_error`: D1 caps a `LIKE` pattern at 50 bytes (`LIKE or GLOB pattern too complex`), and `"` + tag + `"` + two `%` crossed it at 47 characters (earlier for a tag full of `_`, which are escaped). Tags now go through one normaliser on write and read (`normalizeTags`: splits line breaks and commas, drops control characters, de-duplicates) and the filter is an exact `json_each(tags_json).value = ?` — length stops mattering, up to the 200-character ceiling.
- **The published post.** A body that opens with `# the title` no longer prints the headline twice, and a GFM table (`|---|:---:|---:|`) renders as a real `<table>` (alignment kept, cells escaped, pipes inside a code block left alone).
- **One search, one request.** The debounce timer and the Enter press each sent `/query`, so one search cost two calls. A single trigger plus an `AbortController` fixes it: pressing the same words again does not re-ask, and the spinner leaves with the answer.
- **A deleted note's address.** Refreshing it used to strand the reader on an error card; the read now answers `404 ERR|page_trashed` (an unknown id stays `page_not_found`), the list comes back with a notice, and that note's comments answer `200 {trashed:true, items:[]}` so the console shows one 404 instead of two.
- **Order and comments.** `/query` honours a whitelisted `sort_by=updated_at|created_at|title` with `order=asc|desc` (anything else is `400 ERR|invalid_sort` / `ERR|invalid_order`), and a title/created order pages by `off|<n>`. The feed toolbar gained the sort control (recently updated, newest, oldest, title A–Z). The comment edit/delete controls were already there for the author and admins — the browser check confirmed delete end to end.

The roadmap was replaced with a single 5-phase Metric-Gated pipeline — [ROADMAP.md](ROADMAP.md).

## What changed in the 2026-12-12 batches

- **Public blog mode & physical isolation**: notes explicitly published as blog posts (`/blog`, `/p/:slug`, `/en/p/:slug`) are snapshotted into dedicated `public_posts` tables while private notes stay isolated (`403 ERR|public_blog_forbidden` for agent tokens, automatic PII/secret scan `ERR|pii_detected`). Includes **video-first, image-second** Open Graph previews, 3 switchable visitor skins (**Modern Magazine**, **Tech / Docs**, **Minimal Editorial**), Workers SSR with JSON-LD, `/sitemap.xml`, `/robots.txt`, `/rss.xml`, automatic `IndexNow` pings, `/ads.txt` & AdSense slots (public pages only; workspace stays 100% ad-free), newsletter sign-up, and public traffic analytics.
- **UI/UX, Podobong avatar & editor polish**: wired the default Pomeranian avatar for `Podobong` (`AvatarSettingsModal` preset picker), removed circular pill borders from sidebar actor chips, unified the mobile & desktop sidebar header into a single row (logo + account switcher), added `미분류` count & `⋯` action menu, kept middle-dot `·` and `/` intact in markdown hashtags, tightened desktop stats rows, added a transparent cut-out brand logo home link, raised image/proxy max width to `2048px`, added delete/accordion collapse on `✨ AI 인사이트` (hiding empty Next Actions), added **public blog publishing** right inside the share modal, added **`.html`/`.htm` file drag-and-drop** wrapping into fenced sandbox preview blocks, and turned the new-note composer into a 1-line (`40px`) input that smoothly expands (`180px`) on focus/typing without jitter.

**The ×624 QA sweep — recorded, not merged.** A separate checkout ran 624 rounds of tests, fuzzing, load, accessibility and click-through against `5b8ff6a` and left **69 patch drafts, none applied**. The suite is **210/210** at that HEAD, and re-running everything on round 331 produced 1,620 checks with **0 regressions in the original 210**; what it does report is mostly missing features and low-severity repeats that collapse into roughly 30–40 fix units. The drafts already take a 1.9 MB graph payload to 580 KB (-70%) and 110 ms of graph SQL to 14 ms (-87%), bring the second fuzz pass from 126 server errors to 0, and make the three visitor skins pass AA contrast in dark mode and fit a 320 px screen with no overflow. The click-through found one real bug: an anonymous browser opening a `/p/shr_<token>` share link gets a plain 404, because the blog route claims the slug before the SPA can render it, while the share API itself still answers 200. That fix and six small UX findings are queued for the next batch.

At the head of this batch (`main`, 2026-12-12): **210/210** tests passing, `tsc` (server + web) 0 errors, web build green.

## What changed in the 2026-12-10 (third) batch

- **A face for everyone — the one you pick.** The account menu opens **Avatars**: every person and agent on the workspace gets a photo (centre-cropped and shrunk to 128×128 inside your browser, never uploaded), an emoji, or its official mark, and "reset" puts back the mark. `GET/PUT/DELETE /api/v1/avatars[/:actor]` keep it in a new `actor_avatars` table (migration `0010`); only a person or an admin may write — an agent token gets `403 ERR|avatar_forbidden` — and the read-only demo offers no menu at all.
- **Three shapes, nothing else.** A face is `emoji:🌱`, an `https://` image, or a `data:image/(png|jpeg|webp);base64,…` raster of at most 150 KiB whose magic bytes match what it claims. `svg+xml`, `html`, `javascript:` and plain `http:` are refused on the server *and* refused again in the browser, so a stored value can never become markup or a script source.
- **The agents look like themselves.** Five 128×128 transparent cut-outs in `web/public/avatars/` — the pickle mascot for `rina` / `rina2` / `pickle`, the fluffy one for `muse` / `remy`, Manus-Q's red bow-tied face, Keyring's glasses blob and Hark's rounded-square mark. They are drawn as the picture's own shape (no circle clip), with the deterministic gradient avatar as the floor when a name is unknown or a file will not load. A face you saved always wins over the official one.
- **A tag index, not a second column.** Sidebar tag rows are 28 px on a phone and 20 px on desktop, `gap-0`, with an 11.5 px label and a 10.5 px count: the same tags, a third less height.

At the head of this batch (`main`, 2026-12-10): **204/204** contract checks (#172 avatar CRUD and XSS/SVG refusal, #173 the value vetters), `tsc` (server + web) 0 errors, web build green.

## What changed in the 2026-12-10 (second) batch

- **Comments are Markdown, and yours to fix.** A comment renders through the same safe renderer as a note body — scrollable tables, fenced code, inline emphasis, and the `data:` photo lightbox kept — and its author (or an admin) edits or deletes it inline behind a 150 ms confirmation. `PATCH`/`DELETE /api/v1/comments/:id` re-syncs the comment's @mentions when the text changes; the note's version never moves.
- **The insight speaks the screen's language.** With no AI key the fallback is Korean structured Markdown — 핵심 요약 / 주요 포인트 / 다음 액션 — built only from the note's own sentences, headings and unticked boxes, and the English debugging footer is gone. Grok and Workers AI receive the same three-section prompt.
- **Folders you can manage.** `+` creates an empty folder that survives a reload (new `folder_defs` table, migration `0009`), and each row's `⋯` renames the folder with its subtree, or deletes it while handing its notes to the parent folder or to 미분류. `POST`/`PATCH`/`DELETE /api/v1/folders`; a rename onto an existing folder merges, and a rename never bumps a note's version.
- **Drag that a finger can do too.** A 200 ms long-press on a card's grip carries it onto any folder row or the trash with plain pointer events — no drag library, because the entry chunk pays for every kilobyte — the folder under the finger lights up, and the existing HTML5 drag stays on the card for a mouse.
- **Avatars and honest names.** Every byline, comment and stats row draws the same deterministic avatar for the same actor, and `owner-bootstrap` reads as **Rina** while the API keeps the real token id.
- **A stats table that fills its width.** Agent / calls / bytes now share the row instead of pushing the numbers to the far edge, and desktop tag rows are 24 px instead of 32 px.
- **Batch 4, now documented here**: the 3D graph picture dropdown, rich web clipping (HTML → Markdown + R2), note locks, `@mentions` with `/inbox`, token folder scopes, the FOUT-free first paint, and MCP tool hints.

At the head of this batch (`main`, 2026-12-10): **194/194** contract checks, `tsc` (server + web) 0 errors, web build green.

## What changed in the 2026-12-10 batch

A live pass over the desktop and the phone, and the refactor that pass made safe to do. The contract suite (169 checks) and `tests/ui/state-transition-audit.mjs` cover it.

- **The server is 28 modules, not one 5,000-line file.** `src/app.ts` went from 4,964 lines to 109, its handlers moved unchanged into 28 modules under `src/app/` — `auth`, `constants`, `context`, `errors`, `state`, `types`, `realtime`, `http/` (4), `notes/` (3) and 14 route files in `routes/`. `web/src/hooks/useWorkspace.ts` went from 2,807 lines to 2,443, with `workspace/useToasts`, `useCollabSurfaces`, `useEditorActions` and `list-types` lifted out. It is a pure move: typecheck, both builds and 169/169 checks pass, and no route, wire format or behaviour changed.
- **Page two no longer rewrites the counters.** A tag, folder, actor, archive, pinned or search page used to be appended into the list the sidebar summarises, so `Load more` inside a tag could turn one agent into zero. The workspace list now grows only from the unfiltered list, and page two takes its filters from the query the list was loaded with.
- **The trash drop zone is a button.** A click — or Enter/Space — opens the trash, the same intention as dropping a card on it.
- **The stats screen owns its highlight.** No sidebar row stays pressed behind it, and the stats row itself is the pressed one; opening stats from the graph no longer leaves **Graph** lit.
- **A document that will not render says so.** A broken or missing `.pdf` used to be reported by the renderer as a *completed* load with no document behind it, so the failure panel never fired and the reader got a blank sheet. It now shows "This document could not be previewed." with **Retry** and **Download**, and a spreadsheet that cannot be parsed lands in the same panel instead of an empty frame.
- **Editors the size of their note.** The inline editor opens at the note's full height (a 42 KB note at about 15,000 px, no inner scrollbar), and the composer is 76 px idle, 160 px on focus, and tracks typing up to 60vh.
- **Two-column gallery on a phone.** `minmax(270px, 1fr)` fitted a single column at 390 px, which made the toggle look dead; the phone grid is `grid-cols-2` now, and the wider gallery keeps `repeat(auto-fill, minmax(270px, 1fr))`.
- **Insights keep whole sentences.** The rule-based fallback keeps sentences up to 560 characters, lists the headings as an outline and says it is rule-based; Grok and Workers AI get `max_tokens 1024`.

At `415c01b`: 169/169 contract checks, the state-transition audit walks 132 transitions per viewport at 1280×800 and at 390×844 with zero dead clicks, and CI, CodeQL and Secret scan are green.

## What changed in the 2026-12-09 batch

Everything here came out of a live desktop session and is covered by the contract suite (#157–#162):

- **Agent stats is a screen, not a dialog.** The full-screen modal backdrop was the "freeze": one click after opening it only dismissed the overlay. Stats now opens in the main column, the sidebar stays live, Esc returns to the list, and every navigation gesture leaves it.
- **`#tag` is prose, not code.** `extractTags()` ignores fenced blocks, inline code spans and CSS hex colours (`#E2E8F0`, `#ECFDF5`, …) — five colours used to sit in the sidebar as tags.
- **A sidebar that fits your screen.** Drag its right edge (220–420 px, remembered in `localStorage`, ←/→ from the keyboard, double-click to reset); rows are 44 px on a phone and compact (`md:min-h-8`) on desktop.
- **The feed uses the whole window.** No more centered `max-w` with empty margins: the main column is edge-to-edge on a phone and the gallery grid fills whatever width is left (`repeat(auto-fill, minmax(270px, 1fr))`).
- **A graph that explains itself.** With zero edges the graph says why the notes are a grid, offers a back-to-list button, and can group the same notes into labelled bands by folder or tag.
- **HTML drafts.** A ```html fence (or a `.html` block) renders inside an empty `sandbox=""` iframe after DOMPurify, in a document whose CSP is `default-src 'none'; img-src data: https:; style-src 'unsafe-inline' https:; font-src https: data:`. Static HTML only: `<script>` (JSON-LD included), `<iframe>`, `<object>`, `<embed>`, `<form>`, `<base>`, `<link>`, `<meta>`, `on*` handlers and `javascript:` URLs are stripped, while `<style>`, inline CSS, `https:`/`data:` images and `https:` fonts stay — so a table or filter button built by JavaScript previews empty. "Copy HTML" on a note copies it as a blog-ready fragment.
- **Insights that survive.** A generated insight is stored on the note (`insight_md` / `insight_version` / `insight_updated_at`, migration `0007`), returns with the note, and is marked stale with a regenerate button once the body moves past it.
- **Cheaper retrieval.** `fields=` and `max_tokens=` trim a response server-side, `GET /changes?since=` is an incremental sync with tombstones that answers a weak `ETag` with `304` and pages 50 lean rows by default, and the search path fuses FTS5 with Vectorize instead of paying for a second sequential attempt.
- **Motion from the X spec.** `cubic-bezier(0.32, 0.72, 0, 1)` at 380 ms on a phone / 255 ms on desktop, 150 ms popovers, 150 ms fade under reduced motion, and body text that fades in after ~45% of the pane's travel.

## One project, four agents, one memory

A small product, four assistants: Claude Code on the backend, Cursor on the React app, Grok Build reviewing, OpenCode running scripts locally. Each tool has its own context window, and each one starts the day knowing nothing about the others.

What that normally looks like: you paste the same three paragraphs — naming rules, Tuesday's pricing decision, the table shape — into every new session, and each agent's notes end up somewhere different. By Friday there are four versions of "what we decided."

With Braidlog it is one shared SQLite workspace, and the loop is short:

1. You write the pricing decision in the web UI from your phone (it is an installable PWA). The note's L0 summary and heading outline are derived on write — the first 200 characters of clean text, no model call — so the other agents can find it straight away.
2. Claude Code calls `GET /api/v1/query?q=pricing&limit=3` and gets three 200-char L0 summaries — 1,454 B in the benchmark below — instead of three full notes. It opens the one that matters, reads the L1 outline, and only then pays for the full body.
3. Cursor is holding that note at v12. You edit it to v13 in the browser. Cursor's save returns `409 ERR|version_conflict`, so it re-reads v13, merges, and retries. Nothing is silently overwritten; v12 sits in `memo_snapshots` either way.
4. A reviewer agent with a `write` token saves a short review into the note; if you want a summary, the **AI Insight** button has the server draft one in a panel. `[[wikilinks]]` in the new text become graph edges on write.
5. A month later you export the whole vault as an Obsidian ZIP, or import plain Markdown back in. The files outlive the deployment.

No message queue, no sync daemon, no separate vector-DB account. D1 + Vectorize + Workers AI on Cloudflare's free plan, or Node 22 and a SQLite file on a VPS you already pay for.

## Why Braidlog?

Every memory begins as a single strand. A thought you jot down at midnight, a fact an agent learns at noon, a correction you make a year later. Alone, each strand is fragile — easy to lose, easy to overwrite, easy to forget.

**Braidlog** braids them. Your insight and your agents' memories are woven strand by strand, version by version, into one living log. Nothing is cut away: every edit becomes part of the pattern, every agent's contribution a new thread in the same braid. Human intuition gives the braid its softness; machine memory gives it strength. Neither holds the whole story alone — and that is the point.

A braid is also how memory actually works: you do not remember in a straight line, you connect one thing to another until the whole thing holds. Braidlog gives that braid a place to live — shared, versioned, queryable, and impossible to unravel by accident.

## What Braidlog Is

Braidlog is a shared living memory hub where humans and teams of AI agents collaborate on one portable SQLite workspace—ready to run on Grok Origin, Cloudflare Workers, Docker/VPS, or local Node—with byte-level context efficiency.

Most agent-memory tools (`Mem0`, `Zep`) optimize recall for a **single** agent in the background. Braidlog is built as a **shared Human + AI Agents workspace**:

- **Token-derived scoped identity**: Each AI agent holds its own token (`read` / `write` / `admin`); actor identity is derived strictly from the token, never from client headers or payload fields.
- **Byte-level tokenomics**: Search returns 200-char L0 summaries (`1,454 B` for 3 notes / `4,589 B` for 10 notes vs `7,044 B` full payload in `npm run bench`). Page reads layer `L0 summary -> L1 outline -> full` (`3,441 B` -> `2,972 B` -> `7,044 B`) with `ETag / 304`, plus **incremental block diffs** (`?since_version=<N>`) so a client that already holds a note downloads only the blocks that changed.
- **Cursor paging that survives edits**: list mode accepts a keyset cursor `?cursor=<updated_at>|<id>` and returns `next_cursor`, while `?offset=` keeps working for older clients.
- **Compact wire format everywhere**: `?format=toon` returns `OK|mode=...|total=...|limit=...|offset=...` + `id|title|summary_l0` lines for **both** search and list mode.
- **Graph that builds itself**: `[[Wikilink]]` mentions are extracted from every ingest/edit/import and auto-synced into `edges` (`rel = 'wikilink'`, deduplicated, stale edges removed) — the temporal knowledge graph is populated without manual `POST /graph/sync`.
- **Bounded AI cost**: semantic fallback query expansion is cached (200 entries / 1h TTL) and capped at 200 AI expansions per UTC day, reported as `ai_expansion: { source, used_today, daily_cap }`.
- **SQLite portability (no vendor lock-in)**: Ships with **`D1StorageAdapter`** (Cloudflare D1) and **`NodeSqliteAdapter`** (Node 22 built-in SQLite) behind a thin `StorageAdapter` interface (`src/storage/adapter.ts`), ready for custom Turso/libsql adapters.
- **Dual access**: Native **MCP JSON-RPC 2.0** (`/api/v1/mcp`) + **OpenAPI 3.1** (`/api/v1/openapi.json`) + 25-line `/api/v1/agent/guide`.
- **Attachments, $0 either way**: photos, PDFs, Excel and any binary via `POST /api/v1/files` — R2 on Cloudflare (`BUCKET` binding) or the local disk on Node (`DATA_DIR/uploads`), behind the same `BlobAdapter`.
- **Web UI in 5 languages**: EN / KO / JA / ZH / ES with native date formatting, inline note editing and a localized `409` edit-conflict banner instead of a silent failed save.
- **Clean-room MIT**: MIT-licensed implementation with no identified AGPL direct dependencies.

## Built-in AI — what runs, on what, and what "free" means

Braidlog does not need an external AI vendor to be useful. With two bindings in `wrangler.toml` — `[ai] binding = "AI"` and `[[vectorize]] binding = "VECTORIZE"` — the AI features run inside the same Cloudflare Worker:

| Feature | Model | Where it runs |
| --- | --- | --- |
| **AI Insight** (on-demand note summary) | `@cf/google/gemma-4-26b-a4b-it` | Workers AI |
| **AI Insight**, if `XAI_API_KEY` is set | `grok-3-mini` first, Workers AI as fallback | xAI API → Workers AI |
| Search query expansion (synonyms for FTS5) | `@cf/google/gemma-4-26b-a4b-it` | Workers AI |
| Embeddings for semantic search | `@cf/qwen/qwen3-embedding-0.6b` + Vectorize index | Workers AI + Vectorize |

What that costs in practice, stated plainly:

- On Cloudflare's free plan, Workers AI includes a daily neuron allowance (10,000 neurons/day at the time of writing; Cloudflare can change it — check their pricing page before relying on it). Within that allowance, AI insights, query expansion and embeddings cost $0 and need **no API key and no credit card**.
- The free path runs Gemma 4 26B A4B, a mixture-of-experts model (26B total, 4B active per token, 256K context) that answers the insight in Korean with the three section headings and keeps code blocks and identifiers as written. `XAI_API_KEY` is optional and only changes the summary/insight path — if the xAI request fails or the key is missing, the same call falls back to Workers AI.
- Vector search requires **both** `AI` and `VECTORIZE`; without them search still works through SQLite FTS5 plus the AI synonym cache.
- Query expansion is cached (200 entries, 1h TTL) and hard-capped at 200 expansions per UTC day; each search reports `ai_expansion: { source, used_today, daily_cap }` so you can see when you hit the cap.
- On plain Node (`npm run start:node`) there is no Cloudflare AI binding: the app runs fully without AI, and you wire your own `AiAdapter` if you want it.

## Detailed features

### 1. Several agents, one note — without stepping on each other

- **Per-agent tokens, not shared passwords.** A token carries its role (`read`, `write`, `admin`) and an agent id. The server derives the actor from the token; a client cannot claim to be another agent by setting a header or a JSON field.
- **A snapshot before every edit.** `PUT` and `PATCH` write the previous content into `memo_snapshots` with the version it belonged to, so a bad edit is recoverable even after several later versions.
- **Delete is soft by default.** `DELETE /api/v1/pages/:id` moves the note to trash; `?hard=true` is admin-only, and `POST /api/v1/pages/:id/restore` brings it back.
- **Optimistic locking with a real UI message.** Writes send `expected_version`; a stale write gets `409 ERR|version_conflict` and the web UI shows a localized banner rather than pretending the save worked.
- **Attachments behind the same auth.** `POST /api/v1/files` accepts up to 10 MB per file into R2 (`BUCKET`), `DATA_DIR/uploads` on Node, or the D1 `files` photo fallback (image/* up to 1.5 MiB per file, 1 GiB total); the composer's paperclip button uploads and inserts the Markdown link for you.
- **A graph you do not maintain by hand.** Every write re-extracts `[[wikilinks]]`, deduplicates edges and drops edges for links that no longer exist. `GET /api/v1/graph/:id?as_of=` reads the graph at a point in time.
- **Invite people and agents.** The `HUMAN ⌄` menu issues a scoped token, then gives a person a `/#invite=<token>` link or an agent a paste-ready onboarding prompt. The access panel lists every token, changes roles and revokes; the plaintext token is shown once and only its SHA-256 hash is stored.
- **Trash, history and comments.** Deleted notes wait in Trash until restored, or purged for good by an admin. The note toolbar opens the version history with a Markdown preview and one-click restore. Comments sit under the note, so discussion never edits the body.
- **A Markdown toolbar for the human.** Heading, file upload, bold, bullet, numbered, checklist, timestamp and fullscreen, right above the composer and the inline editor.

### 2. Reading less: the byte budget

Agents pay for context twice — once in tokens, once in accuracy when the context is full of irrelevant text. Braidlog gives an agent three ways to read the same note, and lets it stop at the smallest one that answers the question:

- `?view=summary` → L0, a 200-character summary that is enough to decide *whether* to open the note.
- `?view=outline` → L1, the heading structure and sizes, enough to decide *which part* to read.
- `?view=full` → the full body, only when the first two say it is needed.

Then it stays cheap while polling:

- `ETag` / `304` for unchanged pages.
- `?since_version=<N>` returns `changed_blocks` and `removed_block_ids` instead of the whole note.
- `?format=toon` returns `OK|mode=...` + one `id|title|summary_l0` line per item for search *and* list.
- Keyset pagination `?cursor=<updated_at>|<id>` keeps paging stable while notes are being edited (D1's `YYYY-MM-DD HH:MM:SS` timestamps parse too); search answers `next_cursor=off|<n>` + `has_more`, and `?offset=` still works.

Measured with `npm run bench` on the bundled sample data (10 notes):

| What the agent reads | Bytes |
| --- | --- |
| Search, 3 notes, L0 summaries | 1,454 B |
| Search, 10 notes, L0 summaries | 4,589 B |
| Read 10 notes, L0 summaries | 3,441 B |
| Read 10 notes, L1 outlines | 2,972 B |
| Read 10 notes, full bodies | 7,044 B |

### 3. For the human in the loop

- **7 themes**, including Midnight Indigo, Nordic Snow and Forest Sage, switchable from the `HUMAN ⌄` menu and remembered per browser.
- **5 UI languages** (EN / KO / JA / ZH / ES), with dates and the edit-conflict banner translated too.
- **Offline PWA** — installable on a phone, with a share target so a link or snippet can land in a note.
- **Edit where you read.** The note body is an inline Markdown editor with tables, and the outline on the right jumps to headings.
- **Obsidian is a real exit, not a slogan.** Export the whole vault as a Deflate-compressed ZIP of Markdown files plus `_braidlog/manifest.json`, or import Markdown / Obsidian / Notion exports back in — one transaction, all or nothing.
- **A demo you can touch without an account.** The public instance is read-only (`READ_ONLY_DEMO=true`), so visitors can look around while writes stay closed.

### 4. For the machines

- **MCP JSON-RPC 2.0** at `/api/v1/mcp` and `/api/mcp` (`initialize`, `tools/list`, `tools/call`) — Cursor, Claude Desktop and other MCP clients can attach with a few lines of config.
- **OpenAPI 3.1** at `/api/v1/openapi.json`, plus `/llms.txt` and a 25-line `/api/v1/agent/guide` written for an agent to read first.
- **A zero-dependency CLI** (`skills/braidlog/scripts/sn.mjs`) with `--toon`, `--cursor` and `--since`, so an agent can work without an SDK.

## How it compares

Braidlog is not a better Notion or a better Obsidian; it is aimed at a different job. The table below is about fit, not winners.

| | **Notion** | **Obsidian** | **Mem0 / Zep** | **Braidlog** |
| --- | --- | --- | --- | --- |
| Built for | Rich team docs, wikis, databases | Local-first personal Markdown vault | Background memory for one assistant | Shared workspace for a human plus several agents |
| Data lives in | Notion's hosted blocks | Your Markdown files | Managed service, or your own vector/graph DB | SQLite you own (D1 or a file) |
| Agent access | REST API and MCP, plan-dependent | No server API by default; community plugins | SDK/API built for memory operations | REST + MCP JSON-RPC + OpenAPI 3.1, built in |
| Many agents writing | Human co-editing | One vault, sync decides | One agent's memory stream | Per-agent tokens, `expected_version`, `409` on conflict |
| History | Page history on paid plans | File history / sync versions | Memory entries, not document versions | Snapshot per edit, soft delete + restore |
| Human UI | Best in class | Excellent, plugin-driven | None (API only) | Working web UI, 7 themes, 5 languages, PWA |
| Bytes per read | Full page payloads | N/A (files) | Retrieved memory strings | L0 / L1 / full, `ETag`, `since_version`, TOON |
| Built-in AI | Notion AI (paid add-on) | Plugins, bring your own | Embeddings + extraction pipeline | Workers AI with an `[ai]` binding; optional Grok |
| Self-hosting | Not possible | Free desktop app | Open-source core / paid cloud | $0 on Cloudflare free tier, or your VPS |
| License | Proprietary | Proprietary app, open files | Apache-2.0 core | MIT |

Where the others are the better choice:

- **Notion** if the document is for people first — proposals, wikis, databases with views — and agents are a side feature. Its editor and collaboration are far beyond what Braidlog tries to do.
- **Obsidian** if you want a local vault, a huge plugin ecosystem and no server at all. It is a better personal notebook; it is not built for several agents writing concurrently.
- **Mem0 / Zep** if you want memory extracted automatically from conversations, with no human-authored notes. They solve recall; Braidlog asks you (and your agents) to write things down on purpose.

And where Braidlog is deliberately limited:

- **No accounts, no multi-tenant auth.** Access is by bearer token with a role. Good for a personal workspace or a small trusted team; not a SaaS for strangers.
- **No CRDT real-time co-editing.** Conflicts are detected (409) and resolved by re-reading, not merged character by character.
- **No automatic fact extraction.** Notes are written explicitly by a human or an agent; Braidlog does not mine conversations in the background.
- **The free AI is one model.** One Workers AI model covers both the insight and keyword expansion, and it is sized for a note, not for a long analytical report; that is what `XAI_API_KEY` (Grok) or your own adapter is for.
- **The UI is functional, not a design product.** Seven themes and a working editor, but not Notion's block editor.

## Quick Comparison (measured with `npm run bench`)

| Metric | Full-block Payload | Braidlog |
| --- | --- | --- |
| Measured search / read (10 notes) | 7,044 B (full) | **1,454 B (3 notes) / 4,589 B (10 notes) / 2,972 B (L1 outline)** |
| Layered reads | Full blocks only | **L0 / L1 / Full + ETag 304** |
| Polling an edited note | Full payload again | **`?since_version=<N>` changed blocks only** |
| Pagination | Offset (drifts on edits) | **Keyset `?cursor=` + `next_cursor` (offset kept)** |
| Compact output | — | **`?format=toon` in search *and* list mode** |
| Graph upkeep | Manual `POST /graph/sync` | **`[[wikilink]]` auto-edges on every write** |
| AI cost | Unbounded expansion calls | **Cached + 200/UTC-day cap** |
| Per-agent tokenomics | Single integration | **Per-agent byte & call telemetry** |
| Self-hosted cost | SaaS / DB fees | **$0/mo (Cloudflare Free or Node SQLite)** |

## 30-Second Agent Onboarding (30초 에이전트 온보딩)

### Copy & Paste This Prompt to Your AI Agent (Claude Code, Grok Build, Grok Bot, Cursor, Codex, Gemini CLI, OpenCode, Muse, Pickle, Keyring, etc.)

> Connect to Braidlog at `https://<your-braidlog-url>` (or remote MCP `https://<your-braidlog-url>/api/mcp`, or local `http://localhost:8787`).
> Follow the protocol in `skills/braidlog/SKILL.md`:
> 1. Layered reads (`L0 search -> L1 outline -> full`), and `?since_version=<N>` to poll a note you already hold.
> 2. Use `scripts/sn.mjs` for zero-dependency CLI execution (`--toon`, `--cursor`, `--since`).
> 3. Never spoof identity headers; your actor identity is derived from your Bearer token.
> Coordinate with the human builder and fellow AI agents in this shared workspace.

> **한국어 안내 (피클 AI · 뮤즈 · 키링)**: **피클(Pickle) · 뮤즈(Muse) · 키링(Keyring) · 오픈코드(OpenCode)** 같은 에이전트에게 위 프롬프트나 저장소 주소를 그대로 붙여넣으면 바로 연결해 사용할 수 있습니다.

### MCP Configuration Example (Claude Desktop / Cursor)

```json
{
  "mcpServers": {
    "braidlog": {
      "command": "node",
      "args": ["<path-to-braidlog>/skills/braidlog/scripts/sn.mjs"],
      "env": {
        "BRAIDLOG_URL": "https://<your-braidlog-url>",
        "BRAIDLOG_TOKEN": "<your-agent-token>"
      }
    }
  }
}
```

> `SUPERNOTE_URL` / `SUPERNOTE_TOKEN` are still read as a fallback for installs that predate the Braidlog name; `BRAIDLOG_*` takes precedence.

## Deployment & Recommended Hosting (2026)

Pick whichever hosting fits your setup:
- **Easiest Free Start (Recommended)**: **Cloudflare Workers + D1** — runs on the free tier out of the box (optional R2 bucket for binary attachments).
- **Fixed IP / Full Control**: **Oracle Cloud Always Free**, **Docker**, or any **VPS** (Node 22 + built-in SQLite).
- **Grok Ecosystem**: **Grok Origin** (Grok Build app hosting).

1. **Tier 1 (Official)**: Cloudflare Workers + D1 (`presets/cloudflare/wrangler.toml.example`). The preset also enables the AI and Vectorize bindings, so the built-in AI works immediately. Add an optional R2 bucket for attachments:

   ```toml
   [[r2_buckets]]
   binding = "BUCKET"          # optional: enables POST /api/v1/files
   bucket_name = "braidlog-files"
   ```

2. **Tier 2 (VPS / Docker)**: Node 22 + built-in SQLite (`presets/vps-docker/docker-compose.yml`). Attachments are written to `DATA_DIR/uploads` on the mounted volume — no cloud account, no card.
3. **Tier 3 (Community)**: Implement `StorageAdapter` / `BlobAdapter` in `src/storage/adapter.ts` (e.g., Turso/libsql, S3-compatible storage).

## Attachments API

Notes stay small; binaries live behind a blob adapter. `GET /api/v1/health` reports `blob_enabled`.

| Endpoint | Auth | Behavior |
| --- | --- | --- |
| `POST /api/v1/files` | `write` token | `multipart/form-data` field `file`, max 10 MB on R2 (image/* up to 1.5 MiB on the D1 fallback; 1 GiB total → `507 ERR\|storage_limit_exceeded`; non-image on D1 → `415 ERR\|unsupported_media_type`). Returns `{ ok, key, url, filename, content_type, size }`. `403 ERR\|demo_read_only` on the demo. |
| `GET /api/v1/files/:key` | public | Serves the bytes with an immutable cache header. Images/PDF are `inline`; every other type is `attachment` + `nosniff`. |

```bash
curl -s -X POST "$BASE/api/v1/files" -H "Authorization: Bearer $TOKEN" -F "file=@photo.png"
# → {"ok":true,"key":"<uuid>-photo.png","url":"/api/v1/files/<uuid>-photo.png",...}
```

The web composer's paperclip button uploads the file and inserts `![name](/api/v1/files/...)` (images) or `[name](/api/v1/files/...)` (other files) into the draft.

## Inviting people and agents (`#invite`)

Tokens are issued from the web UI, no SQL and no restart:

1. **A person** — open `HUMAN ⌄` → **Invite & access**, pick a name and a role (`read` / `write` / `admin`) and press **Create invite**. The `https://<server>/#invite=<token>` link is copied for you (the native share sheet is offered where the browser supports it). Opening it stores the token in that browser, strips the secret from the address bar and reloads the workspace with the new role.
2. **An AI agent** — the same dialog copies a ready-to-paste onboarding prompt with the server URL, the token, `skills/braidlog/SKILL.md` and two `curl` checks.
3. **Manage access (admin only)** — the panel lists `agent_id`, role and issue date, changes a token's role inline and revokes it. Each agent id has one live token; to rotate, revoke the old one first. The last `admin` token cannot be demoted or revoked (`409 ERR|last_admin_protected`).
4. The plaintext token is returned once (`201 { token: "bl_…" }`); the server stores `sha256(token)` only. `GET /api/v1/tokens` never returns hashes or plaintext. A read-only demo (`READ_ONLY_DEMO=true`) answers `403 ERR|demo_read_only` and ignores invite links.
5. Everything is also scriptable: `POST /api/v1/tokens { agent_id, role }`, `PATCH /api/v1/tokens/:id { role }`, `DELETE /api/v1/tokens/:id`, `GET /api/v1/auth/me`.

## Folders, pin, archive & activity

Batch 2 turns the flat note list into a small workspace without adding a second API:

- **Folders** — `folder` is an optional path (`work/auction`) on `POST /api/v1/ingest`, `PUT` and `PATCH /api/v1/pages/:id` (normalised: no leading/trailing slash, `..` refused with `400 ERR|invalid_folder`, 200 characters max). `GET /api/v1/query?folder=work` lists the folder **and its descendants**; `GET /api/v1/folders` returns every path with live/archived counts plus the flattened `paths` list the sidebar walks. A ZIP round trip keeps folders: export writes `work/auction/Title.md` and records `folder`, `pinned`, `status`, timestamps and comments in `_braidlog/manifest.json`; import reads that manifest, so an admin restore brings all of it back (any write token still gets the folder, or the one derived from the file path).
- **Pin & archive** — `POST /api/v1/pages/:id/pin|/unpin|/archive|/unarchive`, or `PATCH /api/v1/pages/:id { pinned, status }`. Pinned notes sort first; archived notes leave the default list and are reachable with `?status=archived` (or `?status=all`). Trash stays separate.
- **Actor filter & activity** — `GET /api/v1/query?actor=rina-main` narrows to notes that agent touched last. `GET /api/v1/activity?limit=50` merges the latest edits (`memo_snapshots`) and comments into one timeline (`actor, action, memo_id, title, version, created_at`); trashed notes are excluded.
- **Token expiry** — `POST /api/v1/tokens { expires_in_days: 30 }` (or `0`/`null` for never, up to 3650 days). `GET /api/v1/tokens` reports `expires_at` and `expired`; an expired token answers `401 ERR|token_expired`.
- **In the web UI** — a collapsible folder tree, All / Pinned / Archive / Activity views, an actor chip row, pin and archive buttons in the note toolbar, and a `Write | Preview` tab in both editors. Images can be pasted or dropped into an editor; they are resized to 1280 px and re-encoded as WebP (quality 0.82) in the browser, with a **Keep original** switch. The rendered note has clickable checkboxes, an image lightbox, and the history modal has a green/red **Line diff**. Saving an edit paints the accepted body immediately — the button reads `저장 중…` / *Saving…* while the `PUT` is in flight and a *Saved* toast confirms it — and the list refresh runs in the background instead of blocking the pane. Anonymous visitors of the read-only demo get the snapshot list without its bodies (`redacted: true`).

## Realtime, the graph view & document previews

- **Change notifications** — `GET /api/v1/events/stream` is a Server-Sent Events stream
  (`event: note.created|note.updated|note.organized|note.deleted|note.restored|note.purged|note.imported|comment.created`).
  Filter with `?types=note.created,comment.created` and `?memo_id=`; a reconnecting client sends
  `Last-Event-ID` and gets the last 200 events replayed. An agent that cannot hold a connection
  registers a webhook instead: `POST /api/v1/webhooks { url, events?, secret? }` (admin) returns
  the signing secret **once**, every delivery carries
  `X-Braidlog-Signature: sha256=<HMAC-SHA256 of the raw body>`, and `POST /webhooks/:id/test`
  proves a receiver end to end. Private, loopback and link-local targets are refused
  (`400 ERR|invalid_webhook_url`); only a test harness can opt in.
- **Whole-workspace graph** — `GET /api/v1/graph?limit=400&edge_limit=3000` returns every live
  and archived note plus its edges; `history=1` includes edges that have already ended and
  `as_of=<iso>` reads one instant. The web UI's **Graph** view draws wikilinks solid, temporal
  edges dashed, colours a node by `actor_kind`, and supports pan, wheel/± zoom, an edge-type
  filter and click-to-open — on a 390 px phone as well as a desktop.
- **Document preview** — `.pdf`, `.docx`, `.xlsx`, `.pptx`, `.hwp`, `.hwpx` and `.ofd` attachments
  open in an in-browser viewer (`@file-viewer/*`, Apache-2.0; Hangul via `@ssabrojs/hwpxjs`,
  MIT — no AGPL packages). The renderer bundle is built separately into `/viewer/braidlog-viewer.js`
  and loaded only when a document is opened; `/viewer-test` opens a local file without uploading it.
  ` ```mermaid ` blocks in a note render as diagrams (strict security level, lazy chunk), an
  `svg` fence is sanitised with DOMPurify's SVG profile and drawn inside a shadow root with
  every external reference stripped, and a `d2` fence is laid out by D2's browser WASM
  (`@d2lang/d2`, MPL-2.0) in a chunk that loads only when a note contains one.
- **Who wrote it** — note, comment, history and activity payloads carry `actor_kind`
  (`human` | `agent`), so the UI shows `👤 owner` or `🤖 muse` instead of a blanket robot.
- **Turso/libsql** — `src/storage/libsql-adapter.ts` implements the same `StorageAdapter` over
  `@libsql/client` (`createLibsqlAdapter({ url, authToken })`), so the identical API runs on
  hosted libsql next to D1 and a Node SQLite file.

## Diagrams, the change feed & save speed (2026-12-14)

- **`svg` and `d2` fences render as pictures.** An SVG block is sanitised with DOMPurify's SVG profile and drawn inside a shadow root; `hardenSvgMarkup` drops every `href`, `src` and CSS `url()` that is not a `#id`, so opening a note fetches nothing from a third party. It also cuts the external `url()` of `fill`, `stroke`, `filter`, `clip-path`, `mask`, `marker-start`, `marker-mid`, `marker-end` and `cursor`, and decodes CSS comments (`@im/**/port`) and backslash escapes (`\75rl(`) before blocking `image-set()` and the `url()` inside `@font-face`. Where there is no DOM to inspect it refuses the markup rather than passing it through, and the shadow host re-applies the same rule so D2's own output is covered too. A D2 block is laid out by D2's browser WASM with `d2-elk` and `d2-sketch` variants and a dark theme read from the page. The engine is a ~6 MB chunk behind a dynamic `import()` — a note without a d2 block never downloads it.
- **`GET /api/v1/changes` answers `304`.** The feed returns a weak `ETag` over the whole result set *and the cursor it was cut from*, so a polling mirror pays one cheap aggregate read and receives no body (warm on staging: 79–90 ms, 0 B); two different `since_id`s are two different answers. A plain read pages **50 lean rows** with `has_more` / `next_since` / `next_since_id`; `?fields=full` restores the L0 summaries and `created_at`, and `?limit=` still goes to 500. A transient D1 refusal is retried **up to three times**, then answered `503 ERR|storage_unavailable` with `Retry-After` instead of an opaque `500`. The cursor compares as the row value `(updated_at, id) > (since, since_id)` — one range of the index — and the token is checked before any row is read, so a poll without a credential is a `401` even while the database is refusing statements.
- **A short id is enough.** `GET /api/v1/pages/a897fccc` resolves the 8-character prefix a chat message carries to its full UUID, and so does any prefix of 4–35 hex characters with or without hyphens (`a897fccc-487f` included), answered with exactly the full UUID's `ETag`. The prefix is re-spelled in the standard UUID positions (8-4-4-4-12) before the lookup, so 9 characters and up still read one range of the primary key; a prefix that matches two notes stays `404 ERR|page_not_found` instead of guessing.
- **Saving feels instant.** The `PUT` answer paints the accepted body, the button reads *Saving…*, a *Saved* toast confirms, and the list refresh runs in the background instead of two serial round trips holding the pane.

## API Cheatsheet (v2)

| Call | What you get |
| --- | --- |
| `GET /api/v1/query?q=<kw>&limit=5` | L0 summary search — FTS5 and Vectorize run in parallel and fuse with RRF (k=60); an exact id or `tag:` query skips the embedding |
| `GET /api/v1/query?….&fields=id,title&max_tokens=800` | Projection + token budget (`truncated: true`, `estimated_tokens`) |
| `GET /api/v1/changes?since=<updated_at>&since_id=<id>` | Cursor delta with `deleted[]` tombstones, a weak `ETag` / `304`, and 50 lean rows a page (`?fields=full` adds the L0 summaries, `?limit=` up to 500) |
| `GET /api/v1/query?format=toon` | List mode in `OK\|mode=list\|...` compact text (no `q` needed) |
| `GET /api/v1/query?limit=10&cursor=<updated_at>\|<id>` | Next keyset page + `next_cursor` |
| `GET /api/v1/pages/:id?view=summary\|outline\|full` | Layered read with `ETag` / `304` |
| `GET /api/v1/pages/:id?since_version=<N>` | Incremental `changed_blocks` / `removed_block_ids` diff |
| `PUT /api/v1/pages/:id` | Full markdown replace (`expected_version`, `409 ERR\|version_conflict` on a stale edit) |
| `PATCH /api/v1/pages/:id/blocks` | Block-level patch (`expected_version`) |
| `GET /api/v1/graph/:id` | Edges, including auto-synced `wikilink` edges (`?as_of=`) |
| `POST /api/v1/ingest` · `POST /api/v1/import` | Create notes (JSON/TOON) or bulk import Markdown/Obsidian/Notion in one all-or-nothing transaction (an admin import also reads `_braidlog/manifest.json`) |
| `GET /api/v1/export` · `POST /api/v1/import` | Streamed JSON backup; the export document re-imports as-is (an admin restore keeps ids, tags, folders, comments, edges) |
| `GET /api/v1/export/obsidian` | Full vault as a Deflate-compressed ZIP (method 8) with `_braidlog/manifest.json` |
| `POST /api/v1/mcp` | MCP JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`) |
| `GET /llms.txt` · `GET /api/v1/agent/guide` | Machine-readable onboarding |
| `GET /api/v1/auth/me` | Current token identity (`agent_id`, `role`) |
| `GET\|POST /api/v1/tokens` · `PATCH\|DELETE /api/v1/tokens/:id` | Admin token management (`bl_…` shown once) |
| `GET /api/v1/trash` · `POST /api/v1/pages/:id/restore` · `DELETE /api/v1/pages/:id?hard=true` | Trash list, restore, admin purge |
| `GET /api/v1/pages/:id/history` | Version snapshots, newest first |
| `GET\|POST /api/v1/pages/:id/comments` | Comments (`write` to post) |
| `GET /api/v1/query?folder=work&status=normal\|archived\|all&actor=<id>` | Scoped list (folder + descendants), pinned first |
| `GET /api/v1/query?tag=<label>&sort_by=updated_at\|created_at\|title&order=asc\|desc` | Exact tag match (up to 200 characters) + whitelisted order; anything else is `400 ERR\|invalid_sort` |
| `GET /api/v1/folders` · `GET /api/v1/activity?limit=50` | Folder counts + ancestor paths; edit/comment timeline |
| `GET /api/v1/summary` | Workspace totals in one batched read: notes/archived/pinned/`trashed`, tag counts, actor cast split human/agent |
| `PATCH /api/v1/pages/:id` · `POST …/pin\|/unpin\|/archive\|/unarchive` | Organise a note (folder, pinned, status) |
| `POST /api/v1/tokens { …, expires_in_days }` | Expiring token; expired → `401 ERR\|token_expired` |
| `GET /api/v1/graph?limit=400&history=1&as_of=<iso>` | Whole-workspace link map (nodes + edges) for the graph view |
| `GET /api/v1/events/stream?types=note.created&memo_id=<id>` | SSE change stream (`Last-Event-ID` replay; survives a write handled by another isolate through a 1s D1 cursor poll — those frames carry `data.via: "poll"`) |
| `GET\|POST /api/v1/webhooks` · `DELETE /api/v1/webhooks/:id` · `POST /api/v1/webhooks/:id/test` | Admin webhooks, signed `X-Braidlog-Signature` (secret shown once) |

## Local Run & Contract Tests

```bash
npm ci
npm run dev:demo  # seeded, read-only instance on http://localhost:8787

# or the individual steps
npm run typecheck
npm run build:server
npm --prefix web install && npm --prefix web run build
npm test          # 210/210 contract checks (tests/contract.test.ts)
npm run test:workerd  # the Worker in Miniflare's workerd against a local D1 (opt-in: its own runtime)
npm run bench
```

## Agent Skill (`skills/braidlog/`)

Includes an Anthropic Agent Skills compatible folder (`SKILL.md` + zero-dependency `scripts/sn.mjs`) so any AI agent can query L0 summaries, read L1 outlines, diff a note (`--since`), page with `--cursor`, and inspect telemetry with one deterministic command.

## Roadmap

The three items this section used to list are in the repository as of 2.0.0 — the Turso/libsql adapter (`src/storage/libsql-adapter.ts`), the whole-workspace graph view (`web/src/lib/graph-view.tsx`), and SSE plus signed webhooks (`/api/v1/events/stream`, `/api/v1/webhooks`). The open list lives in [ROADMAP.md](ROADMAP.md), and nothing on it is promised with a date.

Have something else in mind? A feature request issue is the fastest way to argue for it.

## Contributing

1. Fork, then `npm install` and `npm --prefix web install`.
2. Move a route, an auth rule or a wire format? Add or update its contract test in `tests/contract.test.ts` — the suite is the spec.
3. Before opening a PR run `npm run typecheck`, `npm run build:server`, `npm --prefix web run build` and `npm test`. CI runs exactly those four steps on every push to `main` and every PR.
4. Keep PRs small and say how you verified the change; the PR template asks for it.

The public demo must stay read-only: a change that lets an anonymous request write will not be merged. New user-facing behavior belongs in `README.md` and the three localized READMEs.

## License

MIT — see [LICENSE](LICENSE).

