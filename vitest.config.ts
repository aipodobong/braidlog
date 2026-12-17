import { configDefaults, defineConfig } from "vitest/config";

/**
 * The default suite: the contract/unit tests on Node's SQLite (`npm test`).
 *
 * `tests/workerd/**` needs the Workers runtime and a local D1, so it runs from its own config
 * (`npm run test:workerd`) and is kept out of this one — otherwise a plain `npm test` would fail
 * on a `cloudflare:test` import that only exists inside the Workers pool.
 */
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "tests/workerd/**"],
  },
});
