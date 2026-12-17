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
| 2 | P0 | Perceived speed & gate fixes (batch 8) | **8-A Delivered 2026-12-16** | CPU 4x INP < 200 ms, write API < 800 ms, first list < 400 ms |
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

### Batch 8-B (remaining)
Target: the profiling run's worst flow (scroll → ten note switches, 750 notes) at CPU 4x.

- `formatStamp` — one cached `Intl.RelativeTimeFormat`/`DateTimeFormat` per locale instead of a
  fresh formatter per card (self time 427.9 ms of the worst flow).
- `NoteFeed` — `React.memo` on the card, virtualisation (`@tanstack/react-virtual`) or
  `content-visibility: auto` past ~80 cards, and keep the card DOM when returning from a detail.
- Initial bundle — `vendor-markdown` (294 KB) and the modals leave `modulepreload` and load on
  first detail/preview; the login-time fan-out (folders, tags, activity, avatars, auth, prefetch)
  is split to idle or folded into one bootstrap answer.
- Search — `startTransition` for the result swap, thinner card fields from the server, unify typing-time 40-item local filter vs confirmed server search count (fix 4 vs 19 mismatch), and stop keyword chip removal from clearing the active tag filter.
- Sidebar & detail UI — stop showing the first-40-note provisional sidebar count as real counts before server aggregation completes, clear stale breadcrumb title after memo edit, and preserve line breaks in editor input.
- Trash & error UX — distinguish network/API errors cleanly in inline permanent-delete confirmation.
- Editing — `NoteDetail` subscribes to the draft only in the textarea/counter/save button, so a
  keystroke no longer re-renders the toolbar, icons and comments.
- Writes — one `env.DB.batch()` round trip per save, move vector/graph/mention sync behind `ctx.waitUntil` with per-step timing logs instead of blocking the response, and a
  first-list `excerpt` column served by an index (`idx_notes_feed`).
- Reads — FTS5 for search ranking, an incremental `note_links` table for the graph, streamed ZIP
  export.

**Exit gate:** CPU 4x INP < 200 ms (592 ms today), write API < 800 ms (1–4.2 s today), first list
< 400 ms, with the E2E set still 10/10.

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
npm test                 # contract + unit + DOM suites (282 today)
npm run typecheck        # tsc --noEmit, server
npm --prefix web run build
npx wrangler deploy -c wrangler.staging.jsonc   # braidlog-staging
```

Then measure on the deployed URL (never on a local build): the tag filter, `/query` sort
parameters, a trashed note read, a published post, and the feed at 390×844 with the network panel
open. Record the numbers in this file and in the roadmap memo, not only in a chat.
