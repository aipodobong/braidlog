# AGENTS.md — Braidlog (slim agent guide)

Read this first. Keep it small: no line numbers, no inventories — verify in code.

## No upfront dump
- Never `cat` / read whole `README*.md` (84–107 KB), `ROADMAP.md` (~119 KB), `docs/*.md`, `THIRD_PARTY_LICENSES.md`.
- Grep the one section you need (`rg -n "<terms>" README.ko.md`), or query one symbol at a time with `bloodmap`.
- Read a file whole only when it is the code you are about to edit.

## Code navigation
- If `bloodmap` is installed: `bloodmap read <symbol>`, `bloodmap refs <symbol>`, `bloodmap map --budget 1500`.
- Fallback (no bloodmap): `rg` / `grep`, then read only the matched range.
- Never hard-code `file:line` in docs or commits — it rots; name the symbol or path.

## Inner loop vs finish gate
- While editing (inner loop): `npm run test:changed`, or one file: `npx vitest run tests/<name>.test.ts`.
- Before commit / push (finish gate):
  - `npm test` — full suite
  - `npm run typecheck` — server + tests
  - `npm --prefix web run typecheck` — web program
  - `npm run check:contrast`
- Never push with a red gate; never weaken a test to make it pass.

## UI / design system (user-confirmed)
- Read the tokens in `web/src/themes.css` before any UI change; no hardcoded raw colors — use theme variables.
- Detail toolbar: no `•••` more-options bottom sheet — all 9 icons in one row.
- While public: share icon has no background, dot, or pill — line color `var(--success-text)` only.
- Feed cards: no `전체 본문 보기 →` link at the bottom.
- Photo memo: title / top bar falls back to `사진 메모` plus a thumbnail.
- Trash confirm modal: no duplicate `X` close, 50:50 buttons, calm danger tokens.
- Splash background `#0B1120`; Pretendard font stack.

## Safety & hygiene
- Never edit or unshare these existing public notes: `11680e04`, `b220e6f3`, `d9e2628e`, `fccbff79`.
- Live-verification notes are temporary: in `finally`, unshare + move to trash, then confirm 0 left.
- Note body updates: always `PUT` with `expected_version` (no blind overwrite).
- `wrangler deploy` only when the task asks. Do not edit `.github/workflows/ci.yml` (the push token has no workflow scope); stronger gates wait in `.github/workflows-pending/ci.yml`.
- `.bloodmap/` is a local index and stays ignored — never commit it.

## Key paths
- Server entry: `src/worker.ts`, `src/app.ts`; routes in `src/app/routes/`.
- Web: `web/src/App.tsx`, `web/src/components/NoteDetail.tsx`, `web/src/themes.css`.
- D1 migrations: `migrations/`; tests: `tests/` (vitest) and `tests/workerd/`.
