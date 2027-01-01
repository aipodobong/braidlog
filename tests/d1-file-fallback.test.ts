import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { createBraidlogApp } from "../src/app.js";
import { D1BlobAdapter } from "../src/storage/d1-blob-adapter.js";
import type { BlobAdapter } from "../src/storage/blob-adapter.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

const TOKENS = {
  "tok-admin": { agentId: "owner", role: "admin" as const },
  "tok-write": { agentId: "rina-main", role: "write" as const },
};

function upload(app: ReturnType<typeof createBraidlogApp>, name: string, bytes: Uint8Array, type = "image/png", token = "tok-write") {
  const form = new FormData();
  form.set("file", new File([bytes], name, { type }));
  return app.request("/api/v1/files", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
}

describe("D1 attachment fallback (R2 not bound)", () => {
  it("1) upload → serve → delete works with no blob adapter, and health reports blob_enabled", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createBraidlogApp({ storage, bootstrapTokens: TOKENS });
    const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 9, 8, 7, 6]);
    const created = await upload(app, "photo.webp", bytes, "image/webp");
    expect(created.status).toBe(201);
    const meta = (await created.json()) as { key: string; url: string; content_type: string; size: number };
    expect(meta.url).toBe(`/api/v1/files/${meta.key}`);
    expect(meta.content_type).toBe("image/webp");
    expect(meta.size).toBe(bytes.byteLength);

    expect((await app.request(meta.url)).status).toBe(401);
    const served = await app.request(meta.url, {
      headers: { Authorization: "Bearer tok-admin" },
    });
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/webp");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(bytes);

    const deleted = await app.request(meta.url, {
      method: "DELETE",
      headers: { Authorization: "Bearer tok-admin" },
    });
    expect(deleted.status).toBe(200);
    expect(await (await app.request(meta.url)).text()).toBe("ERR|file_not_found");

    const health = (await (await app.request("/api/v1/health")).json()) as { blob_enabled: boolean };
    expect(health.blob_enabled).toBe(true);
  });

  it("2) enforces the 1.5 MiB per-file cap with 413 ERR|payload_too_large", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createBraidlogApp({ storage, bootstrapTokens: TOKENS });
    const tooBig = await upload(app, "big.png", new Uint8Array(1_572_865), "image/png");
    expect(tooBig.status).toBe(413);
    expect(await tooBig.text()).toBe("ERR|payload_too_large");

    const exact = await upload(app, "exact.png", new Uint8Array(1_572_864), "image/png");
    expect(exact.status).toBe(201);
  });

  it("3) refuses an upload past the total quota with 507 ERR|storage_limit_exceeded", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const blob = new D1BlobAdapter(storage, undefined, { maxTotalBytes: 10 });
    const app = createBraidlogApp({ storage, blob, bootstrapTokens: TOKENS });
    expect((await upload(app, "a.png", new Uint8Array(6))).status).toBe(201);
    const over = await upload(app, "b.png", new Uint8Array(6));
    expect(over.status).toBe(507);
    expect(await over.text()).toBe("ERR|storage_limit_exceeded");
  });

  it("4) a supplied blob adapter (R2/local) is preferred and the D1 table is never created", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    let puts = 0;
    const fake: BlobAdapter = {
      async put() {
        puts += 1;
      },
      async get() {
        return null;
      },
      async delete() {},
    };
    const app = createBraidlogApp({ storage, blob: fake, bootstrapTokens: TOKENS });
    expect((await upload(app, "a.png", new Uint8Array([1, 2, 3]))).status).toBe(201);
    expect(puts).toBe(1);
    const rows = await storage.query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'files'",
    );
    expect(rows.length).toBe(0);
  });

  it("5) validates keys on the fallback store", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createBraidlogApp({ storage, bootstrapTokens: TOKENS });
    expect(await (await app.request("/api/v1/files/absent.png")).text()).toBe("ERR|file_not_found");
    expect((await app.request("/api/v1/files/photo..png")).status).toBe(400);
  });
});
