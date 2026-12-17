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
   `supernote`, `pcdoor` live only in this roadmap and in the compatibility notes a reader needs
   (`SUPERNOTE_*` fallbacks), and the GitHub org name `aipodobong` is the repository's own address.
   Internal infrastructure (D1 names, local folders, CLI headers) migrates on its own schedule in
   Phase 5.

## The pipeline

| Phase | Priority | Theme | Status | Exit gate |
|---|---|---|---|---|
| 1 | P0 | Reliability recovery (batch 7) | **Delivered 2026-12-15** | E2E 10/10 PASS, console 4xx/5xx 0 |
| 2 | P0 | Perceived speed & gate fixes (batch 8) | **8-A 2026-12-16 · 8-B 2026-12-17 · 8-C 2026-12-18** | CPU 4x INP < 200 ms, write API < 800 ms, first list < 400 ms |
| 3 | P1 | D1 operating safety (batch 9-A) | Planned | D1 writes < 10,000 rows/day, 304 hit rate > 95% |
| 4 | P1 | Direct blog publishing & `Z:` backup (batch 9-B) | Planned | Scheduled publish E2E PASS, zero-token backup + restore drill PASS |
| 5 | P2 | Legacy cleanup & CI quality gates (batch 9-C) | Planned | Legacy identifiers 0 in code/config, CI gates on E2E + INP regression |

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


## Phase 3 — D1 operating safety (P1) · batch 9-A

- `agent_api_stats`: no D1 `INSERT` per request — Analytics Engine or a 10-minute rollup `UPSERT`.
- A daily write circuit breaker at 70% / 85% of the daily budget, surfaced in the UI.
- `GET /api/sync?cursor=…` — one-second cursor polling with `ETag`/`If-None-Match` → `304`.

**Exit gate:** D1 writes < 10,000 rows/day in normal use, `304` hit rate > 95% over a week of the
change feed. (Baseline to confirm first: the D1 daily rows-read/written ceiling of the current
plan — the staging worker's own usage decides whether 10,000 is generous or tight.)

## Phase 4 — Direct blog publishing & `Z:` backup (P1) · batch 9-B

- Editable publish prompt (with `{{title}}`/`{{body}}` variables and a restore-default), a
  prefilled HTML draft cached per post, and cron-driven scheduled publishing (Neon/FreeRun bakes
  the HTML ahead of time; the server flips `draft_html` → `published_html` at the minute).
- Preview/regenerate, a sanitiser for author HTML, and a GFM fallback if the baked draft is
  missing at publish time.
- Zero-token backup of the note database to the home NAS (`Z:\Backups\Braidlog\`): schedule and
  retention (7 daily / 4 weekly / 12 monthly) controlled from settings, `age` encryption, an
  offsite second copy, and a monthly restore drill (`PRAGMA integrity_check` + FTS5 rebuild) whose
  result shows as a badge. `wrangler d1 export` cannot handle the `memos_fts` virtual table, so the
  agent exports the 20 domain tables individually.
- Export / import parity — lift the import 200-file / 6 MiB limit so a 48 MiB / 201+ memo export restores round-trip, include attachment blobs, and add an automated restore verification drill (from `ae71810d` / `dee618e4`).
- Real-time PWA smartphone push notifications (Web Push + VAPID): `push_subscriptions` D1 table, `sw.js` `push` / `notificationclick` handlers, settings toggle + filter (all vs. agent-authored posts/comments only, excluding self-writes), immediate `ctx.waitUntil` dispatch on note/comment creation with automatic `404`/`410` subscription cleanup.
- MCP collaboration expansion on `POST /api/v1/mcp`: add `get_summary`, `update_note`, and `add_comment` tools alongside the existing `query_notes` / `read_note` / `ingest_note`, plus an optional agent event stream (SSE / webhook) aligned with `MCP + Events`, so external agents can collaborate without polling.

**Exit gate:** scheduled publish E2E PASS (bake → flip → live URL → unpublish), one backup + one
restore drill PASS, and a failed backup that is never silent (26-hour no-report alert).

## Phase 5 — Legacy cleanup & CI quality gates (P2) · batch 9-C

- Rename the D1 databases (`supernote-v2-staging-apac`, `-staging`, `-demo`) without downtime.
- Retire `projects/supernote-v2` → `projects/braidlog`, the `pcdoor` client header, the `flaremo`
  CLI and its tokens once the v1 data move is finished.
- Billing, pricing & refund (`/pricing`, `/billing`, `/refund`) remain deferred until public launch (free-tier exemption noted while private/staging).
- CI: run the E2E set (10 features) and a 750-note INP regression check on every push; a PR that
  moves INP past the Phase 2 gate fails.

**Exit gate:** no legacy identifier in `src/`, `web/src/`, `migrations/` or the wrangler configs
(`flaremo`, `supernote`, `pcdoor`), CI green on the gates. Today's count is not zero and this phase
is where it becomes zero: `createSupernoteApp` is the exported app factory, `SUPERNOTE_URL`/
`SUPERNOTE_TOKEN` are read as fallbacks for pre-rename installs, and the wrangler staging config
still names the `supernote-v2-*` databases.

---

## How to verify a phase

```bash
npm test                 # contract + unit + DOM suites (301 today)
npm run typecheck        # tsc --noEmit, server
npm --prefix web run build
npx wrangler deploy -c wrangler.staging.jsonc   # braidlog-staging
```

Then measure on the deployed URL (never on a local build): the tag filter, `/query` sort
parameters, a trashed note read, a published post, and the feed at 390×844 with the network panel
open. Record the numbers in this file and in the roadmap memo, not only in a chat.
