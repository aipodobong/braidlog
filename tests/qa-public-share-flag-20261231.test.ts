import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

it("flags and filters public notes in lists and searches until the link is revoked", async () => {
  const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createBraidlogApp({
    storage,
    buildSha: "test-share",
    bootstrapTokens: { "tok-write": { agentId: "owner", role: "write" } },
  });
  const headers = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const createNote = async (title: string) => {
    const response = await app.request("/api/v1/ingest", {
      method: "POST", headers, body: JSON.stringify({ content: `# ${title}\n\nSunflower` }),
    });
    expect(response.ok).toBe(true);
    return ((await response.json()) as { id: string }).id;
  };
  const query = async (params: string) => {
    const response = await app.request(`/api/v1/query?${params}`, { headers });
    expect(response.status).toBe(200);
    return response.json() as Promise<{ total: number; items: { id: string; shared: boolean }[] }>;
  };
  const id = await createNote("Sunflower garden");
  const privateId = await createNote("Sunflower seeds");
  const shareUrl = `/api/v1/pages/${id}/share`;
  expect((await app.request(shareUrl, { method: "POST", headers })).status).toBe(201);

  const list = await query("limit=40");
  expect(list.items).toContainEqual(expect.objectContaining({ id, shared: true }));
  expect(list.items).toContainEqual(expect.objectContaining({ id: privateId, shared: false }));
  for (const params of ["shared=1", "shared=1&q=Sunflower"]) {
    expect(await query(params)).toMatchObject({ total: 1, items: [{ id, shared: true }] });
  }

  expect((await app.request(shareUrl, { method: "DELETE", headers })).ok).toBe(true);
  expect(await query("shared=1")).toMatchObject({ total: 0, items: [] });
  expect((await query("limit=40")).items).toContainEqual(expect.objectContaining({ id, shared: false }));
});
