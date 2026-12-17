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

`tests/qa-batch9-c.test.ts` fails if the gate scripts, the `package.json` wiring or this record of
the workflow job go missing — so the gate cannot quietly become a sentence in a roadmap.
