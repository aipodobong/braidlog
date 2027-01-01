import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { extractSummaryL0, extractTitle } from "../src/lib/note-utils.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const name = "Screenshot_20270102_021526_ChatGPT.jpg";
const src = "/api/v1/files/82198bfd-507b-482a-bdab-359e23adb29c-" + name;
const image = "![" + name + "](" + src + ")";

it("takes the first text title after removing inline and standalone images", () => {
  expect(extractTitle(image)).toBe("사진 메모");
  expect(extractSummaryL0(image)).toBe("");
  expect(extractTitle(image + "\n\n## 다음 줄")).toBe("다음 줄");
  expect(extractTitle("# 앞 " + image + " 뒤 ![](/logo.png)")).toBe("앞 뒤");
  expect(extractTitle("\n## 제목  그대로\n본문")).toBe("제목  그대로");
  expect(extractTitle("a".repeat(121))).toBe("a".repeat(120));
  expect(extractTitle("\n ")).toBe("Untitled");
});

it("returns only safe covers for new and truncated photo titles in lists and search", async () => {
  const storage = new NodeSqliteAdapter(":memory:", readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  const app = createBraidlogApp({
    storage, buildSha: "test-photo", bootstrapTokens: { "tok-write": { agentId: "owner", role: "write" } },
  });
  const headers = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const ingest = async (content: string) => {
    const response = await app.request("/api/v1/ingest", {
      method: "POST", headers, body: JSON.stringify({ content }),
    });
    expect(response.ok).toBe(true);
    return ((await response.json()) as { id: string }).id;
  };
  const query = async (params = "") => {
    const response = await app.request("/api/v1/query?" + params, { headers });
    expect(response.status).toBe(200);
    return response.json() as Promise<{ items: Record<string, unknown>[]; next_cursor: string }>;
  };
  const id = await ingest(image);
  expect((await query()).items[0]).toMatchObject({ id, title: "사진 메모", cover_image_url: src });
  await storage.execute("UPDATE memos SET title = ? WHERE id = ?", [image.slice(0, 120), id]);
  await ingest("# 일반 메모");
  for (const url of ["https://example.org/a", "//example.org", "/\\example.org", "/\t/example.org", "data:image/png,x", "javascript:x"]) {
    await ingest("![unsafe](" + url + ")");
  }
  const { items } = await query();
  expect(items).toHaveLength(8);
  for (const item of items) {
    expect(item).not.toHaveProperty("cover_head");
    expect(item.cover_image_url ?? null).toBe(item.id === id ? src : null);
  }
  // Pin a different row to guarantee the legacy note is on the second page even on timestamp ties.
  await storage.execute("UPDATE memos SET pinned = 1 WHERE title = ?", ["일반 메모"]);
  const page = await query("limit=1");
  expect(page.next_cursor).toBeTruthy();
  for (const params of ["offset=1", "cursor=" + encodeURIComponent(page.next_cursor), "q=Screenshot"]) {
    expect((await query(params + "&fields=id,cover_image_url")).items).toContainEqual({ id, cover_image_url: src });
  }
});
