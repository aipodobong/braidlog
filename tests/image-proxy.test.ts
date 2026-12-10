import { readFileSync } from "node:fs";
import { describe, expect, it, vi, afterEach } from "vitest";
import { createSupernoteApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { checkPublicHttpUrl } from "../src/app/http/ssrf.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const app = createSupernoteApp({ storage: new NodeSqliteAdapter(":memory:", initSql), buildSha: "test-sha" });
afterEach(() => vi.unstubAllGlobals());

describe("image proxy", () => {
  it("checks public URL targets", () => {
    const cases: Array<[string, string?]> = [
      ["https://example.com/a.png"], ["http://127.0.0.1/x", "private_host"],
      ["http://10.1.2.3/", "private_host"], ["http://169.254.169.254/latest/meta-data", "private_host"],
      ["http://[::1]/", "private_host"], ["file:///etc/passwd", "bad_scheme"],
      ["http://user:pw@example.com/", "credentials"], ["http://example.com:8080/", "bad_port"],
      ["http://localhost/", "private_host"], ["http://0x7f000001/", "private_host"],
      ["http://2130706433/", "private_host"],
    ];
    for (const [url, reason] of cases) {
      const result = checkPublicHttpUrl(url);
      expect(result.ok).toBe(reason === undefined);
      if (reason) expect(result.reason).toBe(reason);
    }
  });

  it("blocks private targets", async () => {
    const res = await app.request(`/api/v1/proxy/image?url=${encodeURIComponent("http://127.0.0.1/a.png")}`);
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("ERR|blocked_target");
  });
  it("blocks metadata targets", async () => {
    const res = await app.request(`/api/v1/proxy/image?url=${encodeURIComponent("http://169.254.169.254/latest/meta-data")}`);
    expect(res.status).toBe(403);
  });
  it("rejects bad schemes", async () => {
    const res = await app.request(`/api/v1/proxy/image?url=${encodeURIComponent("file:///etc/passwd")}`);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("ERR|invalid_url");
  });
  it("returns permitted image bytes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "content-type": "image/png" } })));
    const res = await app.request(`/api/v1/proxy/image?url=${encodeURIComponent("https://example.com/a.png")}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toContain("max-age=86400");
    expect((await res.arrayBuffer()).byteLength).toBe(4);
  });
  it("rejects non-image upstream responses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("html", { headers: { "content-type": "text/html" } })));
    const res = await app.request(`/api/v1/proxy/image?url=${encodeURIComponent("https://example.com/")}`);
    expect(res.status).toBe(415);
    expect(await res.text()).toBe("ERR|not_an_image");
  });
  it("blocks private redirect targets", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/x" } })));
    const res = await app.request(`/api/v1/proxy/image?url=${encodeURIComponent("https://example.com/")}`);
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("ERR|blocked_target");
  });
  it("maps upstream failures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("failure", { status: 500 })));
    const res = await app.request(`/api/v1/proxy/image?url=${encodeURIComponent("https://example.com/")}`);
    expect(res.status).toBe(502);
    expect(await res.text()).toBe("ERR|upstream_failed");
  });
});
