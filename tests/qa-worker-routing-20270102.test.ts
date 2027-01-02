import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it.each(["wrangler.jsonc", "wrangler.demo.jsonc", "wrangler.staging.example.jsonc"])("%s routes legal pages before the SPA", file => {
  const assets = readFileSync(file, "utf8").match(/"assets"\s*:\s*({[^}]+})/)![1];
  const config = JSON.parse(assets.replace(/^\s*\/\/.*$/gm, ""));
  expect(config.not_found_handling).toBe("single-page-application");
  expect(config.run_worker_first).toEqual(expect.arrayContaining([
    "/api/*", "/blog", "/blog/*", "/en/blog", "/en/blog/*", "/privacy", "/terms", "/en/privacy", "/en/terms",
  ]));
});
