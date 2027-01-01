import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { changeFeed } from "../src/lib/change-feed.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const init = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
let storage: NodeSqliteAdapter;
afterEach(() => {
  vi.restoreAllMocks();
  storage.close();
});

async function setup() {
  storage = new NodeSqliteAdapter(":memory:", init);
  const key = crypto.randomUUID();
  const app = createBraidlogApp({ storage, bootstrapTokens: { [key]: { agentId: "writer", role: "write" } } });
  const request = (path: string, method: string, body: unknown) => app.request("/api/v1/" + path, {
    method, headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  async function seed(content: string) {
    const response = await request("ingest", "POST", { content });
    expect(response.status).toBe(201);
    return (await response.json() as { id: string }).id;
  }
  const id = await seed("# Original");
  const path = "pages/" + id;
  const patch = (data: object) => request(path, "PATCH", data);
  const rpc = async (data: object, name = "organize_note") => {
    const response = await request("mcp", "POST", {
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { id, ...data } },
    });
    expect(response.status).toBe(200);
    return response.json() as Promise<{
      result?: { content: { text: string }[] };
      error?: { code: number; message: string; data: string };
    }>;
  };
  const events = vi.spyOn(changeFeed, "publish");
  const batch = storage.batch.bind(storage);
  let before: (() => Promise<void>) | undefined;
  let writes = 0;
  storage.batch = async statements => {
    if (!/^UPDATE memos\s+SET/i.test(statements[0]?.sql)) return batch(statements);
    writes++;
    // Pause the loser after its read. Commit the winner before resuming the stale UPDATE.
    const run = before;
    before = undefined;
    await run?.();
    const results = await batch(statements);
    results[0] = { changes: 0 };
    return results;
  };
  const race = (winner: () => Promise<void>) => { before = winner; };
  const current = () => storage.first("SELECT version, mutation_id, tags_json, superseded_by FROM memos WHERE id = ?", [id]);
  async function checkWinner(mutationId?: string) {
    expect(writes).toBe(2);
    expect(await current()).toMatchObject({ version: 2, mutation_id: mutationId ?? expect.any(String) });
    expect(events.mock.calls.filter(([event]) => event.memo_id === id)).toHaveLength(1);
    expect(await storage.query("SELECT version FROM memo_snapshots WHERE memo_id = ?", [id])).toEqual([{ version: 1 }]);
  }
  return { id, patch, path, request, seed, rpc, current, race, checkWinner, writes: () => writes };
}

async function conflict(response: Response) {
  expect(response.status).toBe(409);
  expect(response.headers.get("X-Current-Version")).toBe("2");
  expect(await response.text()).toBe("ERR|version_conflict");
}

it.each(["tags", "superseded_by", "same tags", "reused ID"])("PATCH confirms only the winner for %s", async kind => {
  const t = await setup();
  const pointer = kind === "superseded_by";
  const winner = pointer ? { superseded_by: await t.seed("# First") } : { tags: ["alpha"] };
  const loser = pointer ? { superseded_by: await t.seed("# Second") } : { tags: [kind === "tags" ? "beta" : "alpha"] };
  const extra = kind === "reused ID" ? { mutation_id: "reused" } : {};
  let mutationId = "";
  t.race(async () => {
    const res = await t.patch({ ...winner, ...extra });
    expect(res.status).toBe(200);
    const body = await res.json() as { mutation_id: string };
    mutationId = body.mutation_id;
    expect(mutationId).toBeTruthy();
    expect(body).toMatchObject({ ...winner, ...extra });
  });
  await conflict(await t.patch({ ...loser, ...extra }));
  await t.checkWinner(mutationId);
});

it.each(["mcp", "rest"])("MCP loses to %s with identical tags", async via => {
  const t = await setup();
  const data = { tags: ["alpha"], mutation_id: "winner" };
  t.race(async () => {
    const body = via === "mcp" ? JSON.parse((await t.rpc(data)).result!.content[0].text) : await (await t.patch(data)).json();
    expect(body).toMatchObject({ ok: true, version: 2, ...data });
  });
  // organize_note historically passes an already prefixed error to rpcError.
  expect((await t.rpc({ tags: data.tags })).error).toMatchObject({
    code: -32009, message: "Version conflict", data: "ERR|ERR|version_conflict",
  });
  await t.checkWinner("winner");
});

it.each(["PUT", "pin", "archive", "append", "update_note"])("%s rejects a second identical write", async kind => {
  const t = await setup();
  const data = { expected_version: 1, content: "# Updated" };
  if (kind === "update_note") {
    t.race(async () => { expect((await t.rpc(data, kind)).result).toBeTruthy(); });
    expect((await t.rpc(data, kind)).error?.code).toBe(-32009);
  } else {
    const send = () => kind === "PUT" ? t.request(t.path, "PUT", data)
      : t.request(t.path + "/" + kind, "POST", kind === "append" ? { expected_version: 1, content_md: "more" } : {});
    t.race(async () => { expect((await send()).status).toBe(200); });
    await conflict(await send());
  }
  await t.checkWinner();
});

it("PUT returns the supplied ID and rejects a different ID on read-back", async () => {
  const t = await setup();
  const data = { expected_version: 1, content_md: "# Updated", mutation_id: "client-write" };
  const res = await t.request(t.path, "PUT", data);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ mutation_id: data.mutation_id });
  expect(await t.current()).toMatchObject({ mutation_id: data.mutation_id });
  const batch = storage.batch.bind(storage);
  storage.batch = async statements => {
    const results = await batch(statements);
    if (statements[0].sql.startsWith("UPDATE memos SET content")) {
      await storage.execute("UPDATE memos SET mutation_id = ? WHERE id = ?", ["other", t.id]);
    }
    return results;
  };
  const next = await t.request(t.path, "PUT", { ...data, expected_version: 2 });
  expect(next.status).toBe(409);
  expect(next.headers.get("X-Current-Version")).toBe("3");
});

it("rejects stale explicit versions and invalid IDs before either route writes", async () => {
  const t = await setup();
  const stale = { pinned: true, expected_version: 2 };
  const res = await t.patch(stale);
  expect(res.status).toBe(409);
  expect(res.headers.get("X-Current-Version")).toBe("1");
  expect((await t.rpc(stale)).error).toMatchObject({
    code: -32009, message: "Version conflict", data: "ERR|ERR|version_conflict current_version=1",
  });
  for (const mutation_id of [null, 1, "", " ", "a\nb", "a\u007f", "a".repeat(129)]) {
    const data = { pinned: true, mutation_id };
    expect((await t.patch(data)).status).toBe(400);
    expect((await t.rpc(data)).error?.code).toBe(-32602);
  }
  expect(t.writes()).toBe(0);
  expect(await t.current()).toMatchObject({ version: 1, mutation_id: null });
});

it.each([
  ["tags_json", ' [ "alpha", "beta" ] ', 200],
  ["tags_json", '["beta","alpha"]', 409],
  ["tags_json", "invalid", 409],
  ["superseded_by", "other", 409],
  ["mutation_id", "other", 409],
] as const)("read-back checks %s = %s independently", async (column, value, status) => {
  const t = await setup();
  const batch = storage.batch.bind(storage);
  storage.batch = async statements => {
    const results = await batch(statements);
    if (statements[0].sql.startsWith("UPDATE memos SET folder")) {
      await storage.execute(`UPDATE memos SET ${column} = ? WHERE id = ?`, [value, t.id]);
    }
    return results;
  };
  expect((await t.patch({ tags: ["alpha", "beta"] })).status).toBe(status);
});
