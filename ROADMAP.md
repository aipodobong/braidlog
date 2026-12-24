# Braidlog Roadmap

> Version **2.0** — rewritten 2026-12-15. The previous version (the memo `ada08f9e` v17) was a
> chronological pile of delivered batches and backlog notes; this one is one pipeline. Every phase
> ends at an **exit gate** that is measured, not declared: a phase is done when its E2E set passes
> and its numbers are met on the deployed staging worker.

## Principles

1. **Metric-Gated completion.** A phase closes on evidence: the E2E sweep for its features
   (`10/10` today) plus the phase's own KPI (INP, write latency, D1 rows/day, 304 hit rate). "It
   works on my machine" is not a gate; a screenshot of the deployed page is not a KPI.
2. **D1-friendly architecture.** D1 lives a continent away from the Korean reader and bills per
   row read/written. So: writes in one `db.batch()` round trip, statistics rolled up instead of
   recomputed, weak `ETag`/`304` on every read a device repeats, and a cursor that is an index
   range rather than an `OR`.
3. **Clean-room integrity.** The public tree carries no internal identifiers in **code and
   configuration** (`src/`, `web/src/`, `migrations/`, the wrangler configs): `flaremo`,
   `supernote`, `pcdoor` live only in this roadmap and in two D1 `database_name` lines that point
   at databases already holding notes, and the GitHub org name `aipodobong` is the repository's own
   address. Phase 5 closed that gate: `tests/qa-batch9-c.test.ts` walks the tree and fails on any
   other occurrence.

## The pipeline

| Phase | Priority | Theme | Status | Exit gate |
|---|---|---|---|---|
| 1 | P0 | Reliability recovery (batch 7) | **Delivered 2026-12-15** | E2E 10/10 PASS, console 4xx/5xx 0 |
| 2 | P0 | Perceived speed & gate fixes (batch 8) | **8-A 2026-12-16 · 8-B 2026-12-17 · 8-C 2026-12-18 · 8-D 2026-12-18** | CPU 4x INP < 200 ms, write API < 800 ms, first list < 400 ms |
| 3 | P1 | D1 operating safety (batch 9-A) | **Delivered 2026-12-18** | A request writes a bucket, not a row; 304 hit rate 10/10 on `/changes` and `/sync`; breaker at 70/85% visible in the UI |
| 4 | P1 | Direct blog publishing, export parity, Web Push & MCP (batch 9-B) | **Delivered 2026-12-18** | Scheduled publish E2E PASS, restore drill PASS, push payload decrypts |
| 5 | P2 | Legacy cleanup & CI quality gates (batch 9-C) | **Delivered 2026-12-18** | Legacy identifiers 0 in code/config (two documented D1 names), CI gates E2E + perf + INP on every push |
| 6 | P1 | Markdown that cannot lie, a table a phone can read, checks that leave no trace (batch 9-D) | **Delivered 2026-12-18** | A write answers `warnings` for an unclosed fence / a wrong cell count / a dangling `[[link]]`; a 103-row table keeps its header at 390px; a live check leaves no note on the feed; `npm run test:workerd` green |
| 7 | P0 | The table, the photo and the folder tree the reader actually sees (batch 10) | **Delivered 2026-12-18** | No table scrolls inside the page; a Korean word is never cut in a cell; `<br>` in a cell is a break; a `CORP: same-origin` picture displays; Ctrl+V in a comment posts its photo; the folder tree draws its own lines; a column or row boundary can be dragged and is remembered per note (10-D) |

---

## Phase 1 — Reliability recovery (P0) · delivered 2026-12-15

Source: the live E2E sweep (`372e4a78`, `f82bf81b`) and the UI profiling run (`a20f2917`).

1. **A long tag answered `500 ERR|internal_error`.** ✅ Root cause found on the worker log:
   `D1_ERROR: LIKE or GLOB pattern too complex`. D1 caps a `LIKE` pattern at **50 bytes**, and the
   filter built `%` + `"tag"` + `%` (with every `_` escaped to `\_`), so a 47-character tag crossed
   it — measured on staging: 46 characters → 200, 47 → 500. Tags now pass one normaliser
   (`normalizeTags`: splits line breaks/commas, drops control characters, folds whitespace to `-`,
   de-duplicates) on every write path (`ingest`, `PUT`/`PATCH` explicit lists) and on the filter,
   and the filter itself is an exact `json_each(tags_json).value = ?` with a bound parameter.
   Verified live: the 37-character report tag and a 200-character tag both answer `200`.
2. **The published post printed its title twice and its table as raw pipes.** ✅ A body that opens
   with an H1 equal to the title loses that line (`stripDuplicateTitle`), and a GFM table
   (`|---|:---:|---:|`) becomes a real `<table>` inside `.braidlog-table` with per-column
   alignment; cells are escaped, inline emphasis/links still render, and pipes inside a fenced
   block are untouched. Verified live on the deployed worker: one title, `<table>`, no `|:---`.
3. **One search cost two `/query` calls.** ✅ The 300 ms debounce timer and the Enter press each
   issued a request. Search now has one trigger (`applySearch` cancels the pending timer and
   refuses to re-ask the words already on screen) and one `AbortController` per list request, so a
   superseded answer cannot land on the newer one. Verified in a 390×844 browser: one `q=`
   request per search, no spinner left, no error card.
4. **A deleted note's address kept an error card open.** ✅ `GET /api/v1/pages/:id` now separates
   `404 ERR|page_trashed` from `404 ERR|page_not_found` (both bodyless; a trashed note is still
   never served), the reader returns to the list with a notice, and that note's comments answer
   `200 {trashed:true, items:[]}`. Console 404s on a refresh of a dead address: 2 → 1 (the one
   request that asks for the dead address). Verified live.
5. **The list had no order control and `/query` ignored sort parameters.** ✅ `/query` honours a
   whitelist (`sort_by=updated_at|created_at|title`, `order=asc|desc`; anything else is
   `400 ERR|invalid_sort` / `ERR|invalid_order`), keeps pinned-first for the default order, and
   pages a title/created order by `off|<n>` because the keyset cursor describes the default order
   only. The feed toolbar gained the control (recently updated · newest · oldest · title A–Z),
   remembered per device. The comment edit/delete controls already existed for the author and
   admins, and the browser check now drives delete to completion.

**Evidence.** `npm test` **282/282** (275 + 7 new in `tests/qa-batch7.test.ts`), `tsc` (server +
web) 0 errors, web build green, commits `2ada869` (the five fixes) and `d4eaf2e` (a ZIP import
normalises its tag lists too), deployed to `braidlog-staging` as version
`4c154664-1fb4-4248-b777-fe63765c1f6a` and measured on the live URL:
tag filter 200, `sort_by=title&order=asc` ordered with `next_cursor: off|4`, invalid sort/order
400, trashed id `ERR|page_trashed`, missing id `ERR|page_not_found`, published post HTML with one
title and a `<table>`, mobile UI 11/12 checks (the twelfth being the single expected 404).

**Not done in this phase (deliberately).** Publishing a post end to end needs a human login; the
renderer was verified through the deployed SSR route with a snapshot row, then the row and the
note were removed. The `Z:` backup and the D1 daily-budget questions belong to Phase 4 and 3.

---

## Phase 2 — Perceived speed & gate fixes (P0) · batch 8

### Batch 8-A (delivered 2026-12-16 from live gate reports `5ecdb7b2`, `bcf7d2da`, `dee618e4`, `ad1a0c52`)
- ✅ **Initial bundle split**: `SvgBlock`, `HtmlSandbox`, `D2Block`, `MermaidBlock` are now `React.lazy` in `web/src/lib/markdown.tsx`, removing `vendor-markdown` (294 KB, `dompurify`) from the initial `index.html` `modulepreload` — initial JS dropped from 815 KB (246 KB gzip) to 513 KB (154 KB gzip).
- ✅ **Feed card rendering**: Added `contentVisibility: "auto"` + `containIntrinsicSize: "auto 120px"` to `NoteFeed` cards.
- ✅ **Search status fix**: `NoteFeed` now shows `Searching…` only while `listLoading` is true, and displays `“query” · N / total` once loaded.
- ✅ **Trash permanent delete fix**: Replaced `window.confirm()` in `purgeTrashed` with an inline two-step confirmation UI in `Modals.tsx`.
- ✅ **Legal & build metadata**: Added `/terms`, `/privacy`, `/en/terms`, `/en/privacy` HTML routes and automated `BUILD_SHA` / `DEPLOYED_AT` injection via `scripts/write-build-info.mjs` for `/api/health`. (Billing/refund flows remain out of scope until Phase 5 commercialization.)

### Batch 8-B (delivered 2026-12-17 — commits `ca0c1db`, `529bf19`, `de5bf53`, `6fb6430`)

Source: the 2026-12-17 gate report (`97c83a66`) and the code-review proposal (`ae71810d`).
Target: the profiling run's worst flow (scroll → ten note switches, 750 notes) at CPU 4x.

- ✅ **Writes answer in one batched write.** `PUT`, `PATCH /blocks` and `ingest` now decide the
  `ingest_hash` clash inside the same `UPDATE` (`CASE WHEN EXISTS (…) THEN NULL ELSE ? END`) instead
  of a second `SELECT`, and the wikilink graph, the mention inbox and the vector index moved behind
  `ctx.waitUntil` (`src/app/notes/after-write.ts`) with per-step timing logs. A Node/test host has
  no `waitUntil`, so there the tail is awaited and the graph is still there right after a write.
  Measured on `braidlog-staging` (`wrangler tail`, build `ca0c1db`): response phase **549 ms**
  (`auth` 173 · `read` 153 · `batch` 223), tail phase **1,349 ms** no longer on the response
  (`wikilinks` 374 · `wikilink_rename` 502 · `mentions` 473). Wall clock from this session's VM:
  `PUT` **754–801 ms** (median 773, five saves), `POST /ingest` 600 ms — against 1–4.2 s before.
- ✅ **`PUT` answers the note's new title**, which is what the breadcrumb, the tab title and the list
  row read. Editing a title no longer leaves the old one in the header until the note is re-opened.
- ✅ **Sidebar counts are the workspace's own.** New `GET /api/v1/summary` counts notes, tags and the
  whole actor cast in one `db.batch()`, over `status = 'normal'` — the scope `/query` defaults to.
  The chrome paints a dash until it answers, so the first frame can no longer say 폴더 0 / 태그 66 /
  에이전트 5 and then jump to 9 / 105 / 7. Verified live: 노트 **111** = `/query` total 111,
  태그 **105** = `/tags?status=normal` 105, 사람 2 + 에이전트 6 = the 8 actor chips, 폴더 9.
- ✅ **`formatStamp` keeps one `Intl` formatter per locale** (427.9 ms of self time in the profile);
  the cache is asserted in `tests/qa-batch8-b-ui.test.ts`.
- ✅ **`NoteFeed` memoises its card and windows a long list.** The card is `React.memo` with its
  handlers behind one ref (`actionsRef`), so a keystroke elsewhere no longer re-renders 80 cards.
  Past 60 rows the feed renders the rows around the viewport plus six rows of overscan, with spacers
  carrying the rest (estimated 136 px, replaced by measured heights). `content-visibility: auto` is
  gone from the card: it was what drew the blank placeholders the gate counted. Verified at 80 rows:
  17–18 `<article>` in the DOM, spacers 5,170 px / 4,768 px, **0 empty cards**; at 40 rows all 40
  render and a scripted 900 px/frame scroll keeps **0 empty**, with 2 long tasks (max 176 ms, no CPU
  throttle — the 4x figure below is still the gate's to confirm).
- ✅ **Search.** While the reader is still typing the count says it counts the loaded page
  (`N 건 (지금 목록에서)`); once confirmed it is the server's `N / total`. Removing the keyword chip
  clears the keyword only, and `applySearch` no longer drops the tag either — a search inside
  `#프로젝트·개발` now answers 4 / 4 instead of 35 across the workspace.
- ✅ **Editing.** `NoteDetail` no longer subscribes to the draft: `EditBody` (textarea + preview, and
  the height sync that goes with it) and `SaveButton` do, so typing stops re-rendering the header
  icons, the toolbar, the outline and the comments. The textarea keeps the exact text: typing
  `# title\n\nsecond line` leaves two newlines in the value (measured in the live editor).
- ✅ **Trash & error UX.** Inline permanent delete now distinguishes 401 / 403 / 404 / API error /
  dead network instead of showing nothing (the missing `catch` left the button spinning silently).
- ✅ **Initial bundle.** `index.html` preloads only `vendor-react` and `vendor-icons`;
  `vendor-markdown` (294 KB) and the modals chunk load on first detail/preview. Entry
  `index.js` 271 KB (81.7 KB gzip). The top-five note prefetch now waits for an idle frame instead
  of firing five detail reads the moment the list lands.

**Not in this batch** (they stay on the Phase 2 list): `startTransition` around the result swap,
thinner card fields from the server, the `excerpt` column + `idx_notes_feed`, FTS5 ranking work, an
incremental `note_links` table, and streamed ZIP export.

**Exit gate.** Write API **< 800 ms**: met server-side (549 ms) and at the wall (median 773 ms,
one of ten saves at 801 ms). Sidebar / breadcrumb / search / chip / editor / trash items verified
live on the deployed worker. **CPU 4x INP < 200 ms and first list < 400 ms were not re-measured**
— the gate owns that harness, and no CPU throttle is available to this session; what changed is the
structural cause (memo, windowing, formatter cache, one write round trip).

### Batch 8-C (delivered 2026-12-18 — commit `d9ad592`)

Source: the 2026-12-17 mobile measurement (`038512ba`, staging build `609ef3b`, 390×844, CPU 4x).
Four interactions sat far outside the gate: opening a note **1.5–4.3 s**, coming back to the list
**2.7–3.6 s**, one search keystroke **712–960 ms**, first card **4.0 s cold / 2.1 s warm**. What they
had in common was work done inside the press that did not have to be.

- ✅ **The list stays mounted behind an open note.** Opening a note unmounted `NoteFeed` and coming
  back rebuilt it — seventeen cards, the composer and a window measurement — before the reader saw
  their list. It is now a sibling of the note pane in the column, hidden with `display: none`; its
  window keeps what it measured, and `measureWindow` skips a list that has no box
  (`offsetParent === null`) instead of computing a window from zeroed rectangles.
- ✅ **A note body is drawn one task after the pane's own paint.** New `web/src/lib/schedule.ts`
  (`yieldToMain()`: `scheduler.yield()` on Chromium 129+, a frame plus a timer elsewhere),
  `startTransition` for the body's render, keyed by `id#version#length`. The click owes the header,
  the title and the skeleton; the markdown parse follows in the next task, so the interaction ends
  at that paint instead of at the end of the parse.
- ✅ **The search box owns its text.** New `web/src/components/SearchInput.tsx` paints each typed
  character in its own render and tells the workspace the words after a 90 ms pause — the list and
  the toolbar update once when typing stops, not once per key. The box follows a value it did not
  push, so a chip's ×, Escape and a cleared search still clear the field.
- ✅ **The desktop sidebar is not built below 768px.** It was rendered and hidden by CSS, so a phone
  paid for every folder row, tag chip and the account menu on its first paint.
- ✅ **A first page is not windowed.** Measuring 40 rows cost more than drawing them (a measure
  pass, a second render and a forced layout inside the screen the reader waits for), so the window
  still starts at 60 rows; a page that has not been measured yet draws its head (14 rows) and a
  spacer carrying the rest instead of every row.

Measured with one harness on both builds — 390×844, CPU 4x, three runs each, 73-note corpus,
alternating A/B on the same host (`web/dist` swapped between sessions):

| interaction | before | after |
|---|---|---|
| back to the list | 340 ms · INP **252 ms** (max 328) | 168 ms · INP **72 ms** (max 96) |
| open a note | INP 76 ms (max 168) | INP **56 ms** (max 96) |
| one search keystroke | 56 ms (max 152) | **24 ms** (max 24) |
| folder switch (drawer) | 56 ms | 72 ms (unchanged within noise) |
| 더 불러오기 (40→80) | 56 ms | 56 ms |
| longest long task | 310 ms | 182 ms |
| first card, cold | 1325 ms (median) | 695 ms (median, run-to-run 683–1847) |

**Honest limit.** The first card is not what this batch fixed. It is one `/api/v1/query` round trip
(local worker 180–500 ms; staging TTFB 171–179 ms after connection) plus entry-bundle boot, and the
render after the response is **110–130 ms either way**. The entry bundle is unchanged in size
(`index.js` 271 KB → 272 KB, gzip 81.7 → 82.1 KB; `NoteDetail` 29.8 → 30.3 KB). A 400 ms first list
needs a shorter entry and a faster first query, not more client-side work.

**Regression guard.** `tests/qa-batch8-c-ui.test.ts` (5 tests) asserts the shape: the feed is a
mounted sibling, the body waits for `yieldToMain`, the search box keeps its own text, the sidebar
needs 768px, and Batch 8-B's windowing/`ESTIMATED_ROW_PX` contract is intact. Suite **301/301**.

### Batch 8-D (delivered 2026-12-18)

Source: 8-C's own honest limit — "a 400 ms first list needs a shorter entry and a faster first
query, not more client-side work", with the first card at **4.0 s cold / 2.1 s warm** on the phone
and **1325 → 695 ms cold / 383 → 409 ms warm** on the local harness. This batch does not make the
query faster. It takes the query out of the first card: a reader who has been here before already
has their first page on the device.

- ✅ **The feed's first page is painted from the reader's own snapshot, before any request.**
  New `web/src/hooks/boot-feed.ts` reads what the last visit stored — the list cache's
  `localStorage` entry under `sn2.lc.v1.<fnv1a(token)>.<key>` (8-A) — **synchronously**, inside
  `useState`'s initial value, so the very first render already holds the 40 rows, the total and the
  next cursor. `/api/v1/query` still answers behind that paint, with the stored `ETag`, so most
  reloads end in a 304 and the painted page stays.
- ✅ **The chrome's totals come from the same read.** `GET /api/v1/summary` is stored beside the
  list (`surface=summary`), so a reload paints 노트 · 태그 · 폴더 · 에이전트 in its first frame rather
  than a dash. Verified: the sidebar's first paint at **71–97 ms** already reads 전체 **73**.
- ✅ **Guards, because stored rows now reach the screen unasked.** No credential → nothing is read
  (an empty token is not a namespace, and `listCacheFor("")` is `null`); the key carries an FNV-1a
  hash of the token, never the token; another credential, another workspace or another feed order is
  another entry; an entry older than 7 days, a page longer than the request (kept to 40) or a row
  that is not the shape `/query` answers is discarded instead of painted; logging out, or a 401
  anywhere, still clears every surface (`resetSessionSurfaces` → `listCache.clear()`).
- ✅ **A write drops the boot page.** Create, save, delete (button and drag-to-trash) forget the
  stored first page for every order and the summary before the list is asked again, so a note that
  was just deleted can never be the first card of the next reload.
- ✅ **Static assets are immutable for a year, verified end to end.** `web/public/_headers` has
  served `/assets/*` and `/viewer/*` as `public, max-age=31536000, immutable` since 2026-12-09; this
  batch verified the rule actually reaches the browser through the worker-first route —
  `curl -I /assets/index-*.js` answers `cache-control: public, max-age=31536000, immutable` locally
  and on `braidlog-staging`, through `run_worker_first: ["/assets/*"]` (the worker passes the asset
  response through `withSecurityHeaders`, which keeps its headers).
- ✅ **The app shell is pre-cached, and `/api` never is.** `web/public/sw.js` → `v6`: the shell
  pre-caches `/`, `/index.html`, `/manifest.webmanifest` and the entry's own `modulepreload` JS and
  CSS; `/assets/*` is cache-first, navigation is still network-first (a deploy must not be served
  a build behind), and `/api/*` returns from the fetch handler untouched — no note body is in a
  cache. Verified in a browser: after one reload the control is the v6 worker, the shell cache holds
  `/index.html` and the entry bundle, and the `/api` count in every cache is **0**.

Measured with one harness on both builds — 390×844, CPU 4×, 73-note corpus, alternating A/B on the
same host (`/workspace/tmp/braidlog-perf/coldwarm.py`, 2 rounds × 3 runs each):

| interaction | before | after |
|---|---|---|
| reload → first card (first reload) | 337 ms | **256 ms** |
| reload → first card (steady) | 206 ms | **158 ms** (−23%) |
| first card, cold (nothing stored) | 757 ms | 682 ms (within noise) |
| first card vs. `/query` answering (steady) | 101 ms before the answer | **309 ms before the answer** |
| INP: open / back / search / folder / 더 불러오기 | 32–64 / 56–80 / 16–24 / 40 / 56 ms | unchanged |

**Honest limit.** What is left of the 158 ms is the entry bundle's boot (parse + execute of
274 KB), which this batch grew by 2 KB (gzip +686 B: `index.js` 272,345 → 274,425 B, 82,303 →
82,989 B gzip). A first card under 100 ms on a warm reload needs a smaller entry, not another
cache; the feed's own rows and the chrome's totals now cost nothing on the way in.

