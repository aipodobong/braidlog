# Pending CI workflow (`.github/workflows-pending/ci.yml`)

The automation account that pushed this repository is a GitHub App installation without the
`workflows` permission, so GitHub refuses any push that edits `.github/workflows/ci.yml`
(`refusing to allow a GitHub App to create or update workflow ... without workflows permission`).
The REST contents API answers `403 Resource not accessible by integration` for the same path.

The stronger pipeline (contrast check, Workers/D1 tests, dependency-licence check, perf + initial
bundle budget, Chromium 390px audits, and a weekly/manual token-savings benchmark) is kept here,
ready to activate. Every command it runs already exists in `package.json` (`check:contrast`,
`test:workerd`, `licenses:check`, `perf:gate`, `tests/ui/state-transition-audit.mjs`,
`tests/ui/mobile-390-audit.mjs`, `scripts/bench-token-savings.mjs`).

To activate: copy `.github/workflows-pending/ci.yml` over `.github/workflows/ci.yml` and push
with a credential that carries the `workflow` scope (or paste it into the file in GitHub's editor).
