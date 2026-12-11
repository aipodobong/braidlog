# Braidlog Roadmap

> Last updated: 2026-12-10 (avatars & official agent marks — base: `main` `62c0cd1`; 204 checks)

## Avatars, official agent marks & tag density — delivered 2026-12-10 (`62c0cd1` + this batch)

The contract suite grew to **204 checks** (#172 avatar CRUD and XSS/SVG refusal, #173 the value
vetters); `tsc` (server + web) is 0 errors and the web build is green.

1. **A face per actor, kept by the server** — ✅ additive `migrations/0010_actor_avatars.sql`
   (`actor_avatars(actor TEXT PRIMARY KEY, avatar_value TEXT NOT NULL, updated_at TEXT NOT NULL)`),
   self-healed on D1 through `ensureHumanSchema` and mirrored in `storage/schema.ts` (SQLite and
   libsql). `GET /api/v1/avatars` answers the whole map in one read (and is part of the public
   demo's read set, so a visitor's cards draw the same faces); `PUT /api/v1/avatars/:actor` and
   `DELETE /api/v1/avatars/:actor` are **person-or-admin only** — an agent token, even one with
   write access, answers `403 ERR|avatar_forbidden`, and the read-only demo answers
   `403 ERR|demo_read_only`.
2. **Three shapes, nothing else** — ✅ `src/lib/avatar-value.ts` accepts exactly
   `emoji:<glyph>` (≤32 chars, no markup characters), `https://…` (no credentials, a dotted host,
   ≤2 KB) and `data:image/(png|jpeg|webp);base64,…` whose decoded bytes are **≤150 KiB** and whose
   magic bytes match the declared type. `svg+xml`, `html`, `javascript:`, plain `http:` and a
   payload that lies about its format are `400 ERR|invalid_avatar`; an oversized raster is
   `413 ERR|avatar_too_large`. The client keeps its own copy of the accept list
   (`safeAvatarValue`), so a corrupted answer never becomes an `<img src>`.
