/**
 * The bindings this repository's `workerd` suite sees.
 *
 * `cloudflare:test` types `env` as `Cloudflare.Env`, and this is where that interface comes from:
 * the two local D1 databases the suite creates (one migrated, one bare) and the migration list the
 * config hands the Worker. Nothing here is a deployment secret — Miniflare creates all of it on
 * the machine that runs `npm run test:workerd`.
 */
declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    /** A D1 database with no migrations applied, for the runtime ensure path. */
    BARE: D1Database;
    TEST_MIGRATIONS: import("@cloudflare/vitest-plugin").D1Migration[];
    BOOTSTRAP_TOKEN: string;
    HUMAN_ACTORS: string;
    READ_ONLY_DEMO: string;
    D1_DAILY_WRITE_BUDGET: string;
  }
}
