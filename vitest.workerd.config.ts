import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/**
 * The local `workerd` suite (batch 9-D).
 *
 * `npm test` runs the contract tests on Node's own SQLite through the storage adapter, which is
 * fast and is what most of this repository is. This project runs the same Worker in the runtime it
 * actually ships on — Miniflare's `workerd` with a local D1 — which catches the things Node's
 * SQLite does not: D1's batch semantics, its JSON functions, and the Workers globals the Worker
 * uses (`crypto`, `caches`, `scheduled`). Nothing here talks to Cloudflare: `remoteBindings` is
 * off and the database is the local one Miniflare creates.
 *
 * `npm run test:workerd` — the run is opt-in on purpose; it downloads/boots its own runtime and is
 * slower than the main suite, so it belongs beside the gates, not inside the inner loop.
 */
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "./src/worker.ts",
      // Local only: a test must never read or write the live D1.
      remoteBindings: false,
      miniflare: {
        compatibilityDate: "2025-05-01",
        compatibilityFlags: ["nodejs_compat"],
        // `DB` gets the migrations; `BARE` gets nothing, so the runtime ensure path (the fallback
        // that exists for a deploy token which cannot run a migration) has to create it all.
        d1Databases: { DB: "braidlog-workerd-test", BARE: "braidlog-workerd-bare" },
        bindings: {
          TEST_MIGRATIONS: migrations,
          BOOTSTRAP_TOKEN: "workerd-admin-token",
          HUMAN_ACTORS: "owner",
          READ_ONLY_DEMO: "false",
          // A tiny budget would stop this suite's own bookkeeping writes.
          D1_DAILY_WRITE_BUDGET: "1000000",
        },
      },
    }),
  ],
  test: {
    include: ["tests/workerd/**/*.workerd.test.ts"],
    // The suite is small and ordered; one file keeps the D1 state easy to reason about.
    fileParallelism: false,
  },
});