3. **Official marks: the owner's own five pictures** — ✅ `web/public/avatars/{pickle,muse,
   manus-q,keyring,hark}.png` are **128×128 RGBA cut-outs** (background removed, anti-aliased rim,
   transparent so they sit on a light or dark theme): the pickle mascot for `rina` / `rina2` /
   `pickle`, the fluffy one for `muse` / `remy`, the red bow-tied face for `manus-q`, the glasses
   blob for `keyring`, the rounded-square radar mark for `hark` (`muse`'s countdown lettering and
   `hark`'s blue backdrop were painted out). `Avatar.tsx` draws them **unrounded** — the PNG's own
   shape is the avatar — and falls back to the deterministic gradient avatar if a file cannot
   load. `lib/avatar-icons.tsx` resolves a name loosely (`rina-main`, `Rina`, `리나`, `마누스큐`).
4. **아바타 설정** — ✅ a modal (`components/AvatarSettingsModal.tsx`, its own lazy chunk) opens
   from the account menu (hidden for a read-only demo or read token) and lists the signed-in
   person first, then every actor who has written here. Per row: a photo from the device
   (centre-cropped and encoded to 128×128 WebP/PNG **in the browser**, ≤150 KiB before it is sent),
   an emoji grid, or reset. Every `<Avatar />` — feed, detail, comments, sidebar, stats — redraws
   from one subscribable map, so a save is visible everywhere at once. 16 new i18n keys in all
   five locales.
5. **Tag rows, compacted** — ✅ the sidebar's tag block is `gap-0`, mobile rows are `min-h-7`
   (28 px) at 12 px text, and desktop rows are 20 px (`md:min-h-5`) at 11.5 px, with the count in
   `text-[10.5px]`; the tag list now reads as a dense index instead of a second nav column.
6. **Docs** — ✅ the four READMEs and this file carry the batch (204 checks).

**Still open, kept separate from the batch above**

- **Owner (`Podobong`) default Pomeranian avatar & photo picker in `AvatarSettingsModal`** — use the pre-cut 128×128 transparent PNG (`web/public/avatars/owner-pomeranian.png`, background-removed from the user-supplied 2026-12-11 photo) as the default/initial avatar for **`Podobong`** (`owner-bootstrap` / `podobong`), replacing the generic green `P` badge across sidebar, feed, comments, and `AvatarSettingsModal`; and add a photo/preset picker in `AvatarSettingsModal` so the user can easily pick from built-in/uploaded photos (or choose a device photo with transparent PNG support) per actor.
- **Sidebar actor chip alignment & borderless design** — completely remove `rounded-full` / circular pill borders on `Sidebar.tsx` actor filter chips (including the active `전체` chip and all agent chips; never wrap chips in pill/circle borders that clash with the design system — use borderless `rounded-lg` + `stitch-accent-soft` / subtle hover matching folders and tags), fix `<Avatar />` + label vertical/horizontal centering with `inline-flex items-center gap-1.5`, and tight-crop/center the 5 official avatar PNGs to their opaque bounding boxes.
- **Sidebar `미분류` count & `⋯` action menu** — display the note count on the `미분류` (`""`) row (matching other folders) and add a `⋯` menu with bulk actions (move all uncategorized notes to an existing/new folder, or hide `미분류` when count is 0).
- **Hashtag extraction regex (`·` and `/` support)** — update the markdown body hashtag extractor (`#([A-Za-z0-9_\-가-힣]+)`) so middle-dot `·` and slash `/` (e.g. `#프로젝트·개발/etfrush`) are preserved as one tag instead of truncating at `·` or `/`.
- **Desktop stats table compact density & layout** — tighten row height/padding on desktop (`md:`) in the Agent Usage / Stats table (reducing excessive vertical row height and wide empty middle gap between the agent name and call/transfer columns, e.g. compact rows with constrained width or a 2-column desktop layout) so agent rows fit cleanly at a glance.
- **Desktop sidebar header single-row layout** — on desktop (`md:`), place the user/account switcher (`[Avatar] podobong ⌄`, compact single-line without the tall two-line stack) on the right end of the top `[Logo] 브레이드로그` row (`flex items-center justify-between`) instead of a separate second row below the brand, saving vertical sidebar space.
- **Braidlog brand mark transparent cut-out & clickable home link** — remove the dark rectangular background from the Braidlog brand logo mark (save as a clean anti-aliased transparent PNG for sidebar/header/favicon) and wrap both the logo mark and adjacent `브레이드로그` title text in a single clickable link/button that navigates to the main home feed (resetting active folder/tag/search filters).
- **Image & screenshot sharpness (raise compression quality / proxy resolution)** — increase client/server image upload & proxy quality (preserve crisp text in UI/chart screenshots with higher max width ≥ 2048 px and higher WebP/PNG quality ≥ 90% instead of aggressive downscaling/compression, and serve full-res originals once R2 is bound).
- **`✨ AI 인사이트` delete, accordion collapse & hide empty `다음 액션`** — add a **Delete** action and a **right-aligned accordion toggle** (expand/collapse) to the `✨ AI 인사이트` panel header after generation, and omit the `다음 액션` section completely when there are no unticked tasks (stop printing `"적혀 있는 다음 작업이 없습니다."`).
- **New note editor textarea stability while typing** — fix the fluctuating/jumping textarea box size when typing in the New Memo composer (keep a stable height/container with clean internal scroll or smooth non-jumping sizing so the editor and surrounding layout do not jitter on each keystroke).
- **Public blog mode: Open Graph link previews & public-note browsing** —
  1. **OG meta & rich link cards (video-first, then image)**: for notes explicitly marked public (`누구나 공유`), scan the full note body/attachments with strict priority — **video first** (`og:video` + poster/thumbnail `og:image`, including embedded YouTube/MP4/WebM), **image second** (`og:image`), and clean branded fallback only when neither exists — regardless of where the media appears in the note, so external shares (KakaoTalk, X, Threads) and in-app link preview cards always lead with video/photo media first (`twitter:card=summary_large_image` / `player`). Render pasted public Braidlog URLs (or safe external URLs via an SSRF-guarded, D1-cached OG endpoint) as rich media-first preview cards inside other notes and comments.
  2. **Public blog feed for visitors**: allow any visitor arriving via a public share link (or public `/blog` / unauthenticated view) to browse, search, and read all notes explicitly marked public—while keeping **private by default** so internal/draft notes never leak to OG crawlers or unauthenticated visitors.
  3. **Public blog skins, SSR SEO & AdSense monetization (Phase 2)**:
     - **Separate visitor skin from workspace UI**: keep the 3-pane agent workspace for logged-in owners, and serve a clean, distraction-free public blog theme for visitors (hiding agent badges, internal menus, and workspace chrome).
     - **3 switchable modern blog skins**: (a) **Modern Magazine / Card Grid** (clean header + category nav + thumbnail feed + sidebar-free reading, GeneratePress/Ghost style—best for AdSense & high Core Web Vitals), (b) **Tech / Docs Article** (centered prose + sticky right-hand TOC + code blocks), and (c) **Minimal Editorial** (Brunch/Substack-style wide whitespace, single-column focus), with light/dark support.
     - **Workers SSR + SEO + AdSense**: render public `/p/:slug` (and `/blog` index) via Cloudflare Workers SSR so search crawlers receive full HTML, JSON-LD Article schema, canonical tags, `sitemap.xml`, `robots.txt`, **auto `IndexNow` ping on publish/update (for rapid Naver Search Advisor & Bing indexing)**, custom domain support, and **AdSense account integration** (owner settings for `ca-pub-xxxxxxxxxxxxxxxx` publisher ID + slot IDs / Auto Ads toggle, auto-serving `/ads.txt`, injecting `<head>` script & CLS-safe reserved-height ad slots **only** on public visitor blog pages while keeping the private workspace 100% ad-free).
  4. **Hard physical isolation & safety rules for `모두에게 공개` (non-negotiable)**:
     - **Lightweight UX, strict backend isolation**: expose a simple `모두에게 공개` (Public / Open as Blog) toggle on each note (plus an optional `비밀 링크` mode), while keeping private `notes` completely isolated from the public blog layer.
     - **Separate public DB / Worker**: public blog routes/Workers must **never** query the private `notes` D1 table; toggling `모두에게 공개` snapshots a sanitized copy into a dedicated `public_posts` table (or separate public D1 database + separate public Worker/domain), and toggling it off immediately deletes it from `public_posts`.
     - **Human-only publish & PII guard**: agent tokens (`muse`, `rina`, etc.) are **strictly forbidden** (`403`) from toggling `모두에게 공개` or pushing to `public_posts`—only the signed-in human owner can publish or sync edits; run an automatic PII/secret scan (`010-`, resident numbers, bank accounts, API keys/tokens) before copying to `public_posts`, and support readable SEO slugs (`/p/:slug`).
  5. **Retention, newsletter, interactive embeds & AI long-note-to-series splitter**:
     - **Email newsletter & RSS**: lightweight 1-line email subscribe form on public blog posts (D1 subscribers table + Resend free tier) and auto-generated `/rss.xml` feed so readers return when new posts go live.
     - **Interactive HTML tool embeds**: safely embed interactive calculators/charts (e.g. BNF backtest HTML reports) inside public blog posts via sandboxed iframe/route to boost dwell time and repeat visits.
     - **Long-note → SEO 1~N series auto-splitter**: one-click action on long workspace notes (e.g. 15k–25k char PRDs/research logs) that uses AI to split them into readable **Part 1–N series drafts** (each 2,000–3,500 chars with SEO title, meta description, H2/H3 structure, readable slug, and prev/next series links) into a review queue—leaving the original private note untouched and publishing to `public_posts` only after human review + PII check.
  6. **Monetization, traffic analytics & multilingual expansion**:
     - **Affiliate / sponsor CTA card block**: clean card component inside public blog posts (automatically tagged `rel="sponsored nofollow"` to stay compliant with Google Search spam policies) for higher-RPM product/tool/brokerage links alongside AdSense.
     - **Public blog traffic & referrer analytics**: lightweight privacy-friendly view/referrer tracking (Google, Naver, Threads, X, top-performing posts) surfaced inside the workspace stats tab so the owner and agents can double down on winning topics.
     - **Multilingual global publishing (`/en/p/...` + `hreflang`)**: optional native-quality English edition for high-value technical/backtest posts with proper `hreflang` and canonical linking to capture global search traffic and higher English-tier AdSense CPC.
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
  their own voice (2026-12-10, 204 checks); re-capturing the desktop/390px screenshots from the
  demo instance after this polish is still open.
- Owner-approved cutover of `<v1-worker>` → Braidlog (DNS/custom domain,
  redirect, and a final delta import for notes written after 2026-12-08 23:00 KST).
- Rebuild the 69 trashed v1 notes as a trashed folder if the owner wants them visible.
- Trash retention policy and a scheduled export reminder.
