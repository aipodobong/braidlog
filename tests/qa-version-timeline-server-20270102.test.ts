// Server half of the version timeline test: meta-first history with a change summary per row.
// Kept out of the jsdom file because the app imports `node:sqlite`, which Vite's jsdom
// environment (Node 22, the CI version) cannot bundle.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createBraidlogApp } from "../src/app";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter";

it("compares each snapshot to its successor and keeps bodies opt-in", async () => {
  const storage = new NodeSqliteAdapter(":memory:", readFileSync("migrations/0001_init.sql", "utf8"));
  const auth = crypto.randomUUID();
  const app = createBraidlogApp({ storage, bootstrapTokens: { [auth]: { agentId: "writer", role: "write" } } });
  const headers = { Authorization: "Bearer " + auth, "Content-Type": "application/json" };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const request = async (path: string, method = "GET", data?: unknown): Promise<any> => {
    const res = await app.request("/api/v1/" + path, { method, headers, body: JSON.stringify(data) });
    expect(res.ok).toBe(true);
    return res.json();
  };
  try {
    const { id } = await request("ingest", "POST", { content: "# Title\nA" });
    const path = "pages/" + id;
    await request(path, "PUT", { expected_version: 1, content_md: "# Title\nA\nB" });
    await request(path, "PUT", { expected_version: 2, content_md: "# Title\nC" });
    const { items } = await request(path + "/history");
    expect(items.map((row: { change_summary: unknown }) => row.change_summary)).toEqual([
      { lines_added: 1, lines_removed: 2 }, { lines_added: 1, lines_removed: 0 },
    ]);
    for (const row of items) expect(row).not.toHaveProperty("content");
    expect((await request(path + "/history?version=1")).item.content).toBe("# Title\nA");
  } finally { storage.close(); }
});