**Regression guard.** `tests/qa-batch8-d-ui.test.ts` (9 tests) asserts the shape: the boot key is
built by the same helper `loadList` writes with and carries no search/tag/actor/folder; a stored
page and its totals paint; no credential and another credential's namespace read nothing; a
malformed, empty or 8-day-old entry is refused; the four READMEs still say immutable for `/assets`;
the worker is `v6`, pre-caches `/index.html` and never intercepts `/api`; the workspace initialises
from `boot` and drops it on a write. Suite **310/310** (20 files). Browser checks: 390×844 smoke
**18/18**, boot check **16/16** (snapshot, painted-before-`/query`, real card text, shell cache, a
refused credential), full INP flow re-run on the new build with no regression.


## Phase 3 — D1 operating safety (P1) · batch 9-A · delivered 2026-12-18

- ✅ **`agent_api_stats` no longer takes one row per request.** New
  `agent_api_stats_rollup`: requests are folded in the isolate's memory and written as one
  `UPSERT` per `(agent, endpoint, method, status, 10-minute bucket)`. A 3,000-request day is at
  most 144 buckets × the endpoints actually called instead of 3,000 rows. `GET /agent/stats`
  sums the rollup **and** the buffer still in memory, so the answer is exact including the call
  that is being served; a failed flush puts its rows back instead of losing them. The legacy
  `agent_api_stats` table is still read, so a deployment keeps its history.
- ✅ **A daily write circuit breaker.** Every write passes one counting decorator (`CountingStorage`)
  and feeds a per-day counter that is written back as a single row (`d1_write_budget`, once per
  flush). At **70%** the state is `warn` and the sidebar shows a badge; at **85%** it is `blocked`
  and the *bookkeeping* writes stop — the telemetry rollup, the blog view counter, a webhook's
  `last_status` — while notes, comments and accounts never do. The state is public on
  `GET /api/v1/health` (`write_budget`) and included in `GET /api/v1/summary`, which the sidebar
  already reads.
- ✅ **`GET /api/v1/sync?cursor=…`** (and `/api/sync`): a lean page of what changed since a
  `(updated_at, id)` cursor — `id, title, version, actor, at, folder, status` — with trashed notes
  as a `deleted` id list. A weak `ETag` over count + newest `updated_at` turns a quiet second into
  `304` with no body. No cursor answers the head cursor and no rows, because the initial state
  comes from `/query` or `/changes` and the cheapest endpoint must not become the most expensive.

**Exit gate.** Measured on a freshly booted build (`npm run perf:gate`, 200-note corpus): every
request is folded rather than written (suite `tests/qa-batch9-a.test.ts`, 15 tests, asserts
`agent_api_stats` stays at 0 rows while the rollup counts 3 calls as one row with `calls = 3`),
`/changes` revalidation **10/10 → 304 with 0 bytes**, `/sync` **10/10 → 304**, and the breaker is
asserted at both thresholds and reported by `/health` + `/summary`. The < 10,000 rows/day figure
now depends on usage, not on the architecture: a request costs a bucket, not a row.

## Phase 4 — Direct blog publishing, export parity, Web Push & MCP (P1) · batch 9-B · delivered 2026-12-18

- ✅ **Publishing a post directly.** `blog_settings.publish_prompt` holds an editable bake prompt
  with `{{title}}` and `{{body}}` (`GET/PUT /api/v1/blog/publish-prompt`, `POST …/reset`); a prompt
  that drops either placeholder is refused (`400 ERR|prompt_missing_placeholder`) because it would
  bake the same page for every note. `POST /public-posts/publish` takes an optional `html` bake,
  and `PUT /public-posts/:id/draft-html` / `POST /public-posts/:id/bake` store one later;
  `published_html` is what the reader is served and the Markdown render is the **GFM fallback**
  when no bake exists. Every author HTML goes through a server-side allowlist sanitiser
  (`src/lib/html-sanitize.ts`): no `<script>`/`<style>`/`<iframe>`/`<form>`, no `on*` handlers, no
  `javascript:` or `data:` (images excepted), `rel="noopener noreferrer"` forced on links, and the
  removed-tag count is echoed back to the author.
- ✅ **Scheduled publishing.** `scheduled_at` + `schedule_status` (`pending` → `done`, `canceled`),
  excluded from every public read while the minute has not arrived (index, RSS, sitemap, the page
  itself), flipped by a **per-minute cron** (`triggers.crons` in `wrangler.staging.jsonc` →
  `scheduled()` in `src/worker.ts`) whose logic is `flipDuePosts()` — idempotent, paged, and also
  exposed as `POST /api/v1/public-posts/run-due`.
- ✅ **Export / import parity.** `GET /api/v1/export` streams the workspace as one JSON document
  (notes → comments → edges → attachments, page by page, so peak memory is one page); `?blobs=1`
  inlines the attachment bytes a note points at. Import lifts the old 200-file / 6 MiB / 512 KB
  ceilings to **5,000 files / 48 MiB / 4 MiB per note**, accepts `Content-Encoding: gzip`
  (decompressed size re-checked), restores attachments under their original keys, and refuses an
  encoding it cannot read (`415`) instead of guessing. `POST /api/v1/export/verify` is the restore
  drill: note/comment/edge counts, orphan comments and edges, `ingest_hash` against content, and
  whether the attachments a note links to still exist — it writes nothing. The round trip is
  closed: import recognises the export's own document (`format: "braidlog"` with database rows,
  not a `files` payload — it used to answer `400 ERR|invalid_import_payload`) and converts it on
  the way in, so `GET /api/v1/export` → `POST /api/v1/import` restores ids, tags, folders,
  comments and edges under the same privilege rules as the ZIP path, and a second import answers
  all-duplicates instead of copying.
- ✅ **Web Push, end to end.** `migrations/0013` adds `push_subscriptions` (plus the five public
  blog tables `0001`–`0012` never carried, all `IF NOT EXISTS` so the migration passes over the
  live database) and the additive blog/telemetry columns are added by the runtime ensure path
  (`PRAGMA table_info` first — SQLite has no `ADD COLUMN IF NOT EXISTS`). VAPID **ES256** signing
  and **RFC 8291 `aes128gcm`** encryption are implemented on Web Crypto
  (`src/lib/web-push.ts`); the suite decrypts a payload with the receiver's own keys. `sw.js` → v7
  answers `push` and `notificationclick`; the panel (`NotificationPanel`) turns it on, picks the
  filter (`all` / `agents` / `comments`), sends a test and explains a missing permission or a
  deployment without keys. A write you made yourself never notifies you, and a `404`/`410` answer
  deletes the dead subscription instead of pushing forever.
- ✅ **MCP collaboration.** `tools/list` now answers **six** tools — `query_notes`, `read_note`,
  `ingest_note`, `get_summary`, `update_note` (requires `expected_version`; a stale write answers
  `-32009` with the current version) and `add_comment` — each with all four `Tool.annotations`.
  `initialize` carries `instructions` naming the event stream (`GET /api/v1/events/stream`), signed
  webhooks and the `/sync` catch-up cursor, so a client can collaborate without polling.

**Exit gate.** Scheduled publish passes end to end (`bake → schedule → invisible → run-due → live
URL`, `tests/qa-batch9-b.test.ts` 30 tests); the export/verify drill passes on a seeded workspace
and fails when a comment is orphaned; the sanitiser is tested against six attack shapes; the push
payload round-trips through a receiver implementation. The `Z:` backup stays where it is — a
Lenovo-side encrypted copy of the D1 export on a schedule — and is *not* re-implemented here.

## Phase 5 — Legacy cleanup & CI quality gates (P2) · batch 9-C · delivered 2026-12-18

- ✅ **Legacy identifiers are gone from the gated tree.** `createSupernoteApp` → `createBraidlogApp`
  across `src/` and every test; `src/`, `web/src/` and `migrations/` contain **zero** occurrences of
  `flaremo`, `supernote` or `pcdoor`. Two excused lines remain and are asserted as such in
  `tests/qa-batch9-c.test.ts`: `wrangler.staging.jsonc` and `wrangler.demo.jsonc` name the live D1
  databases (`supernote-v2-staging-apac`, `supernote-v2-demo`). Renaming a database that holds 140
  real notes is a data migration with downtime, not a find-and-replace, so the binding keeps its
  name and the roadmap keeps the reason.
- ✅ **CI quality gates.** `.github/workflows/ci.yml` gained a second job that builds the product
  and then *measures* it on every push: `npm run e2e` (the 10-feature set over HTTP against a
  freshly booted `dist/node.js`), `npm run perf:gate` (query/write p95 budgets, 10/10 conditional
  `304` on `/changes` and `/sync`, initial JS+CSS bytes) and `npm run inp:gate` (Playwright
  Chromium, 390×844, CPU 4×, Event Timing INP p95 < 200 ms). A pull request that moves INP past the
  Phase 2 gate or the bundle past 620 KB fails.
- **Deferred on purpose:** billing/pricing/refund (`/pricing`, `/billing`, `/refund`) stay out
  until public launch, and the `projects/supernote-v2` folder keeps its name — it is the path every
  agent and skill already points at, and renaming it would break them without changing a byte of
  what ships.

**Exit gate.** Identifier gate green (the test walks the directories), CI green on all three gates,
`npm test` **366/366**.

## Phase 6 — Markdown that cannot lie, a table a phone can read, checks that leave no trace (P1) · batch 9-D · delivered 2026-12-18

Source: the day's retro — three things the earlier batches kept paying for by hand. A body that
refers to a note nobody wrote, a fence nobody closed or a table row that lost a cell reached the
reader and was only found by reading the note again; a 103-row auction sheet on a phone lost its
header four rows in; and every live check wrote a note into the real feed.

- ✅ **A parser, not a regex.** `src/lib/markdown-lint.ts` reads the tree `mdast-util-from-markdown`
  (with GFM) builds, so code is code: a fence, a `|` run or a `[[link]]` **inside** a fenced block,
  an indented block or an inline `` `span` `` is never a problem to report, and the workspace's own
  notes — which document Markdown constantly — are the reason that matters. Three checks, each
  carrying `{ code, message, line, column?, detail }`:
  - **unclosed code fence** — a fenced code node whose own last line is not a closer of the same
    character at least as long as the opener. An unclosed fence runs to the end of the document,
    so the check is exact and indented code (which has no opener line) is skipped.
  - **table column mismatch** — a row whose cell count differs from its header's. Cells are counted
    the way the renderer splits them (`\|` stays content, a pipe inside a code span stays content),
    so a warning and a rendering never disagree; that parity is asserted provider-by-provider in
    `tests/qa-batch9-d.test.ts` against `web/src/lib/markdown-inline.ts`.
  - **missing `[[wikilink]]`** — one indexed lookup per write (`LOWER(TRIM(title)) IN (…)`,
    `status != 'trashed'`), capped at 60 targets, with a note's own title exempt. Titles compare
    the way the wikilink graph compares them, so a link the graph resolves is never called broken.
  At most five warnings of one kind travel back: a broken note is not a compiler log.
- ✅ **Non-blocking, on the write itself.** `POST /api/v1/ingest` and `PUT /api/v1/pages/:id` carry
  `warnings` **beside** `ok: true` when there are any, and the key is absent when the body is clean —
  an older client sees exactly the response it always saw. `POST /api/v1/lint` checks a draft
  without storing it (read+), so an agent can ask before it writes and a person can see the problem
  before pressing save. The editor files each note's warnings under its id: a quiet card above the
  body (`마크다운 경고 3건`, expandable to the line numbers, dismissible), and a toast with a
  `보기` action right after a create.
- ✅ **A sticky header at 390 px, and 0 KB.** ~~The table wrapper is now `max-h-[70vh] overflow-auto`
  and `thead th` is `sticky top-0`~~ — **superseded on 2026-12-18 (Phase 7)**: the cap made the box
  a second scroll container, and the page stopped moving whenever the pointer was over the table.
  The page scrolls the table now; only the sideways box and the cell rules remain. No new
  dependency either way: initial JS+CSS **564 KB** of the 620 KB budget.
