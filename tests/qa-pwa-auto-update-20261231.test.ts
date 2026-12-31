import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  RUNNING_BUILD_SHA,
  UPDATE_RELOAD_KEY,
  decideUpdate,
  fetchServerBuildSha,
  isNewBuildRunning,
} from "../web/src/lib/app-update";

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

describe("per-build offline shell", () => {
  it("replaces both caches and refreshes the root shell on network-first navigation", () => {
    const sw = read("../web/public/sw.js");
    expect(sw).toMatch(/const VERSION = "v9";/);
    expect(sw).toContain('const BUILD_ID = "__BRAIDLOG_BUILD_ID__";');
    expect(sw).toContain('`braidlog-shell-${VERSION}-${BUILD_ID}`');
    expect(sw).toContain('`braidlog-runtime-${VERSION}-${BUILD_ID}`');
    expect(sw).toContain("skipWaiting");
    expect(sw).toContain("clients.claim");
    expect(sw).toContain('const SHELL_URLS = ["/", "/index.html", "/manifest.webmanifest"];');
    expect(sw).toContain('new Request(url, { cache: "reload" })');
    expect(sw).toContain('new Request(ref, { cache: "reload" })');
    expect(sw).toContain("event.respondWith(networkFirstNavigation(event))");
    expect(sw).toContain('if (pathname === "/" || pathname === "/index.html")');
    expect(sw).toContain('cache.put("/", copy)');
  });

  it("injects the revision and stamps the emitted worker", () => {
    const vite = read("../web/vite.config.ts");
    expect(vite).toContain("__BRAIDLOG_SHA__");
    expect(vite).toContain("__BRAIDLOG_BUILD_ID__");
    expect(vite).toContain('stampServiceWorker(`${BUILD_SHA}-${BUILD_STAMP}`)');
  });

  it("revalidates entry points and keeps hashed assets immutable", () => {
    const headers = read("../web/public/_headers").replace(/\r\n/g, "\n");
    for (const path of ["/", "/index.html", "/sw.js", "/manifest.webmanifest"]) {
      expect(headers).toContain(`\n${path}\n  Cache-Control: no-cache, must-revalidate`);
    }
    expect(headers).toContain("/assets/*\n  Cache-Control: public, max-age=31536000, immutable");
  });
});

function scenario() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  return { runningSha: "89b7c89", serverSha: "abc1234", hasUnsavedWork: false, storage };
}

describe("workspace update checks", () => {
  it("compares only known revisions", () => {
    expect(typeof RUNNING_BUILD_SHA).toBe("string");
    expect(isNewBuildRunning("89b7c89", "abc1234")).toBe(true);
    expect(isNewBuildRunning("89b7c89", "89b7c89")).toBe(false);
    for (const sha of ["", null, undefined, "dev", "unknown"]) {
      expect(isNewBuildRunning("89b7c89", sha)).toBe(false);
      expect(isNewBuildRunning(sha ?? "", "abc1234")).toBe(false);
    }
  });

  it("allows one attempt per target and clears it only on a confirmed match", () => {
    const input = scenario();
    expect(decideUpdate(input)).toBe("reload");
    expect(decideUpdate(input)).toBe("prompt");
    expect(decideUpdate({ ...input, serverSha: null })).toBe("none");
    expect(decideUpdate(input)).toBe("prompt");
    expect(decideUpdate({ ...input, serverSha: "abc1235" })).toBe("reload");
    expect(decideUpdate({ ...input, serverSha: input.runningSha })).toBe("none");
    expect(input.storage.getItem(UPDATE_RELOAD_KEY)).toBeNull();
  });

  it("preserves the attempt while work is unsaved", () => {
    const input = scenario();
    expect(decideUpdate({ ...input, hasUnsavedWork: true })).toBe("prompt");
    expect(decideUpdate(input)).toBe("reload");
  });

  it("prompts when session storage is unavailable", () => {
    const input = scenario();
    const fail = () => { throw new Error("blocked"); };
    expect(decideUpdate({ ...input, storage: null })).toBe("prompt");
    expect(decideUpdate({ ...input, storage: { ...input.storage, getItem: fail } })).toBe("prompt");
    expect(decideUpdate({ ...input, storage: { ...input.storage, setItem: fail } })).toBe("prompt");
  });

  it("bypasses the health cache and tolerates failed requests", async () => {
    const request = vi.fn(async () => ({ ok: true, json: async () => ({ build_sha: "abc1234" }) }) as Response);
    expect(await fetchServerBuildSha(request)).toBe("abc1234");
    expect(request).toHaveBeenCalledWith("/api/v1/health", { cache: "no-store" });
    request.mockResolvedValueOnce({ ok: false } as Response);
    expect(await fetchServerBuildSha(request)).toBeNull();
    request.mockRejectedValueOnce(new Error("offline"));
    expect(await fetchServerBuildSha(request)).toBeNull();
  });
});
