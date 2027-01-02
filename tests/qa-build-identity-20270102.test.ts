import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it("uses the generated server stamp before falling back to Git", () => {
  const config = readFileSync("web/vite.config.ts", "utf8");
  expect(config).toContain("../src/generated-build-info.ts");
  expect(config.indexOf("GENERATED_BUILD_SHA")).toBeGreaterThan(0);
  expect(config.indexOf("GENERATED_BUILD_SHA")).toBeLessThan(config.indexOf("git rev-parse"));
  expect(readFileSync("scripts/write-build-info.mjs", "utf8")).toContain('export const GENERATED_BUILD_SHA = ${JSON.stringify(sha)};');
});

it("checks both stamps and only the entry referenced by index.html", () => {
  const cwd = mkdtempSync(resolve("node_modules/qa-build-"));
  const run = () => spawnSync(process.execPath, [resolve("scripts/verify-build-identity.mjs")], { cwd }).status;
  const write = (path: string, data: string) => writeFileSync(join(cwd, path), data);
  const stamp = 'export const GENERATED_BUILD_SHA = "abc1234";';
  try {
    for (const path of ["src", "dist", "dist-web/assets"]) mkdirSync(join(cwd, path), { recursive: true });
    write("src/generated-build-info.ts", stamp);
    write("dist/generated-build-info.js", stamp);
    write("dist-web/index.html", '<script type="module" src="/assets/index-live.js"></script>');
    write("dist-web/assets/index-old.js", 'const sha="abc1234";');
    write("dist-web/assets/index-live.js", 'const sha="abc12345";');
    expect(run()).toBe(1);
    write("dist-web/assets/index-live.js", 'const sha="abc1234";');
    expect(run()).toBe(0);
    write("dist/generated-build-info.js", stamp.replace("abc1234", "abc1235"));
    expect(run()).toBe(1);
  } finally {
    rmSync(cwd, { recursive: true });
  }
});