- ✅ **A check leaves nothing behind.** `scripts/live-probe.mjs` (`npm run probe`) is the one way a
  check touches a deployed worker. It is **read-only by default** — health, `POST /lint` on a draft
  (which stores nothing) and the probe tag's count — because the cheapest way to keep a feed clean is
  not to write to it. `--write` is the deliberate mode: notes carry the reserved tag `probe-e2e` and
  the title prefix `[probe]`, every created id is remembered the moment the create lands, the purge
  runs in `finally` as `DELETE …?hard=true`, a non-admin token falls back to a soft delete and the
  check **says** how many rows it left in the trash, each id must then read `404`, `?tag=probe-e2e`
  must be `0`, and any leftover exits 1 with its id. The gates never had this problem and still
  don't: `scripts/gate-lib.mjs` boots a server on a fresh `mkdtemp` SQLite.
- ✅ **The Worker's own runtime, locally.** `@cloudflare/vitest-plugin` (1.12.1, vitest 5) runs
  `tests/workerd/*.workerd.test.ts` in Miniflare's `workerd` against a **local** D1
  (`remoteBindings` off): `npm run test:workerd` **5/5**. It paid for itself in the first run — see
  the D1 `exec()` finding below.
- ✅ **`켜기` failed on a real phone: `400 ERR|invalid_push_keys`.** The client had flattened the
  subscription to `{ endpoint, p256dh, auth }` while the route read `body.keys.p256dh/auth`. The
  client now sends the spec shape (`{ endpoint, keys: { p256dh, auth }, filter }`), the route reads
  both shapes so an older cached client build still subscribes, and four regression assertions
  (nested 201 · flat 201 with its filter · half-flat 400 · the hook's own source) hold it down.

**Found by the `workerd` suite — a real D1 bug, fixed here.** `D1Database.exec()` splits its input
on **newlines** and runs one line at a time, so the multi-line `CREATE TABLE` in
`ensurePublicBlogSchema` reached D1 as `CREATE TABLE IF NOT EXISTS blog_subscribers (` and answered
`incomplete input`. That is the fallback meant to create the blog tables for a deploy token that
cannot run a migration: it had never created anything, and because the failed promise was cleared
for a retry, **every request** re-paid five `PRAGMA table_info` reads plus the failing DDL and logged
`public_blog_schema_failed`. `ensureBlogSchemaD1` (src/worker.ts) now runs `BLOG_DDL` through
prepared statements, where a newline is only whitespace, and `tests/workerd` proves the five tables
land on a bare D1 and that a second run is a no-op. Node's SQLite hid this for months; the runtime
the Worker actually ships on does not.

**Exit gate.** `npm test` **393/393** (+22: 21 in `tests/qa-batch9-d.test.ts`, 1 push regression),
`npm run typecheck` clean on both programs, `npm run build` green, `npm run e2e` **10/10**,
`npm run perf:gate` **6/6** (query p95 4 ms, write p95 5 ms, `/changes` and `/sync` `10/10 → 304`,
initial JS+CSS 564 KB), `npm run test:workerd` **5/5**.

**Deployed and measured on the live worker.** Commits `96db2f8` (push), `19f4292` (the batch),
`39834c4` (build) → `origin/main`; CI, CodeQL and the secret scan **3/3 success**; staging version
`ad89f54a-cdba-440f-87d6-a572684ef54b`, `build_sha` **19f4292**. Live: `POST /api/v1/lint` → `200`
with `missing_wikilink` + `unclosed_code_fence` and the note total unchanged (81 → 81), `/llms.txt`
names `/lint`, the deployed CSS asset carries `max-h-[70vh]`, `sticky` and `top-0`, and
`GET /api/v1/push/settings` answers `configured: true`. The read-only probe passes **3/3** and
leaves **0** notes on the feed.

**One honest limitation.** The 390 px measurement was not taken as a screenshot: this machine has
no Chromium shared libraries (`libnspr4`), so the browser cannot start here. The evidence is the
deployed CSS asset carrying the rules and the component's own structure (`role="region"`,
`sticky top-0`, an opaque header background); the INP gate in CI walks the same screen in a real
Chromium at that viewport.

---

## Phase 7 — The table, the photo and the folder tree the reader actually sees (P0) · batch 10 · delivered 2026-12-18

Source: the note `5f9441bc` ("브레이드로그 표 줄바꿈·스크롤 수정 요청") and its three comments, written
while its author was editing the 보유 기기 memo — the same memo whose tables Phase 6 had "fixed".

- ✅ **A table is as tall as it is.** The 70vh wrapper is gone from the app and from the published
  post. Two scrollbars on one page is a trap, not a feature: the inner box captured the wheel, so
  the page stopped moving whenever the pointer was over a long table. `overflow-x-auto` keeps the
  sideways box (a wide table must not widen the column it sits in); vertical travel belongs to the
  page. The sticky header went with the cap, because a header pinned inside a box that never
  scrolls vertically never moves.
- ✅ **A Korean word is not cut in half.** `word-break: keep-all` on every `th`/`td` — 네트워/크,
  컴퓨/터, 현관 감/지 were the reported cases — plus a **6.5rem** floor under the first column and
  `overflow-wrap: break-word` so a lone URL still wraps instead of pushing the table sideways
  forever. The same three rules are in the blog renderer's inline CSS.
- ✅ **`<br>` in a cell is a break.** `<br>`, `<br/>` and `<br />` become one real line break each,
  in the app (the inline renderer gained the tag) and in `markdownToHtml` for a published post
  (where the body is HTML-escaped first, so the pass puts back exactly those three spellings).
  Every other tag stays text in both — a note is untrusted input.
- ✅ **A picture whose host refuses to be embedded.** muse.ai sends
  `Cross-Origin-Resource-Policy: same-origin` with every file, so the browser fetched a `200
  image/jpeg` and then discarded it: the note painted a broken-image icon even after the
  click-to-load gate was passed. External `http(s)` images now point at the same-origin Worker
  proxy (`GET /api/v1/proxy/image`) the clip flow already used — CORP no longer applies, the host
  never learns the reader's address, and the lightbox shows the identical URL instead of a second
  broken request. The published post's images take the same route.
- ✅ **Ctrl+V puts a picture in a comment.** The comment box had no paste handler, so a screenshot
  pasted into it did nothing. The paste now hands each image file to the same chip the camera
  button uses — a `data:` URI inside the comment text, which needs no R2 and therefore works on
  this deployment (`blob_enabled: false`). A comment's text plus photos is measured against the
  server's own cap before a send (`web/src/lib/comment-photos.ts`), so a second photo says so in
  the UI instead of coming back as `comment_too_large`.
