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
    expect(await storage.first("SELECT title, content_bytes, lines_added, lines_removed FROM memo_snapshots WHERE version=1"))
      .toEqual({ title: "Title", content_bytes: 9, lines_added: 1, lines_removed: 0 });
    const sql: string[] = [];
    const first = storage.first.bind(storage), batch = storage.batch.bind(storage), query = storage.query.bind(storage);
    storage.first = (q, p) => { sql.push(q); return first(q, p); };
    storage.batch = statements => { sql.push(...statements.map(s => s.sql)); return batch(statements); };
    storage.query = (q, p) => { sql.push(q); return query(q, p); };
    const head = await app.request("/api/v1/" + path, { method: "HEAD", headers });
    expect(head.status).toBe(200);
    expect(head.headers.get("X-Current-Version")).toBe("3");
    const etag = head.headers.get("ETag")!;
    expect((await app.request("/api/v1/" + path, { method: "HEAD", headers: { ...headers, "If-None-Match": etag } })).status).toBe(304);
    const bodies = () => sql.filter(q => /FROM (memos|memo_snapshots)\b/i.test(q) && /\bcontent\b|SELECT \*/i.test(q));
    expect(bodies()).toEqual([]);
    expect((await app.request("/api/v1/" + path, { headers })).headers.get("ETag")).toBe(etag);
    sql.length = 0;
    const { items } = await request(path + "/history");
    expect(bodies()).toEqual([]);
    expect(items[1]).toMatchObject({ title: "Title", content_bytes: 9 });
    await storage.execute("UPDATE memo_snapshots SET title=NULL, content_bytes=NULL, lines_added=NULL, lines_removed=NULL");
    expect((await request(path + "/history?fields=meta")).items).toEqual(items);
    expect(bodies().length).toBeGreaterThan(0);
    expect(sql.some(q => q.startsWith("UPDATE memo_snapshots"))).toBe(true);
    sql.length = 0;
    expect((await request(path + "/history")).items).toEqual(items);
    expect(bodies()).toEqual([]);
    expect((await request(path + "/history?fields=full")).items[1].content).toBe("# Title\nA");
    expect((await request(path + "/history?diff=1..current")).to_bytes).toBe(9);
    expect(items.map((row: { change_summary: unknown }) => row.change_summary)).toEqual([
      { lines_added: 1, lines_removed: 2 }, { lines_added: 1, lines_removed: 0 },
    ]);
    for (const row of items) expect(row).not.toHaveProperty("content");
    expect((await request(path + "/history?version=1")).item.content).toBe("# Title\nA");
  } finally { storage.close(); }
});
