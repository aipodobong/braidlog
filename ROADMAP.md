# Braidlog Roadmap

> Last updated: 2026-12-14 (the six-agent QA patch: a 9–35 character short id, the SVG hardening
> network escape closed, the change-feed boundary — auth before the read, the cursor in the `ETag`,
> a row-value cursor — and the save/search races in the hook. `tsc` 0 errors, web build green,
> **275/275** checks passing; the ×624 QA sweep record below stays **not applied**)

## Six-agent QA patch — delivered 2026-12-14

`tsc` (server + web) 0 errors, the web build is green, and the suites are **275/275 passing**
(263 before this patch + 12 new checks: 5 backend, 4 DOM, 3 frontend source contracts). Deployed to
`braidlog-staging` and verified with live HTTP against the deployed worker.

1. **A short id works past eight characters (하크 P1)** — ✅ `resolveMemoId` used to compare the
   prefix with the stored column as typed, so only the first 8 characters could ever match; the
   ninth character of the stored id is a hyphen. The prefix is now re-spelled in the standard UUID
   positions (`8-4-4-4-12`) after its dashes are dropped (`a897fccc487f` → `a897fccc-487f`), and read
   as `id >= prefix AND id < prefix || U+FFFF` with a confirming `LIKE prefix%`: one range of the
   primary key, for 4, 8, 9, 12, 20 and 35 characters alike, with or without hyphens, answering the
   same `200` and the same `ETag` as the full UUID. An ambiguous prefix is still `404`.
2. **An SVG note cannot phone home (네온 FAIL)** — ✅ the hardening pass now also cuts the external
   `url()` of `fill`, `stroke`, `filter`, `clip-path`, `mask`, `marker-start`, `marker-mid`,
   `marker-end` and `cursor` (a same-document `url(#g)` and a plain colour survive), and it decodes
   CSS escapes and strips comments before the rules run, so `@im/**/port` and `\75rl(` are caught,
   with `image-set()` neutralised whole (its quoted URL never says `url()`) and `@font-face`
   sources killed by the same `url()` rule. Without a `document` it now answers `""` instead of
   returning the markup unread, and `ShadowSvg` re-hardens what it is handed, so the D2 renderer
   takes the same path. Pinned by 4 jsdom checks that drive the real functions.
3. **The change-feed boundaries hold (네온 WARN)** — ✅ authentication is awaited **before** any row
   is read, so a request without a credential is `401` even while D1 is refusing statements (it
   used to surface as `503`); `actorSet()` is inside the retry boundary too; only a transient
   storage error becomes `503` — anything else rethrows as the bug it is; `etagFor` carries
   `since_id`, so two cursors with an empty page are two different validators; and the cursor is
   the row value `(updated_at, id) > (?, ?)` in both the feed and the SSE poll, one index range
   instead of an `OR` the planner has to de-duplicate.
4. **The save and search races close (네온 WARN)** — ✅ `setEditing(false)` sits inside the
   `openNoteIdRef` guard, so a save that answers after the reader opened another note no longer
   shuts that editor; `editSavingRef` refuses a second `PUT` while one is on the wire; and
   `loadList` reads `searchTermRef.current`, so the list reloads with the term on screen now, not
   the one captured when the button was pressed.
