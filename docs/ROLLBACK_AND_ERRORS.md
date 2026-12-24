# Rollback plan, error alerts and the compatibility/accessibility check

The 2026-12-23 launch gate listed "rollback plan / error alerts" and "compatibility &
accessibility" as unmeasured (P2). This file is the record: what a rollback would do, how an
error reaches a person, and the checks that were run and how to re-run them.

## 1. Rollback plan

Braidlog has three moving parts; each one has its own undo.

| Layer | What could go wrong | Undo | Notes |
|---|---|---|---|
| Worker code + web assets | a bad deploy (500s, broken UI) | `wrangler deployments list` → `wrangler rollback <deployment-id> -c wrangler.staging.jsonc` (or the dashboard's Deployments → Rollback) | Deployments are immutable; rolling back restores the worker script and the asset manifest together. `GET /api/v1/health` `build_sha` + `deployed_at` tells you which build is live. |
| D1 schema | a migration defect | migrations are **additive only** (`ALTER TABLE … ADD COLUMN`, `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`). A bad column stays NULL and is ignored by older code; no down-migration is needed. | Before a schema change: `wrangler d1 export DB -c wrangler.staging.jsonc --remote --output backup-<date>.sql` (FTS5 tables block `d1 export`; export per table instead, see the daily backup job: 21 tables → ZIP → age). |
| Data | an accidental note edit / delete | `GET /api/v1/pages/<id>/history` → restore any snapshot with `PUT /api/v1/pages/<id>` + `expected_version`; a trashed note: `POST /api/v1/pages/<id>/restore`; a purged note: only from the daily backup. | Every edit keeps a `memo_snapshots` row; the trash is never auto-purged. |

**Rollback drill (when needed, ~1 min):**

1. `curl -s https://<host>/api/v1/health | jq .build_sha` — note the bad build's sha.
2. `npx wrangler deployments list -c wrangler.staging.jsonc` — pick the previous deployment id.
3. `npx wrangler rollback <id> -c wrangler.staging.jsonc` — restores script + assets.
4. Re-check `/api/v1/health` (old sha) and `GET /` (200), then re-run the read-only probe:
   `npm run probe -- https://<host>` (no writes by default).
5. Nothing in the database was changed by the rollback; a schema column added by the bad build
   stays NULL for the older code.

## 2. Error alerts — how an error reaches a person

- **In the app**: every failed write answers `ERR|<code>` (add `Accept: application/json` for
  `{ ok: false, error }`); the UI surfaces a toast (`error.loadFailed` etc.) and leaves the
  text already on screen in place (a failed background revalidation never blanks the list).
  A failed push permission, upload or comment photo shows its own Korean message.
- **Read-only health surface**: `GET /api/v1/health` is public and reports `ok`, `build_sha`,
  `deployed_at`, `blob_enabled`, `push_enabled` and the day's `write_budget`
  (`state: ok|warn|blocked`). Any uptime check can poll it without a credential;
  a non-200 or `ok: false` is the alert condition.
- **Write budget breaker**: at 70 % the sidebar shows a warning badge; at 85 % `state` becomes
  `blocked` and bookkeeping writes (telemetry rollup, push last-status, view counter) stop —
  note, comment and comment-photo writes never stop. `used` is adopted from the stored
  `d1_write_budget` row on the first request of an isolate (`ensureBudgetHydrated`), so the
  number is the day's, not this isolate's.
- **Server logs**: Cloudflare Workers logs (`wrangler tail`) carry `braidlog internal error`
  for 500s, `comment_columns_failed` / `note_columns_failed` / `blog_columns_failed` for a
  runtime ensure failure, and `changes_read_failed` for a transient D1 refusal (answered `503`
  `ERR|storage_unavailable` + `Retry-After`, retried by the client).
- **Not an alert**: a 404 on a dead note address (`ERR|page_not_found` / `ERR|page_trashed`) or
  a 409 version conflict — both are normal traffic the UI handles in place.
- **Out of scope**: an external paging service (email/SMS) is not configured; the deployment
  itself has the read-only `/api/v1/health` and the daily backup as the two operational alarms.

## 3. Compatibility & accessibility check (measured 2026-12-25)

Run by hand; results recorded here and in ROADMAP.md.

| Check | Command / tool | Result |
|---|---|---|
| Colour contrast on all themes | `npm run check:contrast` (`scripts/check-contrast.mjs` over `web/src/themes.css`) | **63 PASS / 0 FAIL** (all themes, text/muted/accent/error/success pairs) |
| Semantic landmarks / accessible names / language | live Playwright (Chromium 390×844, visible controls only): `html[lang]`, icon-only button has `aria-label` or `title`, every `<img>` has `alt`, inputs have a name/placeholder/label, no visible `aria-*` reference to a missing id | **0 issues**: `lang=ko`, unlabeled buttons 0, imgs without alt 0, unnamed visible inputs 0, dangling aria refs 0 (the one found — the closed FAB's `aria-controls` — was fixed in `f43ceb0`) |
| Compat targets | Chromium (desktop + Android WebView, the primary reader); SVG/D2/mermaid diagrams lazy; `backdrop-filter` used only with `-webkit-` prefix; ES2022 target; `toLocaleTimeString` behind a valid-date guard | Chromium 1248 (Playwright) exercised; other engines rely on the DOM test suite (jsdom) + the CSS fallbacks noted — other engines not exercised live |
| Motion & keyboard | OS `prefers-reduced-motion` respected through the app motion setting (`on`/`fade`/`system`); FAB has keyboard Arrow/Escape, dialogs close on Escape, note pane has visible focus rings | verified in live Playwright pass (INP interactions: open note · back · search keystroke) |
| Responsiveness / INP | 390×844, CPU 4× throttle, Event Timing, 3 interactions × 3 rounds (`browser_verify.py`) | **INP p95 128ms** (max 128ms, 9 interactions) — budget 200ms |

How to re-run the live checks: the 2026-12-25 probes were `http_verify.py` (32 HTTP checks —
health, export verify, context pack, work marker, privacy, bundle) and `browser_verify.py`
(Playwright Chromium 16 checks + the INP pass), kept in the task's `tool-results/braidlog-20261225/`
folder. Both create one temporary note and hard-purge it at the end; nothing else is written.
