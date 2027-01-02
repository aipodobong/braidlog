import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

describe("batch8 gate fixes", () => {
  it("serves /terms, /privacy, /en/terms, /en/privacy with real legal copy", async () => {
    const app = createBraidlogApp({
      storage: new NodeSqliteAdapter(":memory:", initSql),
      buildSha: "test-sha",
      deployedAt: "2026-12-16T00:00:00.000Z",
    });

    for (const [path, expected] of [
      ["/terms", "이용약관"],
      ["/privacy", "개인정보 처리방침"],
      ["/en/terms", "Terms of Service"],
      ["/en/privacy", "Privacy Policy"],
    ] as const) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const html = await res.text();
      expect(html).toContain(`<h1>${expected}</h1>`);
      expect(html).not.toContain('id="root"');
    }
  });

  it("shows search count once loading finishes instead of staying stuck on Searching", () => {
    const src = readFileSync(resolve(process.cwd(), "web/src/components/NoteFeed.tsx"), "utf8");
    expect(src).toContain("listLoading");
    // 8-B replaced the paint-skipping `content-visibility` with real windowing: the blank
    // placeholders the gate counted at 80 notes were cards the browser had not painted yet.
    expect(src).toContain("ESTIMATED_ROW_PX");
    expect(src).not.toContain("contentVisibility");
  });

  it("replaces window.confirm in purgeTrashed with inline confirmation", () => {
    const hookSrc = readFileSync(resolve(process.cwd(), "web/src/hooks/workspace/useCollabSurfaces.ts"), "utf8");
    const fnStart = hookSrc.indexOf("const purgeTrashed");
    const fnEnd = hookSrc.indexOf("// --- Version history ---");
    expect(hookSrc.slice(fnStart, fnEnd)).not.toContain("window.confirm");

    const modalSrc = readFileSync(resolve(process.cwd(), "web/src/components/Modals.tsx"), "utf8");
    expect(modalSrc).toContain("confirmPurgeId");
  });

  it("lazy-loads heavy diagram/html renderers out of markdown.tsx initial chunk", () => {
    const mdSrc = readFileSync(resolve(process.cwd(), "web/src/lib/markdown.tsx"), "utf8");
    expect(mdSrc).toContain('lazy(() => import("./svg-block")');
    expect(mdSrc).toContain('lazy(() => import("./html-sandbox")');
  });
});