5. **Docs** — ✅ the retry wording in `README.md`, `README.ko.md`, `README.ja.md`, `README.zh.md`
   says "up to three times" (the code's `attempts = 3`), the `ja`/`zh` change-feed sentences were
   rewritten in native style (no more `预发热态`, no full-width `〜` in a number range), `/llms.txt`
   names the same-millisecond boundary and the `since_id` rule, and `/api/v1/openapi.json` gained
   a `/api/v1/changes` path (it had none) plus the short-id form of `{id}`.

**Live on staging** (`braidlog-staging`, deployed 2026-12-14 04:45 KST):

- `/api/v1/pages/` for the note `a897fccc-487f-…` answers **200** with the same
  `ETag: "v1-2026-12-12T20:12:09.648Z-"` for all of `a897`, `a897fccc`, `a897fccc4`,
  `a897fccc487f`, `a897fccc487f49c5a863`, the full 32 hex characters, `a897fccc-487f` and
  `A897FCCC`.
- `/api/v1/changes` without a credential is **401**; a plain read is 200 in **144 ms / 15,746 B**
  (43 items), the same call with `If-None-Match` is **304 in 94 ms / 0 B**, two different
  `since_id`s with an empty page carry different ETags, and the `(updated_at, id)` pair pages
  rows that share one millisecond.
- A staging note holding `fill="url(https://evil.example.com/fill)"`, `filter`, `@import`,
  `\75rl(`, `image-set()` and an `@font-face` source was opened in the real browser (Chrome,
  390 px-capable session, signed in as a temporary read-only token that was revoked afterwards):
  the shadow markup came back as `fill="none"`, `filter="none"`, `style="fill: none"`,
  `@font-face { … src: none }`, with `fill="url(#g)"` kept — and **0 of the page's 30 resource
  requests** went to `evil.example.com`.
- The six temporary QA notes (`2b64403a`, `c6ea42aa`, `8e849141`, `30d991f7`, `2bd777b5`,
  `a09cdaed`) and the probe note were purged with `?hard=true`.

## Diagram rendering, change-feed `ETag` & instant save — delivered 2026-12-14

`tsc` (server + web) 0 errors, the web build is green, and the suites are **263/263 passing**
(249 before this batch + 8 backend + 6 frontend source contracts). Deployed to
`braidlog-staging` and verified live in a real browser.

1. **`GET /api/v1/changes` stops failing intermittently** — ✅ authentication is checked before the
   data read (a missing credential is a `401`, never a `503`), a statement D1 refuses while a fresh
   isolate runs its schema DDL (`D1_ERROR` / `database is locked` / a lost connection) is retried up
   to three times, and a failure that survives the retry answers `503 ERR|storage_unavailable` with
   `Retry-After: 2` instead of an opaque 41-byte `500`. The actual error is logged as
   `changes_read_failed`.
2. **The feed is smaller and conditional** — ✅ a weak `ETag` over `(count, MAX(updated_at))` plus
   `If-None-Match` answers `304` with no body; a conditional poll is one parallel
   auth+aggregate round trip. Live on staging: plain read **85,496 B → 15,809 B** (43 items,
   81.5 % smaller), 304 **0 B in 79–90 ms** warm. The default page is **50 lean rows**
   (`id, title, tags_json, version, last_actor, updated_at, folder, pinned, status`) with
   `has_more` / `next_since` / `next_since_id`; `?fields=full` restores `summary_l0` +
   `created_at`, `?limit=` still goes to 500. `since_id` makes the cursor the `(updated_at, id)`
   pair, so a bulk import that writes one millisecond cannot drop rows at a page boundary.
3. **A short note id resolves** — ✅ `GET /api/v1/pages/a897fccc` (the 8-char prefix a chat message
   carries) is looked up without a second query and served as its full UUID with the same ETag; a
   full UUID never costs a query, and an ambiguous prefix stays `404 ERR|page_not_found` instead of
   guessing. Live: `a897fccc` → **200** with `a897fccc-487f-…` (the 9–35 character forms came with
   the QA patch above).
4. **`svg` and `d2` fences render as pictures** — ✅ `DOMPurify` SVG profile
   (`USE_PROFILES: { svg: true, svgFilters: true }`, no `script`/`foreignObject`) →
   `hardenSvgMarkup` (only `#id` references survive; `@import` and non-fragment `url()` are
   stripped) → Shadow DOM host (`web/src/lib/svg-block.tsx`). `d2` renders through
   `@d2lang/d2` 0.4.0 (MPL-2.0) behind a dynamic `import()` — a 5.98 MB lazy chunk that no note
   without a d2 block downloads — with `d2-elk` / `d2-sketch` variants and theme 200 in dark mode.
   Verified on staging: SVG in its shadow root, D2 drawing `배포 파이프라인` (title, 3 nodes, the
   dashed `change feed` edge) under the page CSP (`worker-src blob:`, `wasm-unsafe-eval`).
5. **Saving a note feels instant** — ✅ `handleSaveEdit` paints the `PUT` answer
   (`cache.setDetail` + `setDetail`) instead of re-reading the note, shows `저장 중...` on the
   button (`aria-busy`) and a `저장되었어요` toast, and refreshes the list in the background
   (`void loadList(search)`) — the two serial `await openDetail` / `await loadList` round trips are
   gone. Verified live: save → toast + `v1 → v2` in the same frame.
6. **Docs** — ✅ `README.md`, `README.ko.md`, `README.ja.md`, `README.zh.md` each carry a native
   section for this batch plus the `/changes` API row, and `/llms.txt` (generated in
   `src/app/routes/discovery.ts`) names the new feed behaviour, short ids and diagram fences.

## QA sweep ×624, E2E click-through & the patch queue — recorded 2026-12-12 (nothing applied)

`main` is still `5b8ff6a`. 624 QA rounds ran against that HEAD and a staging instance from a
separate checkout and left **69 patch drafts** — 67 QA patches (1,582,123 B) plus two split drafts
(5,897 B), **1,588,020 B in total** — none of them applied: no commit, push, deploy or D1 migration
came out of that work. This section is the record, so the next batch starts from measured numbers
instead of re-deriving them.

**Where the suite stands**

- At `5b8ff6a`: **210/210** checks, `tsc` (server + web) 0 errors, web entry 261,964 B (gzip 79,160 B).
- Round 331 re-ran everything: 125 files, **1,620 checks → 870 pass / 750 fail**, with **0 regressions
  in the original 210/210**. Most failures are missing features, low severity, or the same root
  repeating, so they collapse into roughly **30–40 fix units** (an estimate, not a count).
- The **105 failures (7 high / 40 medium / 58 low, 0 critical)** belong to **rounds 1–23 only** and are
  not the sweep total; later rounds accumulated per-batch pass/fail without re-deduplicating.
- Critical/blocker across all rounds: **0**.
- Four repeating root patterns: check-then-insert races answering 500, missing NaN/type/integer guards
  on query input, secondary input points that skip the URL-scheme check, and no validation on settings
  or slug input.
- Fixed per-request tax dominates performance: on `/blog`, 21 of 24 D1 operations were DDL.

**What the drafts already measure (local rehearsal)**

| Draft | Before → after |
| --- | --- |
| Second fuzz pass (1,263 requests) | 5xx **126 → 0** |
| Graph payload · SQL · handler median | 1,906,914 → 580,594 B (**-70%**) · 110.5 → 14.4 ms (**-87%**) · 360 → 106 ms |
| Blog SSR dark-mode contrast | 1.93–3.75 → **5.17–12.02** (all AA pairs) |
| 320 px horizontal overflow, 3 skins | 12 / 88 / 121 px → **0 px** (390 and 1280 also 0) |
| Blog warm request, schema memoization wired | SQL 12 / DDL 9 → **SQL 3 / DDL 0** |
| `history` list response | 4.33 MB → 1,161 B |
| Telemetry writes | 1 INSERT per request → **14 per batch, 1 statement** |

The second fuzz pass pinned today's 500s to input that reached SQL or a decoder unchecked: publish
and blog-settings payloads, an unauthenticated `/p/:slug` decoding twice, and oversized
`series_part`/`total` values polluting rows so `/rss.xml` and `/sitemap.xml` failed downstream. The
security-specific findings (agent-scope and URL-scheme gaps) stay in the internal QA report rather
than being spelled out on a public repo before they are fixed.

**Rehearsal numbers, cited separately** — A–E at the full max combo: 30 files **326/326** (the only
honest citation for "all patches"); the earlier combo including 261–263: **299/299**; including 221:
**282/282**. Apply either the single `576` on clean `5b8ff6a` **or** `A→B→C→D→E→583` (or
`584+585+586`), never both — `141↔135~140`, `221↔212~214`, `268↔261~263`, `576↔A~E+583~586` and
`583↔584~586` collide. Migration numbers need a rename (`0012` is claimed twice; `614`'s `0011`
becomes `0014` in the full combo). None of it is verified against real D1 or a real deployment.

**E2E click-through (Playwright, local `5b8ff6a`, 1280×800 and 390×844)** — rounds 2–5: 312 clicks,
**349/356 checks pass**, 0 network 4xx/5xx. A signed-in staging pass: 104 clicks, 100/104.

- **[P1] `/p/shr_<token>` answers 404 to an anonymous browser.** `GET /p/:slug`
  (`src/app/routes/public-blog.ts`) looks the `shr_` slug up in `public_posts`, misses, and returns a
  plain 404 before the SPA fallback, so the share view never loads — while
  `GET /api/v1/public/pages/<token>` still answers 200, so token and data are fine and only the
  browser path is broken. Fix: return the SPA shell (or `next()`) for `shr_`-prefixed slugs on both
  `/p/:slug` and `/en/p/:slug`, plus a contract test that an anonymous `GET /p/shr_*` is 200 HTML.
- **[P3 ×6]** `/blog` has no empty-state copy; `/p/*` 404 is bare `Not Found`; unknown paths are
  soft-404s (200 + login screen); no loading indicator on first paint; the editor's collapse button
  is missing after expanding; closing search with Esc drops focus to `<body>` instead of the search
  button.
- **Limits found, not bugs to patch blind:** a non-admin cannot hard-delete its own note ("완전 삭제는
  관리자만 할 수 있습니다"), photo attach is disabled on staging for lack of an R2 binding, and one
  staging test note sits in the trash until an admin purges it.

**Retest gate** — 41 items / 42 rows, with `B1a` (header spacing, passing) and `B1b` (dead padding,
3 points) scored separately. Gate 0: while GitHub `main` is `5b8ff6a`, judge nothing and only record
the wait; on a new SHA, clone fresh and compare before → after. `build_sha` is a fixed string and is
not evidence of what was deployed.

**Still unverified** — 18 items (15 + 3, cited separately): the real environment (`npm audit`, real D1
contention and latency, DNS rebinding, whether the deployed commit matches), real browser and device
behaviour (non-PDF viewer, embeds, skin rendering, long Spanish labels, a full keyboard/screen-reader
pass, notch safe-area, iOS input zoom), 7 intent questions (O4 read isolation, the single-tenant
assumption, lock ≠ private, archived-post public-link policy, read-token history bodies, newsletter
finished-vs-hidden, account deletion), and 3 extras (unflushed telemetry tail, Worker app cache on an
env change, legacy plaintext share rows).

**Queued next (2026-12-13 00:00 batch)** — grouped by blast radius; the first two change what a
visitor or an admin can actually reach.

1. **P1 share path + guardrails** — `/p/shr_` SPA passthrough, centralised guardrails behind one
   URL-scheme gate, NaN/race hardening, `READ_ONLY` fail-closed, a `health` that no longer stays
   silent, the AI-failure cache that does not bake in, and the CSP embed fix.
2. **Performance & phone** — schema-memoization wiring (E1), deferred `katex` (-30.8% initial gzip),
   `B1b` safe-area, magazine-skin overlap (L1), the mobile delete button off-screen, graph node
   clipping, draft preservation.
3. **Blog SEO, stage 1 (zero cost)** — an in-app JS signal light in the publish modal (title 25–30
   Korean characters, meta description 70–80, body 1,500+, H2/H3, a first image with `alt`), a
   `[Copy SEO prompt]` button, and first-body-image extraction for `og:image`.
4. **E2E P3 ×6.**
5. **Blog SEO, stage 2 (agent-assisted)** — a `#seo-todo` queue button so an external agent can polish
   the text, generate a cover and fill `alt`, then mark `#seo-ready`; a generated SVG OG thumbnail for
   image-less posts (no LLM); optional BYOK polish.
6. **Platform** — one shared SSR Markdown parser (18/18 element parity), newsletter
   confirm/send/unsubscribe on a `MailAdapter` + queue + Cron, `audit_log`, graph paging at 10k notes,
   then the 58 low items.

## Public Blog Mode, SSR SEO, AdSense & Isolation — delivered 2026-12-12

`tsc` (server + web) is 0 errors, the web build is green, and the contract + public-blog suites were **208/208 passing** when this batch landed (**210/210** on today's `main`).

1. **Hard physical isolation & human-only publish (`public_posts`, `403`, PII guard)** — ✅ public blog routes (`/blog`, `/p/:slug`, `/en/p/:slug`, `/sitemap.xml`, `/robots.txt`, `/rss.xml`, `/ads.txt`) query only the dedicated `public_posts` / `blog_settings` / `blog_subscribers` / `blog_views` tables and never expose private `memos`. Only signed-in human owners can publish/unpublish (`403 ERR|public_blog_forbidden` for agent tokens), with an automatic PII/secret scan (`ERR|pii_detected`) before snapshotting.
2. **Video-first, image-second OG previews & rich link cards** — ✅ scans full note body/attachments (`video` → `og:video` + poster `og:image`, then `og:image`, then clean fallback) and sets `twitter:card` accordingly, plus SSRF-guarded `/api/v1/og` preview metadata.
3. **3 switchable visitor blog skins & SSR/SEO/AdSense** — ✅ visitors see a clean, workspace-chrome-free SSR page in **Modern Magazine**, **Tech / Docs**, or **Minimal Editorial** skin, with JSON-LD Article schema, canonical & `hreflang` (`/en/p/:slug`), `/sitemap.xml`, `/robots.txt`, `/rss.xml`, automatic `IndexNow` ping on publish, `/ads.txt`, CLS-safe AdSense slots (public pages only; workspace stays 100% ad-free), newsletter subscription, and workspace traffic analytics in `StatsView`.
4. **UI publish toggle & blog settings** — ✅ added public blog publish/unpublish modal and slug/excerpt/series controls in `NoteDetail.tsx` with 5-language `i18n` (`ko`, `en`, `ja`, `zh`, `es`).

## UI/UX, Podobong avatar, hashtag/image & editor stability — delivered 2026-12-12 (`d81c19c`)

`tsc` (server + web) is 0 errors, the web build is green, and the contract suite is **204/204 passing**.

1. **Owner (`Podobong`) default Pomeranian avatar & photo picker in `AvatarSettingsModal`** — ✅ `web/public/avatars/owner-pomeranian.png` is wired as the default avatar for `Podobong` (`owner-bootstrap` / `podobong`), and `AvatarSettingsModal` includes a built-in photo preset picker with transparent PNG support.
2. **Sidebar actor chip alignment & borderless design** — ✅ removed `rounded-full` / circular pill borders on `Sidebar.tsx` actor filter chips (`전체` and agent chips), replaced with borderless `rounded-lg` + `stitch-accent-soft` / subtle hover, centered `<Avatar />` + label (`inline-flex items-center gap-1.5`), and tight-cropped the 5 official avatar PNGs.
3. **Sidebar `미분류` count & `⋯` action menu** — ✅ `미분류` (`""`) displays its note count and a `⋯` menu for bulk-moving uncategorized notes or hiding `미분류` when count is 0.
4. **Hashtag extraction regex (`·` and `/` support)** — ✅ updated markdown hashtag extraction across server & web so middle-dot `·` and slash `/` (e.g. `#프로젝트·개발/etfrush`) stay intact as one tag.
5. **Desktop stats table compact density & layout** — ✅ tightened `md:` row height/padding in `StatsView` so agent usage rows fit cleanly without wide empty gaps.
6. **Desktop sidebar header single-row layout** — ✅ on `md:`, the account switcher sits on the right end of the `[Logo] 브레이드로그` row (`flex items-center justify-between`).
7. **Braidlog brand mark transparent cut-out & clickable home link** — ✅ `web/public/logo.png` and `web/public/favicon.png` use clean transparent cut-outs, and both logo + `브레이드로그` title link to the main home feed (resetting active filters).
8. **Image & screenshot sharpness** — ✅ raised image upload & proxy max width to `2048px` and WebP/PNG quality to `>= 90%`.
9. **`✨ AI 인사이트` delete, accordion collapse & hide empty `다음 액션`** — ✅ added Delete + right-aligned accordion toggle to `✨ AI 인사이트`, and omitted `다음 액션` completely when there are no unticked tasks.
10. **New note editor textarea stability while typing** — ✅ stabilized `NoteComposer` textarea sizing so typing does not jitter or resize the surrounding layout.

**Still open**
- **R2 bucket binding, then original avatar bytes** — a photo today lives inline as a 128×128
  data URI (a few KB, no bucket needed). Storing the original upload in R2 and serving a resized
  copy stays open until `r2_buckets` is bound on staging and the demo; `/api/v1/files` is still
  `501` for the same reason.
- **Agent guardrails, third tier** — `claim` + TTL lease, the Loop Breaker
  (`agent_loop_count` / `needs_human_review`), `POST /pages/:id/approve`, dynamic workspace rules
  and the five new MCP tools are designed in `docs/AGENT_GUARDRAILS_IMPL.md` and not implemented.
- **Retrieval v2 benchmark & reranking** — Workers AI `@cf/baai/bge-reranker-base`, a scoped Cache
  API layer and the p50/p95 · Recall@10 · MRR harness remain open (RRF fusion, `fields=` and
  `max_tokens=` shipped on 2026-12-09).

## Comment, folder & identity batch — delivered 2026-12-10 (`05975da` + this batch)

The contract suite was at **194 checks** then (#170 comments, #171 folders; 204 today); `tsc`
(server + web) is 0 errors and the web build is green.

1. **Comment Markdown & edit/delete** — ✅ `web/src/components/CommentsSection.tsx` renders a
   comment through `MarkdownView` (`compact`, `allowInlineDataImages`) instead of
   `whitespace-pre-wrap`: tables scroll in their own `overflow-x-auto`, fences keep their block,
   inline emphasis is emphasis, and a `data:image/…;base64` photo keeps its lightbox while every
   other `data:` target stays refused. `PATCH /api/v1/comments/:id` and
   `DELETE /api/v1/comments/:id` allow the author or an admin (`ERR|comment_forbidden`), re-sync
   the comment's mentions from the new text, drop them on delete, emit `comment.updated` /
   `comment.deleted`, and never move the note's `version`. Inline edit and a 150 ms confirmation
   live inside the card (no modal over the note).
2. **AI assist structure** — ✅ `buildLocalInsight()` answers in Korean structured Markdown
   (핵심 요약 / 주요 포인트 / 다음 액션) from the note's own sentences, headings and unticked
   checkboxes, with the English `*(local rule-based summary …)*` footer removed; `worker.ts`
   sends the same three-section prompt to Grok and Workers AI. **Still open:** binding `[ai]` or
   an AI secret on staging/prod, so the deterministic path is the one the demo actually runs.
3. **Folder management** — ✅ `folder_defs` (migration `0009`, self-healed on D1 the same way as
   `0005`/`0006`) lets an empty folder exist. `POST /api/v1/folders` creates one,
   `PATCH /api/v1/folders` renames/moves a subtree (merging when the target exists, never bumping
   a note's version), `DELETE /api/v1/folders?path=&mode=parent|root` removes a folder and hands
   its notes to the parent or to 미분류. The sidebar has `+` and a `⋯` popover per row (rename
   input, delete confirmation with the two destinations).
4. **Touch drag** — ✅ a 200 ms long-press on a card's grip (`web/src/lib/note-drag.tsx`, plain
   pointer events) carries it onto any folder row or the trash, hit-testing `data-drop-folder` /
   `data-drop-trash` because the sidebar tree renders twice. `@dnd-kit/core` was installed and
   measured first: it put ~35 kB gzip on the entry chunk for one gesture, so it was removed and
   the same gesture is ~60 lines. Native HTML5 drag stays on the card for a mouse.
5. **Identity & density** — ✅ a deterministic `Avatar` (FNV-1a hue + initial + ✦ for agents) on
   every byline, comment, actor chip and stats row; `owner-bootstrap`/`owner-node` display as
   **Rina** while the token id stays; the stats table shares its width across three real columns;
   desktop tag rows are `md:min-h-6`.
6. **README ×4 and this file** — ✅ all four READMEs carry the batch in their own voice, and the
   Next items below are marked.

## Near-term Product Roadmap — delivered 2026-12-08

1. **Turso/libsql adapter** — ✅ `src/storage/libsql-adapter.ts` is a third `StorageAdapter`
   (`query/first/execute/batch`), built for `libsql://` URLs or a local `file:` database through
   `@libsql/client`, with an injectable client for hosts that own one. Contract test 123 runs the
   whole write/read/history/graph path on a real local libsql file.
2. **A real graph view** — ✅ `GET /api/v1/graph` returns the whole workspace (nodes + edges,
   `history=1` for ended temporal edges, `as_of=` for one instant); `web/src/lib/graph-view.tsx`
   draws it on a canvas (wikilink solid, temporal dashed, human/agent node colours, pan/zoom,
   edge-type filter, click-to-open) with a deterministic layout in `graph-layout.ts`. Tested at
   390px and 1440px.
3. **Webhook / SSE notifications** — ✅ `GET /api/v1/events/stream` (SSE with `types=`/`memo_id=`
   filters, `Last-Event-ID` replay of the last 200 events) and admin webhooks
   (`GET/POST /api/v1/webhooks`, `DELETE /:id`, `POST /:id/test`) signed with
   `X-Braidlog-Signature: sha256=<hmac>`. Delivery never fails the write that caused it; a
   loopback/private target is refused unless a test opts in.

## Follow-up Audit & Hardening Backlog (2026-12-08, `83d3069`) — closed

- **[Medium] Chunked MCP body limit** — ✅ `POST /api/v1/mcp` now reads through
  `readTextWithLimit()`; a chunked body over 1 MiB answers `413 ERR|mcp_payload_too_large`
  without being buffered (test 124).
- **[Medium] Peak memory during `/api/v1/export/obsidian`** — ✅ the ZIP ceiling is 32 MiB (from
  48 MiB), keeping the ~2.5× peak inside a 128 MB Worker even for incompressible notes (test 125).
- **[Performance] `syncInboundWikilinks`** — ✅ `wikilink_refs(src_id, title_key)` reverse index
  (migration `0004`) is rewritten on every edge sync; an inbound lookup is one indexed SELECT. A
  database that predates the index falls back to a bounded (200-row) `instr` scan that repairs
  the refs as it goes (test 128).
- **[Low · Consistency] `version` on pin/unpin/archive/unarchive** — ✅ the shortcuts and
  `PATCH /pages/:id` both bump `version`, record an `organize` snapshot, and therefore appear in
  `history` and `?since_version=` (test 126).
- **[Low] Duplicate snapshots from concurrent identical PUTs** — ✅ every history snapshot insert
  is guarded with `AND NOT EXISTS (… memo_id, version)`, so two identical concurrent PUTs leave
  exactly one row (test 127).
- **[Docs] Contract test counts** — ✅ `README.md`, `README.ko.md`, `README.ja.md`,
  `README.zh.md` and `docs/GROK_FOR_BUILDERS.md` all state the current suite size (138).

## Supernote v1 → v2 feature port — delivered 2026-12-08

- **Document preview (`file-viewer`)** — `.pdf`/`.docx`/`.xlsx`/`.pptx`/`.hwp`/`.hwpx`/`.ofd`
  render in the browser via `@file-viewer/react` + `preset-office` + `renderer-hangul`
  (Apache-2.0/MIT only; the AGPL `cad-viewer`/`dwf-viewer` packages are not installed). The
  renderer graph is its own build (`vite.viewer.config.ts` → `/viewer/braidlog-viewer.js`,
  loaded on demand), so the app bundle stays small; `/viewer-test` opens a local file, and a
  document link inside a note opens the same viewer.
- **Mermaid diagrams** — ` ```mermaid ` blocks render as SVG through a lazy `mermaid` chunk with
  `securityLevel: "strict"`; a parse failure falls back to the source block.
- **Agent author badges** — `last_actor`/`author` now comes with `actor_kind` (`human`|`agent`)
  from `classifyActor()`, so cards, details, comments, history and the activity feed show
  `👤 owner` vs `🤖 muse` instead of a blanket robot.

## Live v1 data migration — 2026-12-08

- v1 (`<v1-worker>`, D1 `<v1-d1>`) backed up read-only through the D1
  HTTP API (`scripts/backup-v1-d1.mjs`): 149 memos (80 live, 69 trashed), 149 tag rows (50
  distinct → 5 top folders), 54 edges, 16 relations. `wrangler d1 export` cannot be used on that
  database (FTS5 virtual tables).
- Imported into **local staging** and **Cloudflare staging** (`<staging-worker>`, D1
  `<staging-d1>`): 80/80 live notes, SHA-256 100% match, 7 edges between live notes
  (`scripts/verify-v1-import.mjs`). v1 itself was not modified; cutover is still a separate,
  owner-approved step.

## Near-term Product Roadmap — next

### Loading speed, end to end (four tiers) — delivered 2026-12-09

A first paint is only half of it: a return visit should show the list before the network answers,
and a Korean reader should not pay a trans-Pacific round trip per request. Delivered. First-paint
JS, with Vite's own sizes (three preloaded files now instead of one entry): **462.3 kB → 409.9 kB
raw and 135.3 kB → 124.0 kB gzip**, while the entry chunk itself goes **462.3 → 167.2 kB**
(135.3 → 50.4 kB gzip) because the four screens and the markdown stack left it (≈346 kB that now
loads on demand, or at idle, and is never on the first-paint path).

1. **Entry bundle & chunks** — ✅ `Modals`, `NoteDetail`/`PublicNotePage`, `GraphView` and
   `LoginPanel` are `React.lazy` chunks behind `Suspense` with layout-stable skeletons
   (`PaneSkeleton`, `GraphSkeleton`); `manualChunks` splits `vendor-react`, `vendor-icons` and
   `vendor-markdown` (mermaid/cytoscape/d3/file-viewer stay on-demand); `lib/prefetch-chunks.ts`
   warms the four chunks in `requestIdleCallback` (1.2 s fallback) or on the first
   `pointerdown`/`touchstart`/`keydown`.
2. **List and sidebar 0ms SWR cache** — ✅ `web/src/hooks/useListCache.ts` keeps the last answer
   per credential namespace (`sn2.lc.v1.<fnv1a(token)>.<key>`, 7-day expiry, 512 KiB cap) and
   `loadList`/`loadFolders`/`loadTags`/`loadActivity` paint it without a skeleton, then revalidate
   with `If-None-Match`; the four read routes answer a weak `ETag` and 304 (`Vary: Authorization`,
   `Cache-Control: no-cache`) — contract test 133. Offline keeps the painted list, sign-out clears
   every snapshot.
3. **Instant folder/tag/search filtering** — ✅ `visibleItems` derives from the rows already on the
   client: a pending keystroke filters `allItems` in the same frame, tag and folder narrow locally
   (a folder only when the held rows cover it), and the server answer still replaces the list.
4. **Static assets & fonts (Korea RTT)** — ✅ web side: `/assets/*` and `/viewer/*` are
   `public, max-age=31536000, immutable` in `web/public/_headers`; the two `@import` font
   stylesheets left `themes.css` for `lib/fonts.ts` (preconnect in `index.html`, injected after
   first paint, `<noscript>` fallback), so CSS no longer blocks on jsdelivr/Google. Region
   placement (`apac` hint, D1 read replication) is a deploy decision and remains open.

## Security & Reliability Audit Backlog (2026-12-09, `fd3e0e8`) — resolved

Consolidated from four independent code audits plus the human-mode UI/UX audit. Every item below
is done and covered by the contract suite (149 checks; #139–#149 are this batch's regressions).

1. **Tag filter clearing & frontend race guards (`web/src`)** — ✅
   - `tagFilter` now leaves the *request* in `Sidebar` ("All tags" / "All notes"), the `NoteFeed`
     tag chip `×`, and the `useWorkspace` search debounce (`{tag: null}`).
   - `useNoteCache`: credential generation + `Promise` identity guard on every write and on
     `finally`; per-session LRU cap (50 bodies / 50 discussions); `warmTimersRef` cleanup now
     clears the timers it actually holds, on every list reload and on `clear()`.
   - `loadList`/`loadMore` carry a request sequence (a stale page never overwrites a newer
     filter), and a filtered page no longer overwrites `allItems`/`workspaceTotal`.
   - `postComment`, image-attachment conversion, `insightMd`, save/pin/checklist/restore and
     `GraphView` all pin the note (or the request) they belong to before touching the screen.
   - `signIn`/`signOut` drop every reader-scoped surface and leave `/memo/<id>`; `PUT` answers
     with `updated_at`; `doc-viewer` drops a failed load so the next open retries.
2. **SSRF, auth & SSE session hardening (`src/`)** — ✅
   - Webhook SSRF: IPv4-mapped/compatible and NAT64 IPv6 literals are decoded to IPv4 and vetted;
     delivery and `POST /webhooks/:id/test` use `redirect: "manual"`, and the test route re-vets
     the stored URL before sending. (DNS-rebinding — a name that resolves to a private address —
     still needs a resolver hook and remains open.)
   - SSE streams are bound to `sessionId`/`tokenHash` and closed by `/auth/logout` and by a
     password change; a per-isolate subscriber cap (100) answers `503 ERR|subscriber_limit`.
     Replay is still sent to the caller's own filter only (no cross-scope replay by design).
   - Cross-isolate delivery (`fbd04aa`): an open stream also reads `memos` by an
     `(updated_at, id)` cursor every 1,000ms (`migrations/0012_event_cursor_index.sql`), so a write
     the router sent to another isolate still arrives (an E2E run that used to time out at 5s now
     lands in 0.35–1.0s); a `(memo_id, version)` the local push already sent is dropped, `cancel`
     clears the timer, and a fallback frame carries `data.via: "poll"`. Still open: a comment
     event and a purge (`note.purged`) leave no row to poll, and a cross-isolate pin/folder move
     arrives as `note.updated` rather than `note.organized`.
   - `/auth/login` answers `Cache-Control: no-store`; the throttle is one process-wide map and
     reserves its slot *before* PBKDF2; `X-Forwarded-For` is read only with `TRUST_PROXY`;
     a NULL/unparseable session expiry is refused; an unknown human `role` is `400
     ERR|invalid_role`; `authenticate()` no longer mutates an actor set — `human_users` is the
     source (cached per storage for 60s).
3. **libsql FTS5, wikilink & Markdown safety** — ✅
   - `applyLibsqlSchema` splits scripts with a `BEGIN…END`-aware splitter, so `0002_fts5.sql`'s
     triggers apply and follow insert/update/delete on libsql (test #148).
   - `syncWikilinkEdges` failures are isolated on every write route; hard delete removes
     `public_shares` and `wikilink_refs` rows; `POST /graph/sync` commits its whole batch at once;
     `GET /graph` and `GET /graph/:id` drop edges whose endpoint is trashed or archived.
   - `markdown.tsx` checks `isSafeUrl` before `isPreviewableDocument`.
4. **Human-mode UI/UX (blockers + majors)** — ✅
   - `common.cancel` in all five locales (the password dialog's blank button), 2-column gallery
     footer stacked with `min-w-14` chips and a real `truncate`, focus-visible rings on every
     text field, `--accent-soft-text` for the card link (AA in dark and light themes).
   - Header names the open screen (graph/activity/archive/pinned), stats format as
     `1,223 호출 · 7.5 MB`, no infra wording in the composer, per-scope empty copy, modal close
     targets at 36px+, a real import dialog (drop zone, file list, cancel/import), Esc closes
     every overlay, light-theme `--accent-soft-text` darkened for AA, and the support address now
     comes from `VITE_SUPPORT_EMAIL` instead of the source.

## Security automation (2026-12-09)

- `.github/workflows/codeql.yml` — CodeQL `security-extended` for JavaScript/TypeScript on push,
  PR and a weekly schedule.
- `.github/workflows/gitleaks.yml` — gitleaks 8.30.1 (pinned by version and SHA-256) over the
  full history on push and PR.
- `.github/workflows/ci.yml` — every action pinned to its release commit SHA.

## Four-audit integration patch (2026-12-09, `ad43069`) — done

Consolidated from the keyring, muse, Manus-Q and Park UI/UX audits. Every item is covered by
the contract suite (156 checks; #154–#156 are this batch's regressions):

1. **Data & security** — soft delete and restore now bump `version` under the same optimistic
   guard as an edit; a plain `PUT` on a trashed note answers `409 ERR|page_trashed` instead of
   silently resurrecting it; tags are capped at 200 characters (`ERR|tag_too_long`) on ingest,
   import, PUT and PATCH; a comment's POST response carries `actor_kind`.
2. **Session state** — sign-out and any `401` drop the token, the list/body caches, every filter,
   draft, open dialog, drawer and error state, and remount the shell under a new `sessionKey`.
3. **Conflict UX** — a 409 pulls the winning version in and shows the diff, blocks the save
   button while the conflict stands, and separates "overwrite with my draft" from "replace with
   the latest" (which now actually replaces the editor text).
4. **Errors** — 400/401/403/404/409/413/429/503 each get their own sentence; the stats dialog
   says "admin only" instead of showing an empty table; share status is `loading|error|off|on`
   with a retry; a failed clipboard call no longer reads "Copied!".
5. **Less friction** — an Undo action on the delete toast; "load more" also works under a tag
   filter; an invite can be a person link or an agent prompt; comment photos are chips, not a
   data URI in the textarea; ghost taps on a card's own controls no longer open the note.
6. **Accessibility & safe area** — a global `:focus-visible` ring and AA `--error-text` /
   `--success-text` / placeholder tokens across all seven themes, `--fg` defined, 44px header,
   toolbar, sidebar, login and graph controls, `viewport-fit=cover` with safe-area padding,
   graph `role="img"` + an `sr-only` node list + label clamping + two-finger pinch, and
   `role="dialog"`/focus restore on every overlay (document viewer included).
7. **Documents & diagrams** — PDF/DOCX/XLSX render on a paper surface in every theme (dark mode
   no longer inverts a PDF or hides black XLSX text), open fitted to a 390px width, keep one
   toolbar, and offer Retry on failure; mermaid follows the page theme instead of drawing a
   white card in a dark note.
8. **Network & offline** — first visit asks `/folders` once, a search no longer refetches
   folders/tags per keystroke, a deep link reads the note once, an exact title match ranks first,
   the service worker caches hashed assets and only falls back to the shell for navigations, the
   manifest ships a 512px maskable icon, and a public `/p/` page no longer wakes the workspace.

## Desktop, retrieval & draft-preview batch — delivered 2026-12-09 (live PC report)

Every item below came from the owner's live PC session and the sagging sidebars/typo reports; the
contract suite grew to **162 checks** (#157 `#tag`/code fences, #158 bracketed wikilinks,
#159 `/changes`, #160 RRF + `fields`/`max_tokens`, #161 HTML draft preview, #162 stored insight).

1. **Agent Token Stats no longer freezes the workspace** — ✅ the dialog was replaced by a screen.
   The modal's full-screen backdrop was what "먹통" was: the first click after opening it only
   dismissed the overlay, and the page behind it could not be reached at all. `components/StatsView.tsx`
   (own lazy chunk) renders in the main column, every sidebar/folder/tag gesture leaves it
   (`setStatsOpen(false)` in `applyScope`/`selectFolder`/`selectTag`/`selectActor`/`goHome`/“All
   notes”), Esc returns to the list, and `statsOpen` left the dialog/scroll-lock list entirely.
2. **`#tag` extraction ignores code and colours** — ✅ `extractTags()` blanks fenced blocks and
   inline code spans, then skips 3/4/6/8-digit hex literals (`#E2E8F0`, `#ECFDF5`, …). The four
   polluted staging memos (10 colour tags) were cleaned through the API; test #157 covers prose,
   inline code, ``` fences, `~~~` fences and the ingest path.
3. **Resizable desktop sidebar** — ✅ `hooks/useSidebarWidth.ts` (220–420 px, `localStorage`
   `sn2.sidebarW`, clamped on read and write), a 12px drag handle on the border, ←/→ keyboard
   resize, double-click resets to 256px.
4. **Compact desktop sidebar rows** — ✅ nav/folder/tag rows keep `min-h-11` (44px) below `md` and
   use `md:min-h-8`/`md:h-8` on desktop, with tighter section spacing.
5. **Knowledge Graph without edges** — ✅ a banner explains why the notes are a grid, offers
   `목록으로`, and groups the same notes into labelled bands by folder or by tag
   (`layoutGrouped()` in `graph-layout.ts`; `/graph` now carries `tags` per node).
6. **Full-width main feed** — ✅ the `max-w-4xl` centering is gone: the feed and composer use the
   whole main column, and gallery view is `repeat(auto-fill, minmax(270px, 1fr))` so a wider window
   or a narrower sidebar is filled immediately.
7. **Folder tree read as "no folders"** — ✅ two causes, both fixed. (a) `/folders` was right
   (5 folders on staging), but the root row's label was `폴더 없음` — "No folder", meaning *notes
   without a folder*; it is now `미분류` / `Uncategorized` / `未分類` / `未分类` / `Sin
   clasificar`. (b) the real empty tree: after a reload the list answers `304` and `loadList`
   returned before its `loadFolders()` call, so the folder endpoint was never even asked and the
   sidebar sat empty — the `304` path now refreshes the folder/tag chrome, `foldersLoaded` hides
   the empty copy while the first answer is in flight, and the header counts real folders only.
8. **Mobile edge-to-edge list & note** — ✅ `main` is `px-0` below `sm` (cards and the note pane
   touch the screen edges, safe-area padding only) and `sm:px-6` above it.
9. **Composer & comment polish** — ✅ the `작성|미리보기` control is a filled pill with no inner
   border (same in the note editor), the top row shares one 36px height, `원본 유지` appears only
   when the draft already carries an image, `note.folderPlaceholder` is `폴더 경로 (선택)` with
   folder autocomplete, the draft textarea never breaks `[[wikilink]]` mid-word (`word-break:
   keep-all`), and the comment box is one cohesive bar (single-line auto-grow textarea, 36px
   buttons).
10. **Static HTML draft preview & Copy HTML** — ✅ a ```html fence (or a `.html` block) renders in
    an empty `sandbox=""` iframe after DOMPurify, inside a document whose own CSP is
    `default-src 'none'`; a note-level “HTML 복사” copies the note as an HTML fragment
    (`markdownToHtml()`) for a Tistory/blog editor.
11. **Persistent per-memo AI insight** — ✅ migration `0007_memo_insights.sql`
    (`insight_md`/`insight_version`/`insight_updated_at`, also self-healed on D1 at first write
    because the deploy token has no D1 permission), returned by `GET /pages/:id`, generated from
    `memo_id`, and shown as stale (`v<old>` + “다시 생성”) once the body moves past it.
12. **Retrieval tokenomics v2 (first pass)** — ✅ FTS5 and Vectorize now run in parallel
    (`Promise.all`-free: the vector call starts before the FTS batch), rankings fuse with
    `reciprocalRankFusion(lists, k=60)` — also over the `instr()` fallback when a SQLite build has
    no FTS5 — an exact UUID or `tag:`/`id:` query skips the embedding entirely, and the fused ids
    are re-checked against D1 permissions/status. `fields=` projects columns and `max_tokens=`
    trims the lowest rows with `truncated: true` + `estimated_tokens`. `GET /changes?since=` is the
    cursor delta with tombstones. (Reranking with `@cf/baai/bge-reranker-base`, a Cache API layer
    and the p50/p95 benchmark harness remain open.)
13. **X-sourced motion** — ✅ `lib/motion.ts` carries the spec: primary `cubic-bezier(0.32, 0.72,
    0, 1)`, spring `cubic-bezier(0.22, 1.10, 0.36, 1)`, 380ms pane on a phone / 255ms on desktop,
    150ms popover curve, 150ms fade under `prefers-reduced-motion`, and the note body fades in
    after ~45% of the travel.

## Next

- **AI Assist structured Markdown summary & Workers AI wiring** — ✅ prompt + fallback delivered
  2026-12-10 (#169 updated); **the `[ai]` binding / AI secret on staging and prod is still open**.
  Was: replace the one-line
  English prompt in `worker.ts` with a structured Korean/bilingual Markdown summary prompt (key
  takeaways, structured bullets, next actions), bind Cloudflare Workers AI (`[ai]`) or configure
  an AI secret on staging/prod, and remove the `*(local rule-based summary — no AI key
  configured)*` footer from `buildLocalInsight()`.
- **Comment Markdown rendering & edit/delete (design-system aligned)** — ✅ delivered 2026-12-10
  (#170, `PATCH`/`DELETE /api/v1/comments/:id`). Was: render comment text
  parts through the same safe Markdown renderer as note bodies (with `overflow-x-auto`
  scrollable tables, code blocks, and inline formatting while keeping `data:` image lightbox),
  add `PATCH /api/v1/comments/:id` and `DELETE /api/v1/comments/:id` (with author/owner
  permission check and soft/audit handling), and expose inline edit + delete actions in
  `CommentsSection` using Braidlog's theme tokens, confirmation dialog, and 150ms
  popover/motion spec.
- **Web drag·drop & paste rich clipping (`mixmark-io/turndown` MIT + R2 upload)** — dragging or
  pasting prose and photos into the browser turns the clipboard's `text/html` into Markdown, and
  every accompanying image/attachment is stored through the existing `/api/v1/files` route into
  R2 (an external image without CORS goes through a Worker proxy; clipping a URL as a whole later
  adds `kepano/defuddle`, MIT).
- **First-paint font jitter (FOUT) removal** — `main.tsx`'s `loadFontsAfterPaint()` lets `Pretendard`
  arrive after the first paint, so glyph shapes and line height shift in one step and the page looks
  crude. Serve the font with `font-display: optional` plus a `<head>` preload (or bundle
  `Pretendard` itself) so the first frame is fixed and nothing swaps later.
- **Benchmark & finish retrieval v2** — Workers AI reranking (`@cf/baai/bge-reranker-base`, QMD
  75/25 → 40/60 blending), a scoped Cache API layer (60–300s, invalidated on write), the
  p50/p95 · Recall@10 · MRR harness, and an LLM query-expansion cap (hard 300–500ms timeout).
- **Modularize the remaining large files** — ✅ delivered 2026-12-10 on `71da12f` (pure move, no
  behaviour change): `src/app.ts` **4,964 → 109 lines** (`src/app/{types,constants,errors,state,
  auth,realtime,context}`, `src/app/http/{body,keys,respond,security}`,
  `src/app/notes/{meta,graph,write}`, and 14 `src/app/routes/*` registration modules behind one
  order table) and `web/src/hooks/useWorkspace.ts` **2,807 → 2,443 lines**
  (`workspace/{list-types,useToasts,useCollabSurfaces,useEditorActions}`). 169/169 contract tests,
  `tsc` (server + web) 0 errors, web build green, 0 circular imports; the 110-entry route table and
  the `/api/v1/openapi.json`, `/llms.txt` and `/api/v1/agent/guide` bodies are byte-identical to
  `71da12f`. Still to add: `gabotechs/dep-tree` boundary enforcement, and the frontend
  list/detail split (needs the Playwright UI suite wired into CI first).
- **[P2] remy `loadMore` overwrites `allItems` on a refetch** — loading a second page after a list
  refresh replaces the accumulated array instead of appending, so the rows already on screen
  vanish until the next full load.
- **[P3] Sidebar trash drop zone ignores clicks** — clicking the drop zone's own hint area does
  nothing; only dragging a note onto it opens the trash.
- **[P3] Stats click leaves the sidebar '그래프' highlight** — after the graph view, opening the
  agent-token stats keeps the graph entry highlighted as the active view.
- **[Low] A broken `.pdf`/`.xlsx` document opens to a blank body with no failure message**
  (`web/src/lib/doc-viewer-impl.tsx:153`); `.hwpx`/`.pptx` still render. Show a render-failed
  notice with the file name instead of an empty pane.
- **Refresh README screenshots & feature docs** — the four READMEs now describe this batch in
  their own voice (2026-12-10, 210 checks on `main` today); re-capturing the desktop/390px
  screenshots from the demo instance after this polish is still open.
- Owner-approved cutover of `<v1-worker>` → Braidlog (DNS/custom domain,
  redirect, and a final delta import for notes written after 2026-12-08 23:00 KST).
- Rebuild the 69 trashed v1 notes as a trashed folder if the owner wants them visible.
- Trash retention policy and a scheduled export reminder.
