import { CloudflareVectorAdapter } from "../src/storage/d1-adapter.js";
import { runDerivedStep } from "../src/app/notes/after-write.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished, vi } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import type { VectorAdapter } from "../src/storage/adapter.js";

async function setup(vector?: VectorAdapter) {
  const storage = new NodeSqliteAdapter(":memory:", readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  onTestFinished(() => storage.close());
  const credential = randomUUID();
  const app = createBraidlogApp({
    storage, vector, buildSha: "qa", humanActors: "owner,alice",
    bootstrapTokens: { [credential]: { agentId: "owner", role: "admin" } },
  });
  const request = (path: string, method = "GET", body?: object) =>
    app.request("/api/v1" + path, {
      method, body: JSON.stringify(body),
      headers: { Authorization: "Bearer " + credential, "Content-Type": "application/json" },
    });
  const created = await request("/ingest", "POST", { content: "# Before" });
  expect(created.status).toBe(201);
  const { id } = await created.json() as { id: string };
  const page = "/pages/" + id;
  const rpc = async (method: string, params?: object) => JSON.parse(await (await request("/mcp", "POST", {
    jsonrpc: "2.0", id: 1, method, params,
  })).text());
  const call = (name: string, args: object) => rpc("tools/call", { name, arguments: { id, ...args } });
  return { storage, id, page, request, call, rpc };
}

const edit = {
  content: "# After\n\n@alice [[Target]] #body", expected_version: 1,
  tags: ["explicit"], mutation_id: "same-edit", edit_reason: "correct title",
};
function vectors() {
  return { upsert: vi.fn<VectorAdapter["upsert"]>(async () => {}), search: async () => [], delete: async () => {} };
}

it("commits the same note, snapshot, links, mentions and vector through REST and MCP", async () => {
  async function save(mcp: boolean) {
    const vector = vectors();
    const { request, page, call, id, storage } = await setup(vector);
    for (const content of ["# Target", "# Source\n\n[[After]]"]) {
      expect((await request("/ingest", "POST", { content })).status).toBe(201);
    }
    vector.upsert.mockClear();
    const result = mcp ? JSON.parse((await call("update_note", edit)).result.content[0].text)
      : await (await request(page, "PUT", edit)).json();
    expect(result).toMatchObject({ id, title: "After", version: 2, mutation_id: edit.mutation_id });
    const row = await storage.first("SELECT title, content, version, mutation_id, last_actor, tags_json, summary_l0, headings_json FROM memos WHERE id = ?", [id]);
    expect(row).toMatchObject({ title: "After", content: edit.content, version: 2, mutation_id: edit.mutation_id, last_actor: "owner" });
    const snapshots = await storage.query("SELECT version, content, actor, reason, edit_reason FROM memo_snapshots WHERE memo_id = ?", [id]);
    expect(snapshots).toEqual([{ version: 1, content: "# Before", actor: "owner", reason: "edit", edit_reason: edit.edit_reason }]);
    const mentions = await storage.query("SELECT target_actor FROM mentions WHERE memo_id = ?", [id]);
    expect(mentions).toEqual([{ target_actor: "alice" }]);
    const edges = await storage.query("SELECT s.title AS src, d.title AS dst FROM edges e JOIN memos s ON e.src_id=s.id JOIN memos d ON e.dst_id=d.id WHERE rel='wikilink' ORDER BY src");
    expect(edges).toEqual([{ src: "After", dst: "Target" }, { src: "Source", dst: "After" }]);
    expect(vector.upsert).toHaveBeenCalledExactlyOnceWith(id, "After\n" + edit.content, expect.objectContaining({ version: "2" }));
    return { row, snapshots, mentions, edges, vector: vector.upsert.mock.calls[0].slice(1) };
  }
  expect(await save(true)).toEqual(await save(false));
});

it("skips a delayed vector step after a newer save", async () => {
  const { request, page, storage, id } = await setup();
  expect((await request(page, "PUT", edit)).status).toBe(200);
  const upsert = vi.fn(async () => {});
  await runDerivedStep(storage, { id, version: 1, content: "# Before" }, "vector", upsert);
  expect(upsert).not.toHaveBeenCalled();
});

it("counts failures without recording provider text and resolves them on unchanged reindex", async () => {
  const vector = vectors();
  const { page, request, call, storage, id } = await setup(vector);
  const failure = new Error("provider detail");
  vector.upsert.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);
  expect((await call("update_note", edit)).result).toBeDefined();
  const failures = () => storage.query("SELECT version, step, attempts, error, resolved_at FROM derived_failures WHERE memo_id = ?", [id]);
  expect(await failures()).toEqual([{ version: 2, step: "vector", attempts: 1, error: "derived_step_failed", resolved_at: null }]);
  const retry = async () => expect((await request(page + "/reindex", "POST")).status).toBe(200);
  await retry();
  expect(await failures()).toMatchObject([{ attempts: 2, resolved_at: null }]);
  await retry();
  expect(await failures()).toMatchObject([{ attempts: 2, resolved_at: expect.any(String) }]);
  expect(vector.upsert).toHaveBeenLastCalledWith(id, expect.any(String), expect.objectContaining({ version: "2" }));
});

