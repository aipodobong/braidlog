import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

/** The browser program's copy of React — the only one installed (`web/package.json`). */
const webModules = (name: string) => fileURLToPath(new URL(`./web/node_modules/${name}`, import.meta.url));

/**
 * The default suite: the contract/unit tests on Node's SQLite (`npm test`).
 *
 * `tests/workerd/**` needs the Workers runtime and a local D1, so it runs from its own config
 * (`npm run test:workerd`) and is kept out of this one — otherwise a plain `npm test` would fail
 * on a `cloudflare:test` import that only exists inside the Workers pool.
 *
 * The component tests (`tests/*.tsx`, jsdom) render the real `web/` components, so they need the
 * browser program's React: the root package has no copy of its own, and Vite resolves these
 * specifiers from the test file's location rather than from the component's. Each alias is exact
 * so `react` does not swallow `react-dom`.
 */
export default defineConfig({
  resolve: {
    alias: [
      { find: /^react\/jsx-dev-runtime$/, replacement: webModules("react/jsx-dev-runtime.js") },
      { find: /^react\/jsx-runtime$/, replacement: webModules("react/jsx-runtime.js") },
      { find: /^react-dom\/client$/, replacement: webModules("react-dom/client.js") },
      { find: /^react-dom$/, replacement: webModules("react-dom/index.js") },
      { find: /^react$/, replacement: webModules("react/index.js") },
    ],
  },
  test: {
    exclude: [...configDefaults.exclude, "tests/workerd/**"],
  },
});
