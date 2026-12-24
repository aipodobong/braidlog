# CI quality gate — the part of Phase 5 that waits on a permission

Phase 5 (batch 9-C) added a second CI job that *measures* the product on every push: the 10-feature
E2E set, the performance budgets and the INP flow. The job is written, tested and committed, but it
cannot be pushed into `.github/workflows/ci.yml` from this workspace: the GitHub App that pushes for
`aipodobong/braidlog` has no **workflows** permission, and GitHub refuses any push that updates a
file under `.github/workflows/` with

    refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission

The change is therefore kept on the branch **`ci/quality-gates`** (commit "ci(9-c): the quality
gate — E2E, performance budgets and INP on every push"). Landing it needs one of:

1. the App's **Workflows** permission granted (GitHub → Settings → Applications → Pickle →
   Permissions), after which `git push origin ci/quality-gates:main` succeeds; or
2. a maintainer pasting the job below into `.github/workflows/ci.yml`.

The scripts it runs are on `main` and are exercised locally (`npm run e2e`, `npm run perf:gate`,
`npm run inp:gate`).

```yaml
  quality-gate:
    name: E2E · performance budgets · INP
    runs-on: ubuntu-latest
    timeout-minutes: 25
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm --prefix web ci
      - name: Build server (dist/)
        run: npm run build:server
      - name: Build web client (dist-web/)
        run: npm --prefix web run build
      - name: E2E set (10 features over HTTP)
        run: npm run e2e
      - name: Performance budgets (query/write latency, 304 rate, initial bytes)
        run: npm run perf:gate
      - name: Install Chromium for the INP gate
        run: |
          npm i --no-save playwright@1.63.0
          npx playwright install --with-deps chromium
      - name: INP under a 4× CPU throttle at 390×844
        run: npm run inp:gate
        env:
          PERF_CORPUS: "200"
```

## What each gate asserts

| Gate | Assertion | Where |
|---|---|---|
| E2E | 10 features answer correctly over HTTP against a freshly booted `dist/node.js` | `scripts/e2e-suite.mjs` |
| Perf | `/query` p95 < 400 ms, `PUT` p95 < 800 ms, `/changes` and `/sync` revalidate `10/10 → 304` with 0 bytes, initial JS+CSS ≤ 620 KB | `scripts/perf-gate.mjs` |
| INP | INP p95 < 200 ms at 390×844 with CPU throttled 4× (Event Timing, three real interactions × 3 rounds) | `scripts/inp-gate.mjs` |
| workerd | The Worker in Miniflare's `workerd` against a **local** D1 (`remoteBindings` off): D1's own batch/JSON behaviour, the lint on a write, and the blog tables landing on a bare database | `tests/workerd/*.workerd.test.ts` (`npm run test:workerd`) |

`npm run test:workerd` is opt-in and is **not** in the workflow yet, for the same permission reason:
pushing a new job means touching `.github/workflows/ci.yml`. It runs in about five seconds on a
machine that can start `workerd` (Miniflare downloads its own runtime), which is what made it worth
breaking the tests out of Node's SQLite in the first place — it caught a D1 `exec()` bug on its
first run (batch 9-D, `ROADMAP.md` Phase 6). The job snippet to paste beside `quality-gate`:

```yaml
  workerd:
    name: Worker in workerd (local D1)
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - name: workerd suite (batch 9-D)
        run: npm run test:workerd
```

**2026-12-25 re-check:** pushing the `quality-gate` + `workerd` jobs to `.github/workflows/ci.yml`
was attempted again and is still refused with the same error
(`refusing to allow a GitHub App to create or update workflow … without workflows permission`).
Land it by granting the App's **Workflows** permission and pushing the commit, or by pasting the
two jobs above by hand. Until then the gates run locally / in the deploy step (`npm test`,
`npm run e2e`, `npm run perf:gate`, `npm run test:workerd`) and CI keeps running the
`test` job (typecheck · build · contract tests).

## A check against a deployed worker (`npm run probe`)

The gates above never touch a real workspace: `scripts/gate-lib.mjs` boots a server on a fresh
`mkdtemp` SQLite. A *deployment* check is different, and `scripts/live-probe.mjs` is the only way
this project does one:

- **Read-only by default** — health, `POST /api/v1/lint` on a draft (stores nothing), and the count
  of the reserved `probe-e2e` tag. Nothing is written, so nothing can be left behind.
- **`--write`** — the deliberate mode: notes carry the `probe-e2e` tag and the `[probe]` title
  prefix, each created id is purged in `finally` with `?hard=true` (a soft delete when the token is
  not an admin, and the output says how many rows went to the trash), then each id must read `404`
  and `?tag=probe-e2e` must be `0`. A leftover exits 1 with its id.


`tests/qa-batch9-c.test.ts` fails if the gate scripts, the `package.json` wiring or this record of
the workflow job go missing — so the gate cannot quietly become a sentence in a roadmap.