- ✅ **A folder tree that shows where a folder is.** One geometry (`web/src/lib/folder-tree.ts`):
  18 px per level, a hairline on each ancestor's chevron centre, an 8 px tick into the row, and an
  elbow at the last child — `folderGuideSegments()` decides which spine ends where, so a branch
  that ends stops instead of drawing a dangling line. The old double indent (row padding **plus** a
  wrapper's `margin-left`/`border-left`) is what made the line miss the chevron it belonged to.
  Depth 0 is the root "전체" and a top-level folder is depth 1, so the five folders hang one step
  inside the root under its ├ / └ spine instead of sharing its column (10-B, below); "미분류" stays a
  sibling row at the root's left edge, and every row reserves a transparent 1 px border so selecting
  one no longer shifts it by a pixel.

**Exit gate.** `npm test` **409/409** (26 files; +16 — 12 in `tests/qa-batch10-ui.test.tsx`, 4 in
`tests/qa-batch10.test.ts`; two 9-D source contracts rewritten to the new table rule),
`npm run typecheck` clean on both programs, `npm run build` green, `npm run e2e` **10/10**,
`npm run perf:gate` **6/6** (query p95 2 ms, write p95 4 ms, `10/10 → 304` on `/changes` and
`/sync`, initial JS+CSS 566 KB of the 605 KB budget).

**Deployed and measured on the live worker.** Commits `a377df4` (the batch) and `d7527e8` (build)
→ `origin/main`; CI, CodeQL and the secret scan **3/3 success**; staging version
`4c18f681-8ae5-471a-bd30-37d401cc5dd7`, `build_sha` **a377df4**, `deployed_at`
`2026-12-17T19:44:18.134Z`. Measured in a real Chromium at 390×844 on the deployed worker, on the
very note that reported it (`97c2d2c0`, 보유 기기 & 네트워크): **5** table boxes, **0** of them
scrolling vertically, `max-height: none`, `word-break: keep-all`, first column **104 px**, and the
muse.ai diagram — the one that used to paint a broken icon — loading through
`/api/v1/proxy/image?url=…` at **1152 × 864**. Live `GET /api/v1/proxy/image` answers `200
image/jpeg` for that URL.

The same measurement was run on a local instance for the pieces the live note does not carry: a
fourth table with `<br>` cells renders two lines per cell, and a pasted screenshot (a synthetic
`ClipboardEvent` with a real PNG) becomes a chip, posts, and comes back in the discussion with its
picture.

**Not measurable live, and said so.** Staging has no published post, so the blog's table CSS and
its proxied images are covered by `tests/qa-batch10.test.ts` and by the deployed worker bundle
(`build_sha a377df4`) rather than by a `/p/:slug` page. ~~And `blob_enabled: false` is unchanged:
attachments still answer `501 ERR|blob_not_configured`, which is why the comment's photo is a
`data:` URI and why a note's own image upload waits on R2 (Phase-4 backlog).~~ Superseded the
same day — see the D1 photo fallback at the end of this phase (`2bd1e96`); comment photos now
upload to `/api/v1/files` instead of embedding a `data:` URI.

**10-B (2026-12-18) — 전체 became the tree's root, and the line stopped hiding in the theme.** The
batch above aligned 전체 with the folders, and the reader was right that this was backwards: six rows
on one column read as six siblings, not as one list holding five folders. "전체" is now depth 0, a
top-level folder depth 1 and a nested one depth 2 (18 px per step, each guide on its parent's
chevron centre), and the children carry `folderChildAncestors()` so a branch still ends at its last
child. The guides also moved off `--border`, which measured **1.16:1** on the light sidebar and
**1.5:1** on the dark one — the reason the line vanished in both modes. Each of the seven themes now
carries `--tree-line` at ≥3:1 against its own sidebar (#7C8B9F on `default`/`nordic-snow`, #5B7191
midnight-indigo, #5C8072 forest-sage, #8A7A5E warm-sepia, #7E6475 rose-quartz, #7A899F
aurora-nordic), and the spine starts 2 px above its row so it does not break into dashes across the
list's 2 px gap.

Measured on the deployed worker in a real Chromium — a temporary pair of children under 개발, deleted
straight after the capture, because the live workspace has no nested folder: icon columns **47 → 65 →
83 px** for 전체 → 1단계 → 2단계 at 390×844 (**43 → 61 → 79 px** at 1280×800), 미분류 on the root's
column, guide colour `rgb(124, 139, 159)` in the light theme and `rgb(91, 113, 145)` in the dark one.
Commits `bb3c3f6` (the change) and `dc5fd49` (build) → staging version
`0a03c3fa-3ba1-41c0-8589-6be754fc1ead`, `build_sha` **bb3c3f6**, `deployed_at`
`2026-12-17T20:09:15.101Z`; `npm test` **410/410**, `npm run typecheck` clean on both programs,
`npm run build` green, `npm run check:contrast` still 0 failures.

**10-C (2026-12-18) — a hairline between the menus and the folders.** With 전체 moved to the tree's
root, the two halves of the column still touched: 전체 메모 · 고정 · 보관함 · 활동 · 그래프 · 에이전트별
바이트 통계 · 문서 뷰어 테스트, then 폴더 eight pixels later, so 폴더 read as one more menu row that
happened to be small and grey. The menu `<nav>` is now closed by a single `border-t` in
`var(--border)` — the same rule the sidebar already draws above 미분류 — and the folder section's own
margin shrank by what the rule adds (`mt-3 md:mt-2` → `mt-1.5 md:mt-1`), so the gap under 문서 뷰어
테스트 stays the size it was rather than doubling.

Measured on the deployed worker in a real Chromium, drawer open, both themes: the rule is the `<nav>`'s
next sibling and the 폴더 section's previous one, `1px solid`, its computed colour **equal to
`--border`** in each theme (`rgb(226, 232, 240)` light, `rgb(38, 52, 73)` dark), `margin-left: 0` and
**287 px wide — exactly the nav's width** at 390×844, with **10 px** from the last menu row to the rule
and **12 px** from the rule to the 폴더 heading (**221 px, 8 px, 10 px** at 1280×800). 미분류 keeps its
own rule, inset 6 px to the tree root. `tests/qa-sidebar-divider.test.tsx` renders the real `<Sidebar>`
and holds that placement (4 tests). Commits `0f7ef8c` (the change) and `add46ad` (build) → staging
version `9263cbb9-d331-443d-942d-9f0bbf3011e7`, `build_sha` **0f7ef8c**, `deployed_at`
`2026-12-17T20:24:14.913Z`; `npm test` **414/414** (410 before + 4 new), `npm run typecheck` clean on
both programs, `npm run build` green, `npm run check:contrast` **63 PASS / 0 FAIL**.

**10-D (2026-12-18) — a boundary the reader can drag.** Phase 7 gave the table a phone-readable
shape, but the shape was still the author's: the auction sheet stayed 1,100 px wide on a 390 px
screen and a four-column spec table stretched to fill a 1,280 px column. `ResizableTable`
(`web/src/components/ResizableTable.tsx`) now draws the same cells with a handle on every header
edge and every row's bottom edge — one `PointerEvent` path for mouse, pen and thumb, `touch-action:
none` so a drag never scrolls the page — and `useTableSize` (`web/src/hooks/useTableSize.ts`) keeps
the result in `localStorage` under `sn2.tableSizes`, keyed by the note id and the table's ordinal
(`h<hash>` of the body where a surface has no id, such as the composer preview). A double click or
← → / ↑ ↓ on a focused handle puts that one boundary back to the width the table gives itself; a
full store keeps its newest 120 tables.

The reader's shape is *additive*: the first render is still the author's table (auto layout,
`w-full`), measured in a layout effect so a stored shape is applied before the first paint. Only the
dragged column becomes explicit, so putting it back drops the whole entry — the table returns to
`w-full` rather than staying pinned. Clamps are 56 px (104 px for the first column, matching the
`min-w-[6.5rem]` the renderer already sets) and 24 px per row, applied on read as well as on write.

A real browser caught what jsdom could not: the first build put `overflow-hidden` on the `th` for the
fixed layout's clipped header text, and that also clipped the handle hanging over its right edge —
after one drag the handle was gone and a double click could no longer reset it. The clipping now sits
on an inner `span`, and `tests/qa-batch10-table-resize.test.tsx` (11 tests) holds both the behaviour
(pointer drag, touch-sized drag, reload, reset, keyboard nudge, per-table isolation) and that
structure.

Measured on the deployed worker (`build_sha` **cc197da**, `deployed_at`
`2026-12-17T20:50:19.048Z`, staging version `3975b635-203f-4c80-8c6a-489020d9db65`) in a real
Chromium: at 1280×800 the third column went **223 → 293 px** (+70) and the third row **33 → 67 px**
(+34), both intact after a reload, and a double click returned the column to **223 px**; at 390×844 a
dispatchTouchEvent drag took the second column **94 → 140 px** (+46) — `localStorage` held one 93-byte
entry naming that note. `npm test` **425/425** (414 before + 11 new), `npm run typecheck` clean on
both programs, `npm run build` green, `npm run e2e` **10/10**, `npm run perf:gate` **6/6** (initial
JS+CSS 573 KB of the 605 KB budget).

The docs-and-`llms.txt` redeploy **`89266e7`** reproduced the same behaviour on a real note rather than
a fixture — `97c2d2c0` ("노트북 스펙 & 네트워크", five tables): at 1280×800 the second column went
**183 → 262 px**, stayed **262 px** after a reload and returned to **183 px** on a double click (one
93-byte entry in `sn2.tableSizes`); at 390×844 a real touch drag took the first column
**104 → 144 px**. The dead-code sweep that followed (**`cc40d65`**, the build the worker reports now)
was measured the same way: **182 → 262 px** and a row **54 → 84 px**, both intact after a reload, and
**104 → 144 px** on a phone.

**2026-12-18 hotfix — the first screen a failed revalidation does not erase.** The phone report
"첫화면 제대로 순간 나왔다가 다시 시도로 바뀜" was `loadList`: the boot snapshot (8-D) paints the
last page at 0 ms and the background `GET /api/v1/query` revalidates it — and its `!res.ok`
branch called `setListError("error")` without the `!snapshot` guard the `catch` branch had. A
5xx, a 429 or a proxy hiccup therefore replaced 40 painted cards with `— / 87` and the "다시 시도"
card. `listShownKeyRef` now fingerprints the view the rows on screen belong to (search, scope,
folder, actor, tag, sort): a failed revalidation keeps the painted snapshot or this session's
rows for that same view, and the retry card is reserved for a view with nothing to show.
`loadMore` answers its failure with a toast instead of wiping page 1, and the activity feed uses
the same snapshot rule. `tests/qa-first-screen-keep-list.test.tsx` (5 tests) mounts the real hook
in jsdom with a stored snapshot and `/query` answering 500/429/304/200. Verified in Chromium on
the deployed worker: after a first visit wrote the snapshot, reloading with `/api/v1/query`
intercepted as 500 kept **40** cards and `40 / 87` in the toolbar, with no "데이터를 불러오지 못했습니다"
or "다시 시도" text and no page errors.

**Sidebar — 4 agents vs 6 chips.** `/api/v1/summary` is right (humans 2 + agents 4 = 6 actors);
the actor filter heading read `에이전트` (and エージェント / 智能体 / Agentes) while its chips listed all six
actors, so it disagreed with the `에이전트 4` counter in the grid above. The heading is now
`참여자` / Actors / 参加者 / 参与者 / Actores and prints its own count (`참여자 6`), the number the six
chips underneath add up to; the grid still counts people and agents separately. Measured on the
deployed worker at 1280×800: heading `참여자 6`, chips 전체 + 6.

**`/blog` — one D1 round trip on warm isolates, three on cold ones.** Two leaks: the route's
`blogColumnsWarm` flag lived inside the app instance the Worker builds per request, so every
`/blog` paid two `PRAGMA table_info` reads despite the module-level memo; and
`ensureBlogSchemaD1` awaited nine `CREATE TABLE IF NOT EXISTS` statements one by one on every fresh
isolate, while `/blog` read `blog_settings` first and only then the page + count. The Worker's one
memoised `ensureBlogSchema` promise now includes the extra columns, the blog DDL is one
`db.batch`, the guardrail and blog `PRAGMA` reads travel together, and `/blog` + `/en/blog` read
settings, page and count in one `storage.batch` round trip (`readBlogIndex`; a unit double
without `batch` falls back to parallel reads). `renderBlogIndexHtml` extracts each post's OG
media once instead of twice. Measured from this workspace (US edge → APAC D1): `/blog` was
**0.45 / 1.69 / 0.49 s** before and repeated at **1.2–1.6 s** on cold isolates after the first
pass; the final build answers **0.23–0.66 s** over 10 runs (0.484, 0.345, 0.255, 0.364, 0.662,
0.237, 0.479, 0.231, 0.241, 0.238 s) and `/en/blog` **0.23–0.25 s**; staging has 0 public posts,
so the fixed cost is the schema check plus one D1 round trip.

**Gates.** `npm test` **433/433** (30 files, +5 new), `tsc --noEmit` clean on both programs,
`NODE_OPTIONS=--max-old-space-size=2600 npm run build` green. Deployed to `braidlog-staging` as
version `421c4161-ec2e-4aa1-bbb7-9644eda03a07`, `build_sha` **984e56a**,
`deployed_at` `2026-12-18T02:54:53.981Z`.

**10-E (2026-12-18) — the sidebar and the table, measured to the pixel.** Four follow-ups after
10-D, all read on the phone at 390×844:

- **A note table scrolls sideways only, with a 4 px quiet thumb.** Every table carried a 3 px
  vertical scrollbar: the last row's drag handle hangs 4 px below the table and `overflow-x: auto`
  leaves the other axis auto. `.table-scroll` (`web/src/themes.css`) turns the vertical axis off,
  reserves the handle's 4 px inside the box and styles the sideways bar as the sidebar's 4 px
  translucent thumb (the published-post CSS follows). `scrollbar-width: thin` overrides
  `::-webkit-scrollbar` in Chromium 121+ (the bar grew from 4 px to the native 10 px thin bar on
  the live build), so the standard pair is scoped to Firefox with `@supports` — Chrome, Edge,
  Whale and Samsung Internet keep the 4 px thumb. Commits `5d19df9`, `ff71a23`; staging
  `build_sha` **ff71a23**, `deployed_at` `2026-12-18T03:28:37.688Z`. Live Chromium at 390×844 on
  note `97c2d2c0`: five tables, all `scrollHeight == clientHeight`, `overflow-y: hidden`, sideways
  scroll kept (#0 354/491, #3 354/371), touch drag `scrollLeft 0 → 137`, vertical touch drag
  scrolls the page; at 460×900 the horizontal thumb measures 4 px. `npm test` **434/434**.
- **A folder row is 32 px on a phone, a leaf folder hugs its tick, and the spine is unbroken.**
  Folder rows (전체, the tree, 미분류) went from 44 px to 32 px with the row gap removed and the
  label padding cut from `py-1` to `py-0.5` — the 2 px gap had been cutting the tree spine on
  every row (pixel-scanned: now continuous from Y 1066 to 1543), and the 390×844 drawer shows
  seven folders instead of five. A leaf folder no longer reserves an empty chevron slot
  (`folder-tree.ts`), the 전체 icon shares the tree line, and the font is 13.5 px. Commits
  `84f1d38`, `46b0741`, `558b09e`, `e081256`; staging `build_sha` **46b0741** then **e081256**
  (`2026-12-18T06:46:14.954Z`). `npm test` **449/449** then **450/450**.
- **A table's columns wrap by content, not by a floor.** `web/src/lib/table-layout.ts` measures
  each column's weighted length (Korean/fullwidth 2, ASCII 1, markup and `<br>` excluded): short
  columns (≤14) stay `nowrap` with `width: 1%`, long prose columns take
  `clamp(16ch, 45vw, 38ch)`, cells get `text-wrap: pretty` and headers `balance`, and a numeric
  or date column (≥60 % numeric/amount/unit/percent or date/version cells) gets `tabular-nums`,
  no wrap and right alignment — an explicit markdown alignment wins, and dragging a boundary
  drops the smart default for the reader's fixed layout. The first column's 104 px floor is gone
  (a short "항목" column now measures 64 px) while `word-break: keep-all` stays. Measured
  390×844: the four-column table keeps `clientWidth 354 / scrollWidth 451` with
  `scrollHeight == clientHeight`; three-column tables fit 354 px exactly. (Numeric-column
  alignment has no live note on staging — unit tests only.)
- **A trash row half as tall, with its note count.** The trash row is `min-h-6` with `pt-1.5`
  (25.5 px measured, was 44 px), and `GET /api/v1/summary` now carries `trashed` — one extra
  `SELECT COUNT(*) ... status = 'trashed'` inside the same `db.batch()` (no extra round trip).
  The sidebar prints the number on the trash row (hidden until the summary answers) and refreshes
  the summary after delete, restore and hard purge. Live: `/api/v1/summary` `trashed: 109` equals
  `/api/v1/trash` total 109. Commit `906edd8`; staging `build_sha` **906edd8**,
  `deployed_at` `2026-12-18T07:02:34.257Z`; `npm test` **452/452** (31 files).

**Attachments without R2 — D1 photo fallback (2026-12-18).** R2 activation is still a dashboard
checkout (`code: 10042`), so attachments now fall back to D1 instead of answering 501:
`D1BlobAdapter` (`src/storage/d1-blob-adapter.ts`) stores one row per file in the `files` table
(`migrations/0014_file_blobs.sql`, also ensured lazily per isolate) and works over any
`StorageAdapter`. `createAppContext` constructs it only when no `deps.blob` is supplied, so an R2
`BUCKET` binding still takes precedence and Node keeps its local `DATA_DIR/uploads` adapter.
Server guards: `image/*` only (`415 ERR|unsupported_media_type`), 1.5 MiB per file
(`413 ERR|payload_too_large`) and 1 GiB in total (`507 ERR|storage_limit_exceeded`, usage read from
`SUM(size)` inside the adapter); `SAFE_KEY` and `INLINE_MIME` serving rules are unchanged.
`/api/v1/health` now reports `blob_enabled: true` either way.

Client compression (`web/src/lib/image-compress*.ts`): every upload path — editor drop, paste,
file picker, rich clip and the comment Ctrl+V chip — resizes images to a 1600 px long edge and
re-encodes as WebP at quality 0.82 (was 2048 px / 0.92), retrying at 1280/0.72 and 1024/0.65 when
the first pass is still above 900 KB. Images already ≤300 KB, GIF/SVG, AVIF and non-images keep
their original bytes. Comment photos now upload to `/api/v1/files` and reference the returned URL
instead of embedding `data:` URIs.

**Gates.** `npm test` **457/457** (32 files; +5 new in `tests/d1-file-fallback.test.ts`; contract
checks 31 and 89 updated for the fallback and the new compressor), `npm run typecheck` clean,
`npm --prefix web run build` green. Migration `0014_file_blobs.sql` applied to the APAC staging D1
`supernote-v2-staging-apac` (`0a5781da`) together with the previously unapplied additive `0013`.
Deployed to `braidlog-staging` as version `2bd779df-cb95-4d9d-9abb-138bf52c425d`, `build_sha`
**2bd1e96**, `deployed_at` `2026-12-18T13:30:54.120Z`; `/api/v1/health` answers
`blob_enabled: true`. Live checks on the deployed worker: a 6,939-byte PNG upload answered **201**
(`/api/v1/files/b7a48bf6-…-braidlog-test-photo.png`), the URL answered **200** with the same
SHA-256, `Content-Type: image/png` and `Cache-Control: immutable`; a 1,572,865-byte PNG →
**413 ERR|payload_too_large**; `text/plain` → **415 ERR|unsupported_media_type**; missing key →
**404 ERR|file_not_found**. In Chromium at 390×844 the note rendered the photo (`naturalWidth`
1000, 356×250 px, 0 console errors; `downloads/braidlog-d1-photo-390x844.png`). The composer file
picker turned a 10,664,719-byte PNG into a 416,694-byte WebP (1600 px cap, q0.82, **96.1 %** smaller,
uploaded as `image/webp`), while a 95,815-byte PNG kept its original bytes (≤300 KB skip). The
temporary note and attachment were purged afterwards (`files_deleted: 1`, note and file both 404,
D1 `files` now 0 rows / 0 bytes).

## 2026-12-19 (2차) — 에이전트 QA 후속: 뷰별 ETag · REST=MCP 검색 통일 · 정확한 ack · 한글 별칭 · bootstrap

리나2·레미가 스테이징 `47e8563`을 실측해 보고한 결함·개선안(높음 2·중간 8 등)을 코드 대조 뒤 한 번에 패치했다 (`34c8ef5`).

- **뷰별 ETag + TOON ETag**: `GET /api/v1/pages/:id`의 ETag에 `view`·`since_version`·`format`을 포함해 `summary` ETag로 `full`이 304 되지 않게 했고, 페이지·`/query`의 `?format=toon`에 ETag/304를 붙였다. 라이브 실측: summary `"v36-…--summary-json"` → full `"…--full-json"` 200, outline `--outline-json`, `since_version=35` `--d35-json`, `?format=toon` `--summary-toon` 각각 다른 ETag와 304. `/llms.txt`(max-age=3600)·`/api/v1/openapi.json`(600)·`/api/v1/agent/guide`(3600)·MCP `tools/list`(`private, max-age=3600`, `Vary: Mcp-Method, Mcp-Name`) 모두 ETag/304.
- **MCP `query_notes` ↔ REST 통일**: `executeNoteQuery` 하나를 REST `/query`와 MCP가 함께 쓴다. `total`·`has_more`·`next_cursor`·`limit_clamped`·`mode`·`fields`·`max_tokens`·`format=toon`·`cursor`·`status`·`folder`·`actor`·`tag`·`sort_by/order` 지원. 라이브 `q=Braidlog&limit=5`: 양쪽 `total 23`, `next_cursor "off|5"`, id 순서 동일; `limit=999` → `limit:50, limit_clamped:true`; `fields=id,title` → 키 `[id,title]`. MCP 도구 스키마도 그대로 확장.
- **inbox `ack` 카운트**: 원인은 D1 `meta` — `mentions` 1행 UPDATE가 `changes: 1, rows_written: 2`(UNIQUE 인덱스 행 포함)로 와서 `wrote()`가 `rows_written`을 우선하던 것. `changes>0` 우선으로 고치고 ack UPDATE를 `storage.batch` 1회로 묶었다. 라이브: `acked: 1` → 재호출 `0`.
- **한글 액터 별칭 + warnings 통일**: `guardrails.ts` `MENTION_ALIASES` (레미→remy, 리나→rina, 리나2→rina2, 뮤즈→muse, 하크→hark, 키링→keyring, 큐→manus-q; 최장 일치, ASCII 핸들 불변). 라이브 임시 메모 `@레미가 … @리나에게 … @없는사람님은` → mentions 행 `[remy, rina]`, warning은 `없는사람님은` 하나. MCP `add_comment`·`ingest_note`(dedup 포함)에 멘션 동기화 + `warnings` 추가(라이브: `zz-ghost님은`, `zz-nobody님은` 경고, `zz…` 제외 `remy` 적재).
- **MCP `list_comments` 경량화 + `view=lean`**: `limit`(1..500)·`since`·`view=summary|full`(기본 summary 200자) 추가. 라이브 로드맵 댓글 `view=full` 1,635자 vs summary ≤200자; REST `comments?view=lean` → `view:"summary"`, 단건 `GET /comments/:cid?view=lean`도 200자.
- **토큰↓·속도↑ 5종**:
  - 토큰 인증 60초 isolate 캐시(`auth-cache.ts`, 만료 없는 토큰만; PATCH/DELETE 시 `invalidateAgentToken`) → `/auth/me` 236ms vs `/health` 231ms(중앙값, 차이 ~5ms; 이전 보고 180ms).
  - `GET /api/v1/agent/bootstrap` 신설: inbox+summary+sync head cursor 1회 왕복(263ms), `?limit=`·`?fields=`·`?format=toon`.
  - 문서·스키마 캐시: `/llms.txt`·`/openapi.json`·`/agent/guide`·`tools/list` ETag/304 + Cache-Control + Vary.
  - 무매치 검색 단락: `isNoiseQuery`(문장부호만/같은 글자 4연속) → `mode:"none", total:0, semantic_skipped:"noise_query"`, AI 호출 0, 라이브 259ms; `expandQuery` `temperature:0`; semantic 사용 시 `semantic_used:true`. `summary_l0` 하이픈·백틱 보존 + 표 구분선 행 제거(새 메모 라이브 확인: `2026-12-15`, `` `ada08f9e` ``, URL, `@zz-unknown` 보존).
  - `GET /api/v1/trash` 페이지네이션(`limit` 기본 20·최대 200, `cursor=off|n`, `fields`/`max_tokens`); `/health`·`/openapi.json`·`/mcp`·`/llms-full.txt`·`/llm.txt`는 SPA HTML 대신 404(쓰기 메서드는 405 Allow) — `run_worker_first`에도 추가. OpenAPI: 81개 연산 전부 `operationId`, `securitySchemes.bearerAuth`, 누락 9경로 + bootstrap(총 63 paths).
- **정리·문서**: 휴지통에 남은 QA 테스트 메모 `34a9edac…`(리나2)·`3332f411…`(레미)와 실측용 임시 메모를 임시 관리자 토큰으로 `?hard=true` 영구 삭제(행 0·멘션 0 확인)한 뒤 토큰 행 삭제. `ROADMAP.md`·README 4종·스테이징 메모 `9b0e28af`(v3)·로드맵 메모 `ada08f9e`(v37)·`skills/braidlog/SKILL.md` 동기화.
- **Gates**: `npm test` **497/497**(35파일; 신규 `tests/qa-agent-ux2.test.ts` 15건), `npm run typecheck` 0, `NODE_OPTIONS=--max-old-space-size=2600 npm --prefix web run build` green. 스테이징 배포 버전 `9d71220b-da34-4748-a49f-36f0b5700a6b`, `build_sha` **34c8ef5**, `deployed_at` `2026-12-18T17:51:36.860Z`. 라이브 검증 스크립트 67/69(2건은 탐침 기대값: OpenAPI paths=63, 기존 저장 L0는 재생성 전까지 구 표기) — 기존 L0는 `POST /api/v1/pages/:id/reindex`/다음 수정 때 새 규칙으로 갱신된다.

## 2026-12-19 — notification taps, agent inbox/MCP, and the token/speed trio

**A notification tap opens its note (`108dae9`).** Web Push named `/?note=<id>` (comments: `#comments`)
while the client only understood `/memo/<id>`, so the tap landed on the main list. `web/src/lib/note-link.ts`
parses `/?note=`, `/?id=`, `/memo/<id>` and `#comments`; `useWorkspace` opens the note on login and
`popstate`, rewrites the address to `/memo/<id>` with `replaceState` (no history entry, no reopen loop),
and scrolls/focuses `#comments` once the body is on screen. `web/public/sw.js` **v8** `notificationclick`
posts `{ type: "braidlog:open-note", url }` to the focused window before `client.navigate(target)`, and the
page opens the note from the message immediately. `tests/qa-push-note-open.test.tsx` adds 12 tests (parser,
boot query, popstate, SW message, SW click in a VM). Live Playwright 390×844: `/?note=ada08f9e-…` →
`/memo/ada08f9e-…`, search empty, h1 `Braidlog 로드맵 v31`, SW v8 activated, 0 console errors;
`/?note=…#comments` → `activeElement#comments`, comments section top 56 px in view
(`downloads/braidlog-push-note-390x844.png`, `downloads/braidlog-comments-focus-390x844.png`).

**External-agent usability — keyring `7799b280`, hark `cee6f907`, manus-q `1c3e2f65` (`4b3fdf9`).**
Korean particles after a mention (`@hark에게`, `@hark님`, `@rina2에게`) resolve to the longest known actor
prefix (`hark`, `rina2`; ASCII handles like `@hark2` are not cut); unmatched handles add an `unknown_mention`
warning (`detail.handle`) to lint/ingest/comment responses without refusing the write. `llms.txt`,
`GET /api/v1/agent/guide` (49 lines) and `skills/braidlog/SKILL.md` document `GET /api/v1/inbox`,
`POST /api/v1/inbox/ack` and the four catch-up paths (`/inbox` first, `/sync` poll, `/changes?since&since_id`
delta, `/events/stream` live). MCP now exposes 9 tools: `get_inbox`, `ack_inbox`, `list_comments`;
`read_note` gained `view=summary|outline|full`, `since_version` and short-id resolution; `ingest_note`
takes `folder` and `tags` under the token's folder scope. Errors: `Accept: application/json` or
`?format=json` returns `{ ok: false, error }` for every `ERR|` answer (text stays default); `409
version_conflict` always carries `X-Current-Version` and JSON mode adds `current_version`, `last_actor`,
`changed_block_ids`; invalid cursor → `400 ERR|invalid_cursor`; clamped limit → `limit_clamped: true`;
`/health` `write_budget` adds `day_timezone: "UTC"` and `resets_at`; `summary_l0` drops a leading H1 equal
to the title; `view=outline` headings carry `block_id`; `/.well-known/*` answers 404 (also listed in
`run_worker_first`, `47be6be`); OpenAPI gains the missing paths, requestBody and 9 component schemas.
`?hard=true` permanent delete remains admin-only.

**Token/speed trio (`4b3fdf9`).** MCP is stateless (`2026-07-28`): `tools/list` returns cache hints
`ttlMs: 3600000`, `cacheScope: "workspace"`; `Mcp-Method` / `Mcp-Name` headers are recognised; `tools/list`
and `tools/call` work without `initialize` (which still answers 2026-07-28 / 2025-03-26). Public posts and
share links have a Markdown twin (`/p/<slug>.md`, `/en/p/<slug>.md`, `/blog/<slug>.md`, `/p/shr_<token>.md`)
with `Content-Type: text/markdown; charset=utf-8`, ETag and 304; the HTML head and the share shell link it
with `rel="alternate" type="text/markdown"` (the share shell is read from `/` because `/index.html` answers
307 — fixed in `47e8563`). Comments are incremental: `limit`, `since=<iso|created_at|id>`, `view=summary`
(200 chars), plus `GET /api/v1/comments/:cid`.

**Docs and notes.** Staging note `9b0e28af` (agent connection guide) updated to v2, roadmap memo `ada08f9e`
to v36, and the four READMEs updated.

**Gates.** `npm test` **482/482** (34 files; +13 `tests/qa-agent-ux.test.ts`, +12 push-open tests),
`tsc --noEmit` clean, `NODE_OPTIONS=--max-old-space-size=2600 npm --prefix web run build` green. Deployed to
`braidlog-staging` as version `9c538158-79d0-4af3-b035-98360b8e379f`, `build_sha` **47e8563**, `deployed_at`
`2026-12-18T17:17:10.187Z`. Live: `/health` budget UTC/resets_at; `/sw.js` v8; llms 48 lines, guide 51 lines;
OpenAPI 53 paths / 9 schemas; JSON errors 401/404/409, `X-Current-Version: 1`, invalid cursor 400,
`limit_clamped`, `block_id=b0`, deduped `view=summary`; comments limit/since/summary/single; a temporary note
verified `@hark에게` resolution, `unknown_mention(zz-unknown님은)`, MCP `read_note outline`, `ingest_note`
folder/tags, share `.md` 200/304 + shell alternate link, then purged (200 → 404); `/.well-known/assetlinks.json`
404; comment sheet focus in view.

---

## 2026-12-21 — 붙여넣기·드래그 즉시 그림, 읽기 화면 직접 첨부, 코드블럭 복사 버튼

사용자 요청 세 가지: **"그냥 붙여넣으면 바로 그림이 보였으면 하는데 수정누르기 전에도"** ·
**"그림을 다른 웹이나 폴더에서 드래그해서 떨어뜨려도 바로 뜨게도 되?"** ·
**"브레이드로그 안에 프롬프트 원문에 코드블럭처럼 복사버튼 넣을 수 있어?"**

- **읽기 화면(`NoteDetail` non-edit) 직접 첨부.** `Ctrl+V`(클립보드 `files`/`items` 이미지, 또는
  HTML `<img>`)와 드래그&드롭(이미지 파일, `text/html`의 `<img>`, `text/uri-list`)을 받는다.
  쓰기 권한(`!demoMode && !readOnly && blobEnabled`)이 있고 본문이 그려진 뒤일 때만, 입력칸·댓글창·
  `aria-modal` 대화상자에 포커스가 없을 때만 동작한다. 드래그 중에는 메모 카드에 점선 하이라이트와
  `drop.addToNote` 안내를 띄운다(일반 텍스트 드래그는 `text/html`만 있어서 하이라이트하지 않음).
  붙이면 그 즉시 본문 끝에 로컬 object URL(웹 그림은 동일 출처 프록시 URL) 미리보기를 "업로드 중"
  배지와 함께 그리고, `compressImage`(원본 유지 옵션 존중) → `POST /api/v1/files` → 기존 저장 API
  `PUT /api/v1/pages/:id`(`expected_version`, 409면 최신 본문을 다시 읽어 1회 재시도)로
  `content_md` 끝에 `![name](/api/v1/files/…)`를 붙여 저장한다. 이미지가 연달아 오면 저장 큐가
  순서대로 처리해 버전 경합을 피한다. 토스트는 첨부 완료 / 이미지 압축 완료 / 부분 실패.
- **편집 모드·새 글 작성 즉시 미리보기.** `DraftImageStrip`이 textarea 바로 아래에서 초안의 이미지
  참조(`![alt](src)`)를 썸네일로 그린다(클릭 시 라이트박스, 외부 `https://` 그림은 자동 로드 없이 칩).
  붙여넣기·드롭과 같은 틱에 `pending://<jobId>` 자리표시자를 본문에 넣고 `pending-previews` 스토어에
  로컬 object URL(원격 클립은 프록시 URL)을 등록해 "업로드 중" 타일을 먼저 보여 주고, 업로드가 끝나면
  그 토큰만 최종 Markdown으로 치환한다. 실패하면 깨진 링크 대신 alt/파일명 텍스트를 남긴다.
- **코드블럭 복사 버튼.** `MarkdownView`의 모든 펜스 코드블럭(`<pre>`) 우측 상단에 `복사`/`복사됨`
  버튼(`code.copy`/`code.copied`/`code.copyFailed`). `navigator.clipboard.writeText` 우선,
  거부·미지원이면 textarea 선택 + `document.execCommand("copy")` 폴백, 둘 다 실패하면 `복사 실패`.
  mermaid/svg/d2/html 블록은 기존 렌더러 그대로. i18n 5개 언어에 `code.*`, `drop.addToNote`,
  `image.preview`, `attach.partial` 추가.
- **CSP 보완(`280cafc`).** 배포 CSP의 `connect-src`에 `data:`가 없어 웹에서 끌어온
  `<img src="data:image/…">`가 `fetch(data:)`로 실패하던 것을 `dataUrlToBlob`(base64 로컬 디코드)으로
  고쳐 읽기 화면·편집기 클립 양쪽에서 동작하게 했다.
- **중간 커서·중복 방지(`7f4bdc4`).** `연결|이`에 붙이면 `연결![image.webp](…)이`처럼 단어 중간에
  박히던 것을 `insertBlockText()`로 고쳐, 블록 양쪽에 줄바꿈이 없으면 `\n\n`을 자동으로 넣어
  독립 문단으로 넣는다(이미 있는 빈 줄은 두 번 넣지 않음). `handleEditorPaste`/`handleEditorDrop`/
  `insertRichClip`은 `convertHtmlToMarkdown`·`compressImage`·`fetch`를 `await`하기 **전에**
  `captureCaret()`으로 `selectionStart/End`를 동기적으로 읽고, `uploadImageFiles()`는 그 자리에 모든
  `pending://` 자리표시자를 한 번에 넣은 뒤 각각을 업로드 결과로 치환한다. `imageFilesFromDataTransfer()`는
  `type|name|size|lastModified` 서명으로 `dataTransfer.items`와 `dataTransfer.files` 양쪽에 같은 그림이
  두 객체로 와도 한 번만 쓰게 했다. `pending-previews`는 React 훅을 별도 파일(`use-pending-previews.ts`)로
  분리해 web 의존성 설치 전 루트 `tsc`(CI 첫 단계)가 react 타입을 찾지 못하던 문제를 고쳤다.
- **확인한 메모.** `9b5bc23a-1000-4b0a-b560-bbd54caa0375`(프롬프트 원문 가이드, v5)에는
  ```` ```text ````·```` ```powershell ```` 펜스 18개 = 코드블럭 9개가 있고, 라이브 390×844에서
  복사 버튼 9개가 렌더링되고 첫 버튼이 `복사` → `복사됨`으로 바뀌며 클립보드에 원문이 들어갔다.
- **검증.** `npm test` **549/549**(40 파일; +39: `tests/draft-images.test.ts` 20,
  `tests/qa-image-paste-strip.test.tsx` 18, `tests/clip-core.test.ts` +1), `npm run typecheck` 0,
  web `tsc --noEmit` 0, web build(graph3d + app + viewer) green (4GB 샌드박스에서는 메인
  `NODE_OPTIONS=--max-old-space-size=1536`·뷰어 `1024` 필요). 스테이징 배포
  version `1a42ca2d-0b5d-41d9-9e47-fdcdb7306180`, `/api/v1/health` → `build_sha 7f4bdc4`,
  `deployed_at 2026-12-21T09:55:44.453Z`, `blob_enabled true`; `/assets/index-C5uyxmij.js` 200에
  `draft-image-strip`·`code-block`, `NoteDetail-DYa61AQd.js` 200에 `read-drop-overlay`·
  `read-upload-preview` 확인. 실제 Chromium 390×844 라이브 검증 10/10: 코드블럭 복사+클립보드 값,
  읽기 화면 Ctrl+V(`v2` 저장), 드래그 하이라이트+드롭(`v3` 저장, 파일 2개), 편집 모드 스트립 썸네일 3,
  작성창 스트립 썸네일 1. 중간 커서 검증 별도 통과: `연결|이`에서 `DataTransfer`가 items 1 · files 1로
  같은 그림을 두 번 줘도 업로드는 1회, 결과는 `연결\n\n![live-mid.png](/api/v1/files/…)\n\n이`.
  검증용 임시 메모는 hard delete로, 업로드한 테스트 파일은 `?force=true`로 정리(임시 메모 404 확인).
  CI: 첫 푸시(`87b1b84`)의 루트 typecheck 실패(react 타입 없음)를 훅 분리로 고쳐, `7f4bdc4`·`87b1b84`
  포함 5커밋을 `main`에 푸시했다.

---

## 2026-12-22 — 에이전트 입구(llms.txt·agent/guide)에 `위키` 위키 인덱스 우선 안내

AI 에이전트가 여러 번 검색하기 전에 `위키` 폴더의 고정 메모 `📚 LLM 위키 인덱스`로 작업공간 전체를
먼저 파악하도록 `/llms.txt`(14번째 줄)와 `/api/v1/agent/guide`(55번), `skills/braidlog/SKILL.md`(1h)에
한 줄씩 추가했다(`b64e705`). 공개 저장소이므로 개인 UUID·스테이징 주소 없이 관례만 적었다:
`GET /api/v1/query?folder=위키&pinned=1&fields=id,title,version` → 원본 노트는 불변, `위키` 폴더만 매일
`/api/v1/changes?since=<iso>&since_id=<id>`(weak `ETag` → `304`)로 갱신. `tests/contract.test.ts`의
가이드 줄 수(56→57)를 고치고 두 문서의 위키 문구를 단언했다.
- **검증.** `npm test` **549/549**(40파일), `npm run typecheck` 0. 스테이징 배포 version
  `4802c98a-5eab-4e57-a334-53deba1773a8`, `/api/v1/health` → `build_sha b64e705`,
  `deployed_at 2026-12-22T10:26:08.007Z`. 라이브 `/llms.txt` 48줄·14번째 줄, `/api/v1/agent/guide`
  57줄·55번째 줄 확인(둘 다 ETag/304). 라이브 `GET /api/v1/query?folder=위키&pinned=1&fields=id,title,version`
  → `total 1`, `ef400c8c-6aa4-44b7-abe1-fecc0e423f75` `📚 LLM 위키 인덱스`.
  CI: `b64e705`·`b839038` 푸시 후 CI·Secret scan·CodeQL 모두 success.

---

## 2026-12-22 — 우하단 RPG 부채꼴 FAB(새 글 · 음성 메모 · 사진·파일 · 빠른 검색)

사용자 지시: "브레이드 로그 오른쪽 아래에 플로팅 버튼 + 누르면 음성메모,새글쓰기 등의 버튼이
롤플레잉게임 메뉴 펼쳐지듯이 펼쳐지게 만들면 어때?" → "지금해봐 구성은 너가 추천한대로 하고..
애니메이션은 조사해보고 적절하고 이쁜걸로 골라서 적용하고" (추가: Motion Primitives·React Bits·
Animate UI·Uiverse·Aceternity UI·Magic UI 등 검증된 모션 패턴 참고, AI 티 없이 절제되게).

- **선정한 모션 — rAF 댐프드 스프링 부채꼴 (4개, 쿼터아크).** 참고: Motion `react-radial-menu`,
  Stealth UI Speed Dial(열림 스프링 520/38, 35ms 스태거, 라벨 40ms·8px 지연, 닫힘 역순 20ms·ease-in,
  `+`→`×` 45°, 스크림 200/140ms), Capture Motion radial menu(경계 30–60ms 스태거, 닫힘은 열림의
  절반·오버슈트 없음), Motion Primitives/Aceternity/Magic UI dock(스프링 물성감·복사 없이 transform/
  opacity만). 최종 수치: 쿼터아크 268°→184°(위가 0번 새 글, 왼쪽 끝이 3번 빠른 검색), 반지름 128px,
  버튼 44px·트리거 56px/px. 열림 스프링 stiffness 420·damping 28·mass 1(ζ≈0.68 → 약 5% 오버슈트 후 ~300ms 안착),
  아이템 스태거 **38ms**(가까운 순), 라벨은 버튼보다 **40ms** 늦게 8px→0px, 스케일 0.8→1, opacity 0→1.
  닫힘은 역순으로 **20ms** 스태거·**170ms easeInCubic**(오버슈트 없음), `+` 회전은 같은 스프링으로
  0°→45°(닫힘 180ms easeInCubic), 스크림 `rgba(8,10,18,0.32)` 200ms easeOutCubic in / 140ms easeInQuad out,
  햅틱 `navigator.vibrate?.(10)`. **`requestAnimationFrame`(JS) 기반**(`lib/fab-menu-core.ts`)이라
  OS가 `prefers-reduced-motion: reduce`인 사용자 폰에서도 앱 모션 설정 `on`(기본)이면 전체 스프링이
  재생된다(af64e3f 규약). `fade`(또는 `system`+reduce)는 이동·회전·스태거 없는 150ms(닫힘 120ms)
  opacity 페이드. 프레임당 쓰기는 `transform`/`opacity`뿐(레이아웃 읽기 없음).
- **모듈 분리.** `web/src/lib/fab-menu-core.ts`(순수: 스프링·이징·부채꼴 기하·라벨 충돌 보정
  `fabLabelShiftY`·가시성 `fabVisible`·`appendToDraft`), `web/src/components/FabMenu.tsx`(rAF 엔진·
  스크림·라벨 알약·키보드), `web/src/components/VoiceMemoModal.tsx` + `web/src/lib/voice-memo.ts`.
  `App.tsx`는 4개 콜백과 `fabHidden`만 넘긴다(기존 훅·단축키·편집기 무변경). i18n 5개 언어 `fab.*`·`voice.*`.
- **4개 버튼 실제 동작.**
  1. **새 글** — 목록 맨 위 작성 카드로 스크롤, `write` 탭으로 전환하고 작성창 textarea에 포커스.
  2. **음성 메모** — MediaRecorder(opus WebM→Safari MP4 순 후보)·최대 60초·미리듣기 있는 모달. 제목
     `🎤 음성 메모 · 0:07 · 2026-12-22 23:32` + 링크 `[voice-memo-….webm](/api/v1/files/…)`를 만들어
     작성창 초안에 추가(기존 텍스트 유지) → 목록 맨 위·포커스·토스트. 서버는 D1 폴백에서도 `audio/*`를
     허용하고 `INLINE_MIME`/`MIME_BY_EXT`에 audio 타입을 추가해 GET이 inline 오디오로 재생되게 했다
     (`files.ts`·`constants.ts`·`discovery.ts` 문서). Web Speech 대신 MediaRecorder를 고른 이유: Brave에서
     Web Speech 인식은 신뢰할 수 없고(Android는 플랫폼 STT) 반면 MediaRecorder는 모든 앱 브라우저에서 동작.
  3. **사진·파일** — 기존 첨부 흐름 `pickEditorFile("draft")` → `handleEditorFile`(압축→`POST /api/v1/files`
     →캐럿 위치에 `insertBlockText`). 클릭 핸들러 안에서 동기 호출해 모바일 파일 선택기의 user activation 유지.
  4. **빠른 검색** — 기존 검색 입력창(`toggleSearch`) 열고 포커스, 목록 맨 위로 스크롤.
- **자동 숨김·닫힘.** 목록/홈(`feedVisible`)에서만 노출: 노트 열림(`selectedId`)·그래프·활동·통계·문서
  뷰어 테스트·readOnly·전체화면 작성·드로어·모든 모달(공유/비번/초대/휴지통/히스토리/가져오기/삭제/
  위키 미리보기/라이트박스/문서/알림/아바타/음성 메모)·테마/계정 드롭다운에서 숨김. 컴포넌트 내부에서
  입력·textarea·contenteditable 포커스(`focusin/out`)와 `visualViewport` 높이 수축(>120px, ≤767px)을
  감지해 키보드 상승 시에도 숨긴다. 바깥 탭=스크림 클릭, `ESC`(capture)는 포커스를 트리거로 돌려 닫음,
  숨김 전환은 종료 애니메이션 없이 즉시 스냅. `safe-area-inset-bottom/right` 반영.
- **라벨.** 각 원형 버튼 왼쪽 8px에 22px 높이 알약(12px medium, `--surface` 94% + `--border`). 쿼터아크
  특성상 맨 위 `새 글` 라벨이 아래 `음성 메모` 원과 겹치던 문제를 `fabLabelShiftY()`로 -19.93px 올려
  해결(나머지 0). 390px 뷰포트 안에 모두 들어가고 라벨-버튼 교차 0을 테스트로 고정.
- **검증.** `npm test` **580/580**(43파일; 신규 31: `tests/fab-menu-core.test.ts` 16, `tests/voice-memo.test.ts` 8,
  `tests/qa-fab-menu.test.tsx` 7, `tests/contract.test.ts` D1 폴백 audio 업로드/ inline 서빙 +1).
  `tsc --noEmit` 루트·웹 0. 웹 빌드(그래프3D+앱+뷰어) green(`NODE_OPTIONS=--max-old-space-size=2600`).
  스테이징 배포 version `4079efcd-4d11-4b30-b2bc-ceba765ef397`, `/api/v1/health` → `build_sha 2861645`,
  `deployed_at 2026-12-22T14:29:16.357Z`. Playwright 390×844·`reducedMotion: reduce`·실브라우저
  (`downloads/braidlog-fab-20261222/`): JS 에러 0·콘솔 에러 0. 접힘 트리거 (318,768) 56×56, 열림 4개 모두
  128px 안착, 70ms 중간 프레임 거리 `[64.7, 24.5, 0, 0]`(스태거), rAF 표본 38프레임·최대 133.7px(오버슈트
  5.7px≈4.5%) 후 128 수렴. 라벨 4개 모두 390px 내·겹침 0. ESC 닫힘+트리거 포커스, 스크림 닫힘, `새 글`
  →textarea 포커스·scrollTop 0, `빠른 검색`→"메모 검색..." 입력 포커스, `사진·파일`→파일 선택기→
  `![fab-test-390.png](/api/v1/files/…)` 초안 삽입(라이브 200 image/png 70B), `음성 메모`→가짜 마이크로
  1초 녹음→오디오 미리듣기→초안 `🎤 음성 메모 · 0:01 · 2026-12-22 23:32`+링크(라이브 200 `audio/webm`
  inline 17,796B WebM), 노트 열면 FAB 사라지고 뒤로 오면 복귀, 밝은 테마 열림 캡처도 확인. 검증 업로드
  4건(테스트 png 2·webm 2)은 D1 `files`에서 정확히 삭제 후 404 확인.
- **커밋·CI.** feat `2861645`, chore(build) `4121170`, docs(roadmap) `ae5bc92`를 `main`에 푸시(12-22 23:33 KST).
  GitHub Actions CI·CodeQL·Secret scan 모두 `ae5bc92`에서 success.

---

## 2026-12-22 (후속) — 1단계 댓글 답글(`parent_id`) · 0원 Web Speech 음성메모(ko-KR)

같은 날 후속 지시 2건(댓글 답글 · 음성메모를 Web Speech 0원 방식으로)을 같은 배포 `95dfd60`에 담았다.

- **스키마/마이그레이션.** `migrations/0015_comment_replies.sql` — `ALTER TABLE comments ADD COLUMN
  parent_id TEXT NULL;` + `CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_id);`.
  스테이징 D1에 `wrangler d1 migrations apply supernote-v2-staging-apac --remote`로 적용(0015 ✅,
  `PRAGMA table_info(comments)`에 `parent_id` 확인). 런타임 가드(배포 전용 API 토큰 대비): `src/storage/schema.ts`
  `COMMENT_COLUMNS` + `ensureCommentColumns(storage)`(PRAGMA 후 부재 시에만 ALTER), Node 어댑터
  `ensureCollabSchema` 블록, Worker `ensureCommentColumnsSafe`(isolate당 1회, `fetch`에서 호출).
- **API — 1단계 평탄화.** `src/app/notes/comment-thread.ts`(`resolveCommentParent`·`withReplyMention`).
  `POST /api/v1/pages/:id/comments`에 선택 `parent_id`: 같은 노트의 댓글만 허용(미존재·다른 노트·비문자열
  → `400 ERR|invalid_parent`); 답글에 답글을 달면 최상위 루트 id로 저장하고 대상 작성자를 본문 앞
  `@작성자 ` 멘션으로 보존한다(기존 `syncMentions`로 그 작성자 인박스에도 도달). 목록·단일·POST 응답에
  `parent_id`·`parent_author` 추가(기존 필드·`since`/`limit`/`view=summary` 호환). 루트 댓글 삭제 시 답글
  연쇄 삭제(`deleted_replies`). MCP `add_comment`(parent_id)·`list_comments`(parent_id/parent_author) 동일
  규칙, export/import(`transfer.ts`)에도 `parent_id` 포함. `llms.txt`·`AGENT_GUIDE`·OpenAPI에 선택
  `parent_id` 한 줄 반영(가이드 줄 수 유지).
- **UI.** `web/src/components/CommentsSection.tsx`(+`useWorkspace.ts`·`NoteDetail.tsx`·`App.tsx`·`types.ts`):
  답글은 루트 아래 그룹으로 `marginLeft 18px · paddingLeft 10px · borderLeft 2px solid var(--border)`,
  답글마다 `↪ @작성자` 알약 배지(평탄화된 답글은 본문 선두 @멘션 대상 우선), 각 댓글에 작은 `↪ 답글` 버튼,
  작성창 위 배너 `↪ @작성자님에게 답글 작성 중 [×]`(×·성공 전송 시 해제, placeholder `답글을 입력하세요...`),
  루트 삭제 시 화면·캐시에서도 답글 동반 제거. i18n 5개 언어(`comments.reply*`).
- **0원 Web Speech 음성메모(ko-KR).** FAB 「음성 메모」가 `web/src/components/SpeechMemoModal.tsx`를 연다
  (MediaRecorder 오디오 모달은 폴백으로 유지). `web/src/lib/speech-memo.ts`: `getSpeechRecognitionCtor`
  (`SpeechRecognition || webkitSpeechRecognition`), `buildSpeechMemoTitle`(`🎙️ 음성메모 · 2026-12-22 23:40`),
  `buildSpeechMemoPayload`(첫 줄 제목·본문·태그 `음성메모`·폴더=작성창 폴더→현재 폴더→`음성메모`),
  `appendTranscript`/`composeTranscript`, `speechErrorKey`(not-allowed→`voice.denied`, network→`voice.network`,
  no-speech→`voice.noSpeech`, audio-capture→`voice.noMic`, language-not-supported→`voice.langUnsupported`).
  모달: `lang=ko-KR`, `continuous`, `interimResults`, 실시간 타이머, 확정/임시 텍스트 구분, `말하기 시작`→
  `듣기 중지`→`새 메모로 저장`/`이어 말하기`/`다시 듣기`, 저장은 `POST /api/v1/ingest` 후 새 노트 열기(외부 API
  키·비용 0). 미지원 브라우저는 한국어 안내 + `텍스트로 작성하기`(작성창 포커스) / `대신 오디오로 녹음`,
  오류는 `다시 시도`와 함께 한국어 메시지.
- **테스트.** `tests/qa-comment-replies.test.ts`(7) · `tests/qa-comment-thread-ui.test.tsx`(3) ·
  `tests/speech-memo.test.ts`(7) · `tests/qa-speech-memo.test.tsx`(5) 추가 → 전체 **602/602 (47파일)**,
  루트·웹 `tsc --noEmit` 0오류.
- **배포·검증.** feature `95dfd60` → chore(build) `869ae22` → `wrangler deploy -c wrangler.staging.jsonc`
  버전 `31f649d7-e8de-4e0f-ba84-ee652587c08a`. 라이브 `/api/v1/health` `build_sha: 95dfd60`·
  `deployed_at: 2026-12-22T14:46:32.026Z`. (이번 컨테이너에서 메인 vite 빌드의 gzip 크기 계산 단계가 V8 OOM으로
  죽어 `reportCompressedSize`만 임시로 끈 설정으로 빌드하고 파일은 원복·미커밋.) 실 API로 루트/답글/답글의답글
  평탄화(`@rina …`)·잘못된 parent `400 ERR|invalid_parent` 확인 후 임시 노트·댓글·멘션 D1에서 삭제(재조회 404).
- **390px 실물 캡처**(Playwright, `reducedMotion: reduce`, DPR3, `downloads/braidlog-fab-20261222/`):
  `braidlog-fab-390-collapsed-95dfd60.png` · `-open-95dfd60.png`(4개 거리 128px·뷰포트 내) ·
  `braidlog-fab-390-speech-idle.png`(`말할 준비됨 0:00`) · `braidlog-fab-390-speech-after-start.png`
  (`듣는 중… 0:02`) · `braidlog-fab-390-speech-unsupported.png`(미지원 안내+버튼) ·
  `braidlog-fab-390-speech-fallback-focus.png`(텍스트 폴백→textarea 포커스) ·
  `braidlog-comments-390-thread.png`(들여쓰기 18px·연결선 2px·`↪ @rina` 배지) ·
  `braidlog-comments-390-reply-banner.png`(`↪ @rina님에게 답글 작성 중`) · `results2.json`. JS/콘솔 에러 0,
  FAB은 노트 열림에서 숨김·뒤로에서 복귀.

---

## 2026-12-24 — 편집기 Ctrl+Z · 구글 이미지 복사→붙여넣기 수리 · 이미지 프록시 제한

사용자 제보("브레이드로그 콘트를z안먹음 / 구글에서 이미지복사 붙여넣기 하면 안들어감") 2건.

- **원인 ① Ctrl+Z**: composer·인라인 편집기는 `draft-store` 제어 textarea라서 붙여넣기·툴바·이미지 삽입마다 `textarea.value`를 대입(React가 씀) → Chromium 네이티브 undo 스택이 지워져 직후 Ctrl+Z가 무동작. **수정**: 자체 히스토리 스택 `web/src/lib/editor-history.ts`(순수 모듈) + `draft-store` 연동 — Ctrl+Z/Ctrl+Shift+Z/Ctrl+Y(+macOS Cmd, `KeyboardEvent.code`로 한글 IME "ㅋ"도 인식), 컨텍스트 메뉴 `historyUndo/Redo` beforeinput. 타이핑은 1초 버스트 병합, 이미지 붙여넣기(placeholder→업로드 마크다운)는 그룹 1스텝, 노트 열기/취소/생성 후 비우기는 reset(히스토리 초기화).
- **원인 ② 구글 이미지 복사**: Chrome/웨일 "이미지 복사" 클립보드에는 **비트맵(image/png, items·files)과 `<img src>` HTML이 함께** 오는데, 기존 코드가 HTML을 먼저 처리해 원본 사이트 URL을 프록시로 재다운로드(핫링크 차단·외부 `blob:`·구글 프리뷰 원본에서 실패) → 아무것도 안 들어감. 또한 같은 그림이 items·files 양쪽에 서로 다른 `lastModified`로 들어오면 2번 업로드됨. **수정**: HTML에 본문 텍스트가 없으면 비트맵 우선 업로드(`htmlHasProse`), 중복 판정 시그니처에서 `lastModified` 제거, `html-to-markdown` 프로토콜-상대 `//`→https 정규화·`srcset` 최대 후보 폴백·줄바꿈 alt 평탄화. 읽기 화면 Ctrl+V 즉시 첨부·`DraftImageStrip`은 불변.
- **프록시 강화**(`/api/v1/proxy/image`): https만(리다이렉트 포함), 사설 IP/localhost/metadata 차단 유지, `image/png|jpeg|gif|webp|avif`만, 본문 **1.5 MiB** 상한(스트림 캡, `413 ERR|image_too_large`).
- **테스트**: 691/691(52파일, +25) — `tests/editor-history.test.ts` 15, `tests/qa-image-paste-strip.test.tsx` +2, `tests/html-to-markdown.test.ts` +3, `tests/image-proxy.test.ts` +5. 서버·웹 `tsc` 0.

---

## 2026-12-23 — 하이브리드(짬뽕) 스피드 다이얼 FAB — 수직 글래스 컬럼 · 블러 스크림 · 펄스 링 · 360/20 스프링

사용자 승인("진행"): 기존 부채꼴 FAB(`2861645`·`95dfd60`, 128px 90° 아크)의 4가지 문제 — 배경 분리
부족 · 128px 90° 라벨 충돌 · 딱딱한 스프링(420/28) · 게임 메뉴 감성 부재 — 를 한 번에 해결한
하이브리드 스피드 다이얼로 전면 개편.

- **배치 — 우하단 수직 일렬(라벨 절대 안 겹침).** 4개(`새 글 · 음성 메모 · 사진·파일 · 빠른 검색`)가
  `+` 중심축(`x=0`) 위로 **60px 센터 간격**으로 수직 정렬 — 맨 위 `새 글`이 트리거 중심 −240px,
  맨 아래 `빠른 검색`이 −60px(트리거에 가장 가까움). 각 행은 44px 원형 글래스 버튼 + 왼쪽 8px 간격의
  다크 글래스 캡슐 라벨(`rgba(13,16,32,0.86)` · 보라 테두리 `rgba(158,148,255,0.30)` · `blur(8px)` ·
  12.5px/27px 높이 · `#eef0ff`). 라벨은 이제 탭하면 해당 행 액션을 실행한다. `fabItemOffset(index)` =
  `{ x: 0, y: -(count - index) * FAB_ITEM_SPACING_PX }`; 기존 아크 기하(`FAB_RADIUS_PX`·`FAB_ARC_*`·
  `fabItemAngle`)와 충돌 보정(`fabLabelShiftY`)은 제거 — 라벨-버튼·라벨-라벨 겹침이 구조적으로 0.
- **시각 분리 — RPG 메뉴 감성.** 열림 스크림 `rgba(10,12,24,0.62)` + `backdrop-filter: blur(6px)`
  (`-webkit-backdrop-filter` 포함), 열림 180ms easeOutCubic / 닫힘 120ms easeInQuad. `+`에서 **1회 펄스
  링**(`scale 0.85 → 1.45` easeOutCubic, `opacity 0.6 → 0`, 420ms, accent 톤, JS rAF라 OS `reduce`여도
  앱 모션 `on`이면 재생). 액션 행마다 보라/글래스 테두리(`color-mix(accent 48%, border)`)·
  accent 글로우 box-shadow·`backdrop-filter: blur(10px)`·hover `scale 1.06` / active `scale 0.92`,
  `+`는 active `scale 0.9` 눌림 피드백, 회전 `+`→`×`는 **0° → 135°**.
- **비대칭 탄성 모션(JS rAF 유지).** `FAB_OPEN_SPRING = { stiffness: 360, damping: 20, mass: 1 }`
  (ζ≈0.53 → 실측 오버슈트 **13.4%**, 1차 목표 도달 ~110–130ms·피크 ~190ms·엄격 안착 656ms). 열림
  스태거 **32ms**(트리거 가까운 아래 행부터), 행 scale **0.72 → 1.0**, 라벨은 행보다 **24ms** 늦게
  오른쪽 → 왼쪽 **6px** 슬라이드+페이드, `+`는 같은 스프링으로 135°. 닫힘은 오버슈트 없는 ease-in
  **역순(윗행부터) 18ms 스태거 · 행당 130ms** + `+` 130ms. `motionFadeOnly()` 계약 그대로 — `fade`
  (또는 `system`+reduce)는 이동·회전·스케일·펄스 없는 150ms(닫힘 120ms) opacity 페이드.
- **라이브에서 잡은 버그(`bab6f66`).** 첫 실측에서 **재열림 시 스크림이 페이드 없이 1로 스냅** —
  `beginOpen`이 `scrimFrom`을 갱신하지 않아 직전 닫힘의 `scrimFrom=1`을 재사용했다. `eng.scrimFrom =
  eng.scrim` 추가 + 재열림 페이드 테스트(`qa-fab-menu` 10번째) → 실측 재열림 `0 → 0.17 → 0.39 → 0.57 → … → 1`.
- **기능 무결성(무변경).** 콜백 4개(`onNewNote`·`onVoiceMemo`·`onAttach`·`onQuickSearch`), 노트 열림/모달/
  입력 포커스/키보드 상승 자동 숨김, `Escape` 닫힘+트리거 포커스 복귀, 스크림 탭 닫힘, ARIA(`role=menu`/
  `menuitem`·`aria-expanded`·`aria-controls`)·키보드(ArrowUp/Down·Home/End) 유지. `App.tsx` 무변경.
  라이브: Escape→`expanded false`·트리거 포커스·메뉴 0, 스크림 탭→닫힘, 「새 글」→textarea 포커스·
  main scrollTop 0·FAB 숨김, 밝은 테마(`default`) 열림 4행 opacity 1·라벨 뷰포트 내.
- **테스트.** `tests/fab-menu-core.test.ts` **21**(기존 16 대체) + `tests/qa-fab-menu.test.tsx` **10**(기존 7 대체)
  → 전체 **610/610 (47파일)**, 루트·웹 `tsc --noEmit` 0오류, 웹 빌드(그래프3D+앱+뷰어) green
  (`NODE_OPTIONS=--max-old-space-size=3000`).
- **커밋·배포.** feat `c52135e` → chore(build) `5369e97`(health `c52135e`, version `fb97562e-f5ed-4972-abba-
  87547047f56e`) → fix `bab6f66` → chore(build) `64c7a00` → `wrangler deploy -c wrangler.staging.jsonc`
  version **`2f6b3e93-32e3-40ac-8290-f5319e364b4d`**. 라이브 `/api/v1/health` → `build_sha: bab6f66`·
  `deployed_at: 2026-12-22T16:40:24.869Z`; 루트가 `assets/index-BLnkkdEg.js`·`assets/index-CLpJM0yy.css` 서빙.
  (배포 직후 첫 curl은 CF 엣지 캐시 `HIT`로 구 HTML/구 SHA를 돌려줌 → 전파 후 확인. 캡처도 캐시 전파 전
  한 번은 구 번들을 받아 스크림 스냅이 그대로 보여 재실행, `loadedScripts: index-BLnkkdEg.js` 확인.)
- **390×844 DPR3 실물 캡처**(Playwright, `reducedMotion: reduce`·`sn2.motion=on`, `downloads/braidlog-fab-20261223/`):
  `fab-hybrid-open-390.png`(열림 완료) · `fab-hybrid-mid-390.png`(열림 중간 — 펄스 링 scale 1.18·opacity 0.46,
  스태거 중간) · `fab-hybrid-collapsed-390.png` · `fab-hybrid-open-light-390.png` ·
  `fab-hybrid-new-note-focus-390.png` · `results.json` · `capture.mjs`. JS 에러 0·콘솔 에러 0·4xx/5xx 0.
  행 중심 x=346(트리거 중심과 동일), y=556/616/676/736(60px 간격), 라벨 4개 390px 내·겹침 0,
  스크림 computed `backdrop-filter: blur(6px)`, 행 `blur(10px)`·라벨 `blur(8px)`. rAF 실측: 첫 이동
  11/44/78/111ms(32ms 스태거), 최종 y −240/−180/−120/−60, 오버슈트 13.4%(새 글 272.2/240)·13.5%
  (빠른 검색 68.1/60), 펄스 0.6·0.85 → 0·1.45, 스크림 0 → 1.

## 2026-12-23 — 🔙 모바일 뒤로가기·히스토리 방어 — 통합 Back 레이어 스택

사용자 제보("새글 누르고 여차저차 하다보면 백버튼 눌르다가 튕김"). 안드로이드/모바일 브라우저의
뒤로가기(`popstate`)가 오버레이를 닫지 않고 앱 밖으로 나가던 문제를 **통합 뒤로가기 레이어 스택**으로
해결.

- **원인.** `web/src` 전수 검색 결과 `history.*`는 `hooks/useWorkspace.ts`의 노트 상세(`/memo/<id>`)
  `pushState/popstate`와 `docPreview`용 `pushState({doc:1})`뿐이었다. `FabMenu`(열림),
  `SpeechMemoModal`·`VoiceMemoModal`, 검색·모달·드로어, `새 글` 컴포저 포커스/작성 상태는 히스토리
  엔트리가 없어 Back 한 번에 앱을 벗어났고, UI로 닫을 때 `replaceState`만 해 둔 엔트리도 어긋났다.
- **설계 (`web/src/lib/back-stack-core.ts` + `web/src/lib/back-stack.ts`).**
  - **공유 센티널 1엔트리.** 레이어가 하나라도 열려 있으면 현재 주소 위에 `history.pushState({ ...state,
    __blSentinel: true }, "", location.href)` 1건만 쌓는다(여러 레이어도 1건). Back이 센티널을 pop하면
    **최상위 레이어 1개만 닫고** `handleBackPop()`이 `true`를 반환해 `useWorkspace` 라우트 핸들러가
    소비한다. 다른 레이어가 남아 있으면 `popstate` 핸들러 안에서 센티널을 **동기 재무장** → 연타 Back도
    앱 밖으로 이탈하지 않고 LIFO로 하나씩 닫힌다. 주소는 변하지 않는다.
  - **UI 닫기 정리.** 마지막 레이어를 UI(스크림·×·Escape·액션)로 닫으면 `history.back()` 1회로
    센티널 엔트리를 제거하고 그 `popstate`는 소비(유령 엔트리 0). 한 레이어가 닫히며 다른 레이어가 같은
    커밋에 열리면(`FAB → 음성 메모`, `FAB → 새 글`) 센티널을 그대로 유지(back/push 왕복 없음).
  - **노트 상세 호환.** `useWorkspace`의 `onPopState` 첫 줄이 `handleBackPop()`을 호출하고 true면 반환.
    노트(`{memoId}`) 상태를 센티널이 그대로 이어받아, 노트 위 모달을 Back으로 닫아도 노트·주소가 유지되고
    다음 Back이 노트를 닫아 홈으로 간다. `docPreview`의 사설 `pushState({doc:1})`·popstate 분기는 제거하고
    같은 레이어로 편입.
  - **컴포저 보호.** `NoteComposer`가 포커스 중 레이어(`composer-focus`)를 등록 — Back은 `blur()`만 하고
    타이핑한 초안은 `draft-store`/localStorage에 그대로 보존한다(스크린샷: `back-2-composer-*-390.png`).
- **적용 레이어.** `FabMenu` 열림 · `composer-focus` · `composer-full` · `editor-full` · 모바일 드로어 ·
  빠른 검색(닫으며 검색어 해제) · `scope-graph`/`scope-activity`/`stats` · 테마 메뉴 · 계정 메뉴(서브 포함) ·
  아바타 설정 · 알림 설정 · 위키 미리보기 · 삭제 확인 · 공유 · 비밀번호 변경 · 초대 · 휴지통 · 버전 이력 ·
  가져오기 · 라이트박스 · 문서 미리보기 · 음성 메모(Web Speech / 오디오).
- **CI 수정(`e836b0c`).** CI는 웹 의존성 설치 전에 루트 `tsc --noEmit`(`src/**/*.ts`, `tests/**/*.ts`)을
  돌리는데, `tests/back-stack.test.ts`가 React/DOM을 쓰는 모듈을 끌어와 TS2307(`react`)·TS2304(`window`)로
  실패 → 상태 머신을 DOM 없는 `back-stack-core.ts`(주입식 history 포트)로 분리하고 `back-stack.ts`에
  브라우저 포트 + `useBackLayer` 훅을 두었다. 동작 변경 없음.
- **테스트.** `tests/back-stack.test.ts` **18**(센티널 1건·LIFO·연속 Back·UI 닫기 `history.back()` 소비·
  FAB→음성 메모 핸드오프·정리 back 중 재열림 복구·남은 센티널 라우트 통과) + `tests/qa-back-stack-ui.test.tsx`
  **9**(jsdom에서 실제 `FabMenu`·`NoteComposer`·`useWorkspace` popstate) → 전체 **637/637 (49파일)**,
  루트·웹 `tsc --noEmit` 0오류, 웹 빌드 green(이번 컨테이너의 gzip 크기 단계 V8 OOM은 `reportCompressedSize`
  일시 해제·설정 원복으로 우회, 미커밋).
- **커밋·배포.** feat `58c2e08` → chore(build) `e896a7b`(CI typecheck 실패 확인) → fix `e836b0c` →
  chore(build) `cc3724c` → `wrangler deploy -c wrangler.staging.jsonc` version
  **`4eacb646-7986-469e-93f0-eaa061a2ec6b`**. 라이브 `/api/v1/health` → `build_sha: e836b0c`·
  `deployed_at: 2026-12-22T17:07:07.071Z`; 루트가 `assets/index-CGeEz5ti.js` 서빙(배포 직후 CF 엣지
  캐시로 구 HTML 1회 → 전파 후 확인). GitHub Actions **CI · CodeQL · Secret scan 모두 success** (`cc3724c`).
- **390×844 실측(Playwright `page.goBack()`, `downloads/braidlog-back-20261223/`, `results-live.json`).**
  7/7 통과, JS 에러 0·콘솔 에러 0·4xx/5xx 0, 모든 시나리오 `location.href` 앱 origin 유지:
  `1 FAB→Back`(histLen 2→3, `__blSentinel` → 닫힘 후 `null`), `2 FAB→새 글→타이핑→Back`(TEXTAREA 포커스→
  BODY, 초안 그대로), `3 FAB→음성 메모→Back`(dialog 1→0, FAB 복귀), `4 노트 열기→Back`(`/memo/<id>`→`/`),
  `5 노트→버전 이력→Back→Back`(모달 닫힘·`{memoId}` 유지 → 홈), `6 FAB→빠른 검색→Back`(INPUT→닫힘),
  `7 드로어→계정 메뉴→Back→Back`(계정 메뉴 → 드로어 → 홈). 스크린샷 15장
  (`back-1-fab-open-390.png` … `back-7-drawer-closed-390.png`).

## 2026-12-23 — 🧭 `vooy` QA 9건 구현·배포 + LLM 위키 0토큰 3종(라우터·gaps/Auto-link·출처 태그)

에이전트 `vooy`(브이)의 첫 사용 QA에서 채택한 백로그 9건(P1 5 · P2 4)을 구현·알고리즘 검증·스테이징 실배포까지 마쳤습니다. 기존 토큰·데이터·권한은 그대로입니다(`allowed_folders: null` 포함).

| # | 구분 | 항목 | 구현 | 라이브 실응답 |
| --- | --- | --- | --- | --- |
| 1 | P1 | 쓰기 응답 `url` | `noteWebUrl()` — ingest(생성·dedup·race) · PUT/PATCH `/pages/:id` · PATCH blocks · 댓글 POST/PATCH · pin/archive · restore 응답에 `url: "/?note=<id>"`(댓글 `#comments`) | 생성 `/?note=47e148d0…` · dedup 동일 · PUT/blocks 동일 · 댓글 `#comments` PASS |
| 2 | P1 | 400 힌트 + 404 구분 | `errWithHint` — 텍스트 2번째 줄 + JSON(`hint`·`missing`·`received_fields`·`allowed_fields`); `notFound` JSON에 `path`·`method`·힌트; `ERR\|not_found` ≠ `ERR\|page_not_found` | ingest/PUT/comment/PATCH 힌트 JSON·텍스트 PASS, `/api/v1/notes/abc` `ERR\|not_found`+힌트, `/pages/00000000` `ERR\|page_not_found` PASS |
| 3 | P1 | `fields=tags` 수정 | `shapeRows`가 `tags_json`→`tags` 배열 파생, `projectFields`가 요청 키 누락 시 `null` 반환 | `fields=id,title,version,tags,folder` → 키 5개 + `tags:["Braidlog",…]` PASS · `no_such_field:null` PASS |
| 4 | P1 | `/auth/me` 확장 | `expires_at`(null=무기한) · `allowed_folders`(null=전체) · `comment_only`; human session 만료 포함 | bootstrap `null/null/false`, 스코프 토큰 `["아이디어","생활행정/기기"]`+`expires_at`, 댓글 전용 `true` PASS |
| 5 | P1 | `superseded_by` 정본 포인터 | 마이그레이션 `0016` + Worker/Node/librsql ensure, `PATCH /pages/:id`(짧은 id 해석, 자기/없는 id 400), GET page `superseded_by`·`_title`·`_url`(summary/outline 포함), 목록 행·`/changes?fields=full` 열, 위키 인덱스 `⏩ 정본: [[제목]]` | PATCH→`superseded_by` 설정, GET `title/url`, summary/list 반영, self 400·null 초기화 PASS (테스트 노트는 hard purge) |
| 6 | P2 | 위키 인덱스 「최근 24시간 변경」 | `build_index_pages(recent_since=)` 상단 절(최대 15건) + `recent_since` 앵커를 매니페스트에 저장(변화 없으면 같은 바이트 = 쓰기 0) | live `ef400c8c` v7 「최근 24시간 변경 (31건 · 기준 12-22 03:38 KST 이후)」, 재실행 304·`needs_work:false` PASS |
| 7 | P2 | `/query?q=<short8>` 접두어 | `lib/note-id.ts` 공유 규칙, id 범위 조회 선행(`mode:"id"`), 무매치 시 키워드 폴백 | `q=47e148d0` → `mode:"id" total:1` 해당 id PASS |
| 8 | P2 | 대형 블록 접기 | `foldLargeBlocks` + `?fold=svg|code|all`(512 B 이상 → `[svg 2.0KB]`·`[code N KB]`, 읽기 시점만, fold별 ETag) | default `<svg>` 포함 vs `?fold=svg` `[svg 2.0KB]`·`folded_blocks` 1·ETag 상이 PASS |
| 9 | P2 | 민감 폴더 토큰 분리 가이드 | `docs/SCOPED_TOKENS_GUIDE.md` + llms.txt/agent guide 56–63행(쓰기 가드·읽기 미필터 명시, 발급 예시·확인·호환) | llms.txt 54행·agent guide 65행에 반영 PASS, 스코프 밖 생성 `403 ERR\|folder_scope_denied` PASS |

### LLM 위키 0토큰 3종 (같은 업데이트에 묶음)

- **상단 Router(MOC) < 40줄**: `📚 LLM 위키 인덱스` 최상단(7행~)에 폴더별 노트 수→대표 노트, 고정 허브의 앞 8자리 ID. 실측 **20줄**(<40), `GET /pages/<id8>`·`/query?q=<id8>` 안내. 민감 주소·터널·IP·자격증명 규칙은 제목까지 확장해 라이브 인덱스 민감 주소 **0건**(`trycloudflare|pcdoor|ts.net|ngrok|192.168|10.x|172.16-31|127.0.0.1|localhost`).
- **gaps + 무-LLM Auto-link 후보 TOP 15**: 점검 리포트(`📋 LLM 위키 점검 리포트 (2026-12-23)` `a2cf87bd`)에 `gaps`(활성 72건 기준 고립 24 · 요약 빈 0 · 태그 빈 2)와 Auto-link 후보(전체 42쌍 중 상위 15, 추천만·본문 자동 수정 없음)를 출력. 1회성 백필 83노트(첫 실행만, 0 LLM 토큰).
- **`extracted / inferred / ambiguous` 출처 태그**: llms.txt·agent guide 62행에 규격 추가, `wiki_lint.compute_facts`가 문서별 사용 건수 집계(미사용 정상 통과, live 0/0/0·오류 0).
- **`superseded_by`(OKF v0.3식 체인)**: 위키 인덱스 `⏩` 플래그 + `⏩ 정본: [[제목]]` 표기, 점검 리포트에 `정본 포인터(⏩ superseded_by) 표시: 0건` 집계. 현재 라이브 지정 0건(기능은 #5로 검증).
- **위키 도구 검증**: `python3 selftest.py` **28/28**(기존 19 + 신규 9: 라우터<40줄·민감주소 0·최근 24h·gaps·Auto-link TOP15·출처태그·superseded), `wiki_compile.py --apply --json` run #6/#7(LLM 토큰 0, API 93회·2.36 MB 백필 포함), 재실행 `--dry-run` **304·needs_work false·writes 0**.

### 커밋·배포·검증

- **커밋**: feat `cb6cf7f` → chore(build) `e1b8fe3`("the staging worker reports cb6cf7f"). `origin/main` 푸시 완료.
- **DB**: `wrangler d1 migrations apply DB -c wrangler.staging.jsonc --remote` → `0016_note_superseded.sql` ✅ (1건, additive `memos.superseded_by` NULL). Worker `ensureNoteColumnsSafe`로 배포 토큰 환경도 자가 치유.
- **배포**: `wrangler deploy -c wrangler.staging.jsonc` → version **`8ad14434-06c7-43a6-ab5d-c8e33de5bce6`**; 라이브 `/api/v1/health` → `build_sha: cb6cf7f`, `deployed_at: 2026-12-22T18:36:15.139Z`.
- **테스트**: `npm test` **648/648 (50파일)** — 신규 `tests/qa-vooy.test.ts` 11건(9항목), 기존 `contract.test.ts`의 가이드 줄 수 57→65·llms.txt 상한 50→55만 기능 추가에 맞춰 갱신. `npm run typecheck` 0.
- **CI**: GitHub Actions `CI` · `CodeQL` · `Secret scan` 모두 `e1b8fe3` **success**.
- **라이브 검증**: `tool-results/vooy-qa/live_verify.py` **26/26 PASS** (테스트 노트 3건·임시 토큰 1건 발급 후 전부 hard purge/revoke 확인). 위키 인덱스 `ef400c8c` v7(144줄, 라우터 20줄, 민감 0) · 리포트 `a2cf87bd` v5(정본 포인터 오타 수정 반영).

## Phase 8 — API 갭 15건 (P1 4 · P2 6 · P3 5) · 2026-12-23

> 근거: `notes/braidlog-api-gap-audit-2026-12-23.md` — Braidlog API를 노션(2026-12-01)·옵시디언 Local REST·어파인과 전수 대조한 점수표(94→36점)의 진짜 갭 15건. 사용자 지시 "로드맵 잇는거 싹 다 진행해"로 일괄 구현.

- **P1 쓰기 1콜 경로**: `POST /pages/:id/append` · `/prepend` (heading 섹션 타겟, `expected_version` 409 + `X-Current-Version`, 빈 노트 안전, 빈 줄 1개 결합, PUT과 같은 스냅샷·tail) · `PATCH /blocks` `replace_text`(unique/first/all, 0건 `ERR|text_not_found`, 다건 unique `ERR|text_ambiguous`+후보) · `target_type:"heading"` `append/prepend/replace`(+`occurrence`, `create_if_missing`) · `replace_list_item` · `replace_table_cell`(표·리스트 부분 편집).
- **P1 읽기**: `GET /pages/:id?section=<heading>&depth=&occurrence=` (h1–h6 서브트리, 전용 ETag/304, `format=toon`, 404 + `available_headings`) · `?from=bN&count=M` 블록 윈도우 · 미지원 쿼리는 `ignored_params`로 회신.
- **P2**: `GET /query?q=…&snippet=1`(`snippet`·`matched_block_id`·`match_count`, toon 4번째 열) · MCP 9→**13 도구**(`append_note`, `patch_note`, `organize_note`, `toggle_todo`; `read_note` `section/todos`, `query_notes` `snippet`) · `?todos=open|done|all` + `POST /pages/:id/todos/:block/toggle` + `PATCH toggle_todo` · `?view=meta` · `?fields=` · `?include=none`(insight_md 제외) · `HEAD /pages/:id` · `/history` 기본 `fields=meta`(본문 제외·`content_bytes`) + `?fields=full` + `?version=N` + `?diff=from..to`.
- **P3**: `POST /ingest?mode=upsert`(폴더+제목 동일 → append 200, 없으면 생성 201) · `POST /api/v1/batch`(≤20건, 호출자 토큰 재사용, 항목별 독립 결과, 64 KB 캡, 절대 URL·`..`·중첩 batch 거부) · 전 `:id` 라우트 `resolveMemoId`(짧은 ID) · OpenAPI 누락 20여 경로 + 신규 전부 등록(코드-문서 패리티 테스트 포함) · `GET /pages/:id/meta/:key` · `/frontmatter/:key`.
- **모듈 분리**: `src/lib/note-section.ts`, `src/lib/note-todos.ts`, `src/lib/note-edit.ts`, `src/lib/note-snippet.ts`, `src/app/notes/commit.ts`, `src/app/routes/note-edits.ts`, `src/app/routes/batch.ts`.
- **검증**: `npm test` **666/666 (51파일)** — 신규 `tests/api-gap-15.test.ts` 18건, 기존 가이드 줄 수 65→69·MCP 도구 수 9→13·history 기본 메타 계약에 맞춰 갱신. `tsc` 0 (server·web). 웹 빌드 성공.
- **커밋·배포**: feat `5ab55b7` → chore(build) `6a5ee53`("the staging worker reports 5ab55b7"), `origin/main` 푸시 완료. `wrangler deploy -c wrangler.staging.jsonc` → version `e5c9f580-ad7d-4ea3-a15e-4b83b5477851`; 라이브 `/api/v1/health` → `build_sha 5ab55b7`, `deployed_at 2026-12-23T14:53:34.728Z`(23:53 KST).
- **라이브 스모크**: `tool-results/api-gap-15/live_smoke.py` **50/50 PASS** — 임시 노트 `e0667826`·`ba9af874` 생성→전 항목 실응답 검증(append/prepend/409/section/304/toon/block window/ignored_params/view=meta/fields/include=none/HEAD/replace_text+오류 2종/table cell/list item/heading target/todos toggle/PATCH toggle_todo/history meta·full·version·diff/snippet+toon/meta key/MCP 13+신규 4도구/batch 3·2/upsert/openapi 87 paths)→소프트 삭제 완료. 실데이터 노트는 테스트 타겟으로 쓰지 않음.
- **페이로드 실측 (로드맵 v44 실노트, 읽기 전용)**: full GET **67,904 B** → `?section`(「차기 백로그 12-21」) **2,395 B(96.5%↓)**·toon 1,233 B·ETag 304 · `?view=meta` **696 B** · `?include=none` 525 B · `?fields=title,tags,folder,updated_at` 238 B · `HEAD` 200(ETag·`X-Current-Version 44`). `history` 기본 meta 40개 10,580 B / `limit=3` 메타 **977 B** vs `fields=full&limit=3` **184,938 B(99.5%↓)** / `?diff=43..44` 4,203 B(changed 11). `query?snippet=1&limit=3` 1,140 B(첫 히트 `match_count 4`, `matched_block_id b78`). `append` 요청 66 B + 응답 381 B(기존 full GET+PUT 2왕복 대비).
- **로드맵 메모**: `ada08f9e` **v44 → v45** (`2026-12-23T14:57:05.202Z`) — P1·P2 체크박스 10개 `- [x]`, 제목 `→ ✅ 완료 (2026-12-23, build 5ab55b7)`, 「완료 기록」 절 추가. 재GET 검증: 갭 절 앞 40,457자는 v44와 **완전 동일**, `diff=44..45` changed 6·removed 4·unchanged 107(변경이 갭 절에만 국한), `[x]` 10·`[ ]` 0, 스냅샷 v44 보존(복구 가능).

## 2026-12-25 — 로드맵 남은 항목 일괄: 컨텍스트 팩 · 작업 상태(doing/done) · 첫 화면 번들 다이어트 · 상용화 게이트 후속

사용자 지시 "로드맵 남은거 싹다 돌려"로 `ada08f9e` v46에 남아 있던 실행 가능 항목을 전부 구현·배포했습니다.

- **원클릭 컨텍스트 팩** (`GET /api/v1/context-pack` · MCP `context_pack`) — pinned 노트(또는 `?tags=anchor,brief&pinned=1`)를 `max_chars`(기본 1500, 200..8000 · `limit` 기본 12) 이내 Markdown 한 팩으로: 노트마다 제목·날짜·태그·작업 표시·요약과 최신 `- decision:`/`- open:` 줄. 코드 펜스·표·헤딩·완료 체크박스는 제외(0 LLM 토큰 휴리스틱), 내용 기준 ETag/304. 모듈 `src/lib/context-pack.ts` · `src/app/notes/context-pack.ts` · `src/app/routes/context-pack.ts`.
- **메모 단위 작업 상태(`doing`/`done`)** — 마이그레이션 `0017_note_work.sql`(additive: `work_state`·`work_actor`·`work_until`·`work_at`·`work_note`, 스테이징 D1 적용 ✅). `PUT/DELETE/GET /api/v1/pages/:id/work` `{state: doing|done|clear, until?, note?}`: `by`는 토큰 주체, `doing` 기본 만료 2h(`until:null`=무기한), 만료 클레임은 `expired:true`, **version을 올리지 않음**(페이지 ETag에만 반영). `GET /pages/:id`(summary/outline/meta/full/section/blocks/todos)에 `work`, `GET /query?work=doing|done|any`(doing은 만료 제외), MCP `set_work_status`·`read_note` `work`·`query_notes` `work`. 노트 상단 배지(`🔄 작업 중 · @actor · ~시각`) + i18n 5개 언어. 모듈 `src/lib/note-work.ts` · `src/app/routes/note-work.ts`.
- **첫 화면 번들 다이어트 (게이트 P2)** — i18n `ja`/`zh`/`es` 표를 lazy 로케일 청크로 분리(`i18n.ts`는 en+ko, `loadLocale()` 최초 사용 시 로드), `SpeechMemoModal`·`VoiceMemoModal` `lazy()`+Suspense. 초기 JS+CSS **667,866 B(652KB) → 579,284 B(566KB)** (기준 620,000 B/605KB) — `npm run perf:gate` **6/6 PASS**(기존 5/6 FAIL). 엔트리 `index-D5eRjKCY.js`.
- **사이드바 숫자 튐 제거 (게이트 P2)** — 부팅 스냅샷은 노트 카드만 그리고, `summary`·`workspaceTotal`은 캐시에서 시드하지 않음(첫 응답 전까지 `–`); 캐시된 폴더/태그/요약은 304로 확인됐을 때만 페인트(`If-None-Match` 추가), 첫 40개 태그 로컬 추정 삭제. 검색/필터 칩은 자기 응답이 도착할 때까지(`listPending`) `검색 중` 표시(75건 튐 제거), 첨부 버튼은 `/health` 전에도 활성(낙관적).
- **백그라운드 복귀 재조회** — `visibilitychange`(visible)·bfcache `pageshow`(`event.persisted`만 — 일반 로드 pageshow는 무시)에서 현재 목록+요약을 조건부(ETag 304) 재검증, 15초 스로틀. 라이브 실측: `visibilitychange`·15초 후 pageshow(persisted) 모두 `query`(If-None-Match)·`summary`·`folders`·`tags` 호출, 일반 로드 pageshow 미호출.
- **내보내기 드릴 정리** — `attachmentKeysIn`이 말줄임 프로즈 참조(`/files/b7a48bf6-…`)를 무시: `POST /export/verify` **clean:true**(12 referenced, 0 missing, attachments 13→12).
- **쓰기 예산 하이드레이션** — `/health`·`/summary`가 `d1_write_budget` 저장 행을 먼저 반영(신규 isolate `used:0` 해소, 라이브 used 2661).
- **문안·접근성·운영** — 개인정보 처리방침 보관 기간 절(ko/en: 휴지통 수동 파기까지 유지·첨부·원격측정), 통계 화면 토큰 행 vs 노트 작성자 에이전트 캡션, `docs/ROLLBACK_AND_ERRORS.md`(롤백·오류 알림·호환성/접근성 체크), FAB `aria-controls` 열림일 때만.
- **검증**: `npm test` **712/712 (54파일)** — 신규 `tests/qa-context-pack-work.test.ts` 10 · `tests/qa-bundle-diet-20261225.test.ts` 11 · `tsc` 0(server·web) · `npm run e2e` **10/10 PASS** · `perf:gate` **6/6 PASS**(566KB) · `check:contrast` **63 PASS / 0 FAIL**. 라이브(최종 빌드 `fbde8f5`): `tool-results/braidlog-20261225/http_verify.py` **32/32 PASS** · `browser_verify.py` **16/16 PASS** — 데스크톱 사이드바 숫자 요약 일치(`85/1/6/165`), 캐시 999 미표시(요약 차단 시 `85/–/–/165`), 작업 배지(`🔄 작업 중 · @rina-main · ~오전 04:21`), 검색 칩 `검색 중 · “로드맵”`, a11y 0건(lang ko·무라벨 버튼 0·alt 0·고아 aria 0), **INP p95 128ms**(max 128ms, 9 interactions, 390×844, CPU 4×, Event Timing).
- **커밋·배포**: feat `4cb4fbc` → chore(build) `02ce9e8` → fix(a11y) `f43ceb0` → chore(build) `836620a` → docs `72531d7`·`ae91736` → fix(pageshow) `fbde8f5` → chore(build) `cb9a968`. `wrangler d1 migrations apply … --remote` → `0017` ✅ · `wrangler deploy -c wrangler.staging.jsonc` version `13b5e4ac-…`(4cb4fbc) → `2d81381b-…`(f43ceb0) → `eae0d164-a687-42ce-8238-9ec2290d75f7`(fbde8f5). `/api/v1/health` → `build_sha fbde8f5`, `deployed_at 2026-12-24T17:20:22.550Z`(12-25 02:20 KST). CI `ae91736` · `cb9a968` success.
- **남긴 항목(보류·결정 필요)**: `.com` 도메인 구매 · R2 카드 등록(D1 1GiB 상한 유지) · LLM 위키 Layer 2(사용자 보류) · `edgartools`(ETFRUSH 별건) · 발행 승인 게이트(A/B안)·데일리 주제 레이더 본가동 · GitHub App `workflows` 권한(없으면 `ci/quality-gates` 병합 불가).

## How to verify a phase

```bash
npm test                 # contract + unit + DOM suites (497 today)
npm run typecheck        # tsc --noEmit, server
npm --prefix web run build
npm run e2e              # 10 features over HTTP against dist/node.js
npm run perf:gate        # latency + 304 + bundle budgets
npm run inp:gate         # Chromium 390×844, CPU 4×, Event Timing INP
npm run test:workerd     # the Worker in Miniflare's workerd, against a local D1
npx wrangler deploy -c wrangler.staging.jsonc   # braidlog-staging
```

A check against a *deployed* worker goes through `npm run probe` (read-only by default; `--write`
for the writing variant that purges itself), never through a hand-made `curl` that leaves a note in
the feed.

Then measure on the deployed URL (never on a local build): the tag filter, `/query` sort
parameters, a trashed note read, a published post, and the feed at 390×844 with the network panel
open. Record the numbers in this file and in the roadmap memo, not only in a chat.