it.each([true, false])("allows exactly one winner with a reused mutation id (MCP first %s)", async first => {
  const { page, request, storage, call, id } = await setup();
  const rest = () => request(page + "?format=json", "PUT", edit);
  const mcp = () => call("update_note", edit);
  if (first) {
    expect((await mcp()).result).toBeDefined();
    const res = await rest();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ current_version: 2 });
  } else {
    expect((await rest()).status).toBe(200);
    expect((await mcp()).error).toMatchObject({ code: -32009, current_version: 2, next_action: expect.stringContaining("merge") });
  }
  expect(await storage.query("SELECT version FROM memo_snapshots WHERE memo_id = ?", [id])).toEqual([{ version: 1 }]);
});

it("checks again after embedding if a save overtakes the AI request", async () => {
  const { id, storage } = await setup();
  const upsert = vi.fn();
  const ai = { async run() {
    await storage.execute("UPDATE memos SET version = version + 1 WHERE id = ?", [id]);
    return { data: [[1, 2]] };
  } };
  const vector = new CloudflareVectorAdapter({ upsert } as unknown as VectorizeIndex, ai as unknown as Ai, undefined, storage);
  await vector.upsert(id, "old", { version: "1" });
  expect(upsert).not.toHaveBeenCalled();
});

it("handles a real interleaving after both surfaces read the same base version", async () => {
  const { storage, page, request, call, id } = await setup();
  const batch = storage.batch.bind(storage);
  let arrivals = 0;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  storage.batch = async statements => {
    if (statements[0]?.sql.startsWith("UPDATE memos SET content")) {
      if (++arrivals === 2) release();
      await barrier;
    }
    return batch(statements);
  };
  const [rest, mcp] = await Promise.all([request(page + "?format=json", "PUT", edit), call("update_note", edit)]);
  expect(arrivals).toBe(2);
  if (rest.status === 200) {
    expect(mcp.error).toMatchObject({ code: -32009, current_version: 2 });
  } else {
    expect(rest.status).toBe(409);
    expect(await rest.json()).toMatchObject({ current_version: 2 });
    expect(JSON.parse(mcp.result.content[0].text)).toMatchObject({ version: 2 });
  }
  expect(await storage.query("SELECT version FROM memo_snapshots WHERE memo_id = ?", [id])).toEqual([{ version: 1 }]);
});

it("finishes a delayed body tail across a pin and skips obsolete content", async () => {
  const vector = vectors();
  const { request, page, storage, id } = await setup(vector);
  await request("/ingest", "POST", { content: "# Target" });
  vector.upsert.mockClear();
  const first = storage.first.bind(storage);
  let delayed = true;
  storage.first = async (sql, params) => {
    if (delayed && sql.startsWith("SELECT version, status FROM memos") && params?.[1] === edit.content) {
      delayed = false;
      expect(await (await request(page + "/pin", "POST")).json()).toMatchObject({ version: 3 });
    }
    return first(sql, params);
  };
  expect((await request(page, "PUT", edit)).status).toBe(200);
  expect(await storage.query("SELECT target_actor FROM mentions WHERE memo_id=?", [id])).toEqual([{ target_actor: "alice" }]);
  expect(await storage.query("SELECT dst_id FROM edges WHERE src_id=? AND rel='wikilink'", [id])).toHaveLength(1);
  expect(vector.upsert).toHaveBeenCalledExactlyOnceWith(id, "After\n" + edit.content, expect.objectContaining({ version: "3" }));
  expect(await (await request(page + "/archive", "POST")).json()).toMatchObject({ version: 4 });
  expect(vector.upsert).toHaveBeenCalledTimes(1);
  await request(page, "PUT", { expected_version: 4, content: "# New" });
  expect(vector.upsert).toHaveBeenLastCalledWith(id, "New\n# New", expect.objectContaining({ version: "5" }));
  expect(await storage.query("SELECT target_actor FROM mentions WHERE memo_id=?", [id])).toEqual([]);
  expect(await storage.query("SELECT dst_id FROM edges WHERE src_id=? AND rel='wikilink'", [id])).toEqual([]);
});
