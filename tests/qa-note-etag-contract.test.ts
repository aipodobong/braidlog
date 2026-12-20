// 2026-12-21 — ETag regression from 34c8ef5: the server now stamps the representation on a page's
// ETag (`"v<version>-<updated_at>-<insight>[-L<locked_at>]-<view>-<format>"`), while the client
// cache kept rebuilding the old tag without `-full-json`, so every cached open re-fetched the whole
// body (200, 6–27 KB) instead of a 304. These contract tests hold the two sides together: the tag
// the client rebuilds from a detail must be the exact header the server sends.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { noteDetailEtag } from "../web/src/lib/note-etag";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

function setup() {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createBraidlogApp({
    storage,
    buildSha: "etag-contract-test",
    bootstrapTokens: {
      "tok-admin": { agentId: "owner", role: "admin" },
      "tok-write": { agentId: "rina-main", role: "write" },
    },
    humanActors: "podobong",
  });
  const write = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  return { app, storage, write };
}

async function seed(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, content: string) {
  const res = await app.request("/api/v1/ingest", { method: "POST", headers, body: JSON.stringify({ content }) });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; version: number };
}

describe("note cache ETag contract (2026-12-21)", () => {
  it("the client rebuilds exactly the server's full-JSON ETag, so If-None-Match answers 304 with 0 bytes", async () => {
    const { app, write } = setup();
    const note = await seed(app, write, "# ETag 계약\n\n## 섹션\n\n본문 **굵게** `code`");

    const first = await app.request(`/api/v1/pages/${note.id}`, { headers: write });
    expect(first.status).toBe(200);
    const serverEtag = first.headers.get("etag")!;
    const detail = (await first.json()) as Parameters<typeof noteDetailEtag>[0];

    expect(serverEtag).toMatch(/-full-json"$/);
    expect(noteDetailEtag(detail)).toBe(serverEtag);

    const again = await app.request(`/api/v1/pages/${note.id}`, {
      headers: { ...write, "If-None-Match": serverEtag },
    });
    expect(again.status).toBe(304);
    expect((await again.arrayBuffer()).byteLength).toBe(0);

    // The full-read tag must not satisfy a different representation (summary has its own tag).
    const summary = await app.request(`/api/v1/pages/${note.id}?view=summary`, {
      headers: { ...write, "If-None-Match": serverEtag },
    });
    expect(summary.status).toBe(200);
    expect(summary.headers.get("etag")).not.toBe(serverEtag);

    // A write bumps the tag, and the rebuilt tag follows the fresh detail.
    const updated = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: write,
      body: JSON.stringify({ expected_version: note.version, content_md: "# ETag 계약\n\n## 섹션\n\n바뀐 본문" }),
    });
    expect(updated.ok).toBe(true);
    const after = await app.request(`/api/v1/pages/${note.id}`, { headers: write });
    const freshDetail = (await after.json()) as Parameters<typeof noteDetailEtag>[0];
    expect(after.headers.get("etag")).not.toBe(serverEtag);
    expect(noteDetailEtag(freshDetail)).toBe(after.headers.get("etag"));
    const stale = await app.request(`/api/v1/pages/${note.id}`, {
      headers: { ...write, "If-None-Match": serverEtag },
    });
    expect(stale.status).toBe(200);
  });

  it("a locked note's ETag carries the lock marker and the client rebuilds it too", async () => {
    const { app, storage, write } = setup();
    const note = await seed(app, write, "# 잠긴 메모\n\n본문");
    const lockedAt = "2026-12-21T01:02:03.000Z";
    await storage.execute("UPDATE memos SET locked = 1, locked_by = ?, locked_at = ? WHERE id = ?", ["rina-main", lockedAt, note.id]);

    const res = await app.request(`/api/v1/pages/${note.id}`, { headers: write });
    expect(res.status).toBe(200);
    const etag = res.headers.get("etag")!;
    const detail = (await res.json()) as Parameters<typeof noteDetailEtag>[0];
    expect(etag).toContain(`-L${lockedAt}-full-json"`);
    expect(noteDetailEtag(detail)).toBe(etag);

    const again = await app.request(`/api/v1/pages/${note.id}`, {
      headers: { ...write, "If-None-Match": etag },
    });
    expect(again.status).toBe(304);
  });
});
