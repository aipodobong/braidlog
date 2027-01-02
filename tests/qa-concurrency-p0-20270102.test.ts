import { afterEach, expect, it, vi } from "vitest";
import { changeFeed } from "../src/lib/change-feed.js";
import { bearer, setup } from "./attachment-fixture.js";

afterEach(() => { vi.restoreAllMocks(); });

async function fixture() {
  const ctx = await setup();
  const { app, storage, admin } = ctx;
  const content = "# Garden\n\nClean body";
  const id = await ctx.note("Clean body");
  const path = "/pages/" + id;
  const request = async (suffix: string, method = "GET", body?: object, actor: string = admin) =>
    app.request("/api/v1" + suffix, { method, headers: { ...bearer(actor), "Content-Type": "application/json" },
      body: JSON.stringify(body) });
  const rpc = async (name: string, args: object, actor: string = admin) => {
    const res = await request("/mcp", "POST", {
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
    }, actor);
    const data = await res.json() as { error?: { code: number }; result: { content: { text: string }[] } };
    return data.error ?? JSON.parse(data.result.content[0].text);
  };
  const events = vi.spyOn(changeFeed, "publish");
  const batch = storage.batch.bind(storage);
  let before: (() => Promise<void>) | undefined;
  storage.batch = async statements => {
    if (!/^UPDATE memos\s+SET/i.test(statements[0]?.sql)) return batch(statements);
    const run = before;
    before = undefined;
    await run?.();
    const results = await batch(statements);
    results[0] = { changes: 0 };
    return results;
  };
  return { ...ctx, request, rpc, id, path, content, events,
    race: (fn: () => Promise<void>) => { before = fn; },
    changes: () => events.mock.calls.filter(([e]) => e.memo_id === id),
    history: () => storage.query("SELECT version, reason FROM memo_snapshots WHERE memo_id = ? ORDER BY version", [id]),
  };
}

it.each(["PUT", "MCP", "pin", "trash", "restore"])("only one %s wins even with zero reported changes", async kind => {
  const t = await fixture();
  const { path, id, request, rpc } = t;
  if (kind === "restore") await t.api(path, {}, "DELETE");
  t.events.mockClear();
  const run = async () => {
    const edit = { id, expected_version: 1, content: "# Changed" };
    if (kind === "MCP") {
      const result = await rpc("update_note", edit);
      return result.code === -32009 ? 409 : result.version === 2 ? 200 : 500;
    }
    if (kind === "PUT") return (await request(path, "PUT", edit)).status;
    if (kind === "trash") return (await request(path, "DELETE")).status;
    return (await request(path + "/" + kind, "POST")).status;
  };
  t.race(async () => { expect(await run()).toBe(200); });
  expect(await run()).toBe(409);
  expect(t.changes()).toHaveLength(1);
  expect(await t.history()).toHaveLength(kind === "restore" ? 2 : 1);
});

it.each(["REST", "MCP"])("%s dedup publishes only the actual tag change", async kind => {
  const t = await fixture();
  const body = { content: t.content, tags: ["extra"] };
  const ingest = async () => kind === "REST" ? (await t.request("/ingest", "POST", body)).json() : t.rpc("ingest_note", body);
  const etag = async () => (await t.request("/query")).headers.get("etag");
  const old = await etag();
  const row = async () => t.storage.first<{ updated_at: string }>("SELECT updated_at FROM memos");
  const before = await row();
  expect(await ingest()).toMatchObject({ version: 2, tags_applied: 1, dedup: 1 });
  expect((await row())!.updated_at > before!.updated_at).toBe(true);
  expect(await etag()).not.toBe(old);
  expect(await (await t.request(t.path + "?since_version=1")).json()).toMatchObject({ version: 2, mode: "diff" });
  expect(await ingest()).toMatchObject({ version: 2, dedup: 1 });
  expect(await t.history()).toEqual([{ version: 1, reason: "organize" }]);
  expect(t.changes()).toHaveLength(1);
});

it.each(["REST", "MCP", "import"])("%s restore keeps both publication channels closed", async kind => {
  const t = await fixture();
  const { token } = await t.api(t.path + "/share", {});
  await t.publish(t.id);
  await t.api(t.path, {}, "DELETE");
  await t.storage.execute("UPDATE public_shares SET suspended_at = NULL");
  t.events.mockClear();
  const body = { content: t.content, tags: ["extra"] };
  if (kind === "import") {
    expect(await t.api("/import", { files: [{ path: "Garden.md", content: t.content }] })).toMatchObject({ restored: 1 });
  } else {
    const result = kind === "REST" ? await t.api("/ingest", body) : await t.rpc("ingest_note", body);
    expect(result).toMatchObject({ restored: 1, tags_applied: 1, version: 3 });
  }
  expect(await t.storage.first("SELECT status, version FROM memos")).toEqual({ status: "normal", version: 3 });
  expect(await t.storage.first("SELECT suspended_at FROM public_shares")).toEqual({ suspended_at: expect.any(String) });
  expect(await t.storage.first("SELECT status FROM public_posts")).toEqual({ status: "deleted" });
  for (const url of ["/api/v1/public/pages/" + token, "/p/garden"]) expect((await t.app.request(url)).status).toBe(404);
  expect(await t.history()).toEqual([{ version: 1, reason: "delete" }, { version: 2, reason: "restore" }]);
  expect(t.changes()).toHaveLength(1);
});

it("serializes comment patches and deletes without advancing the memo", async () => {
  const t = await fixture();
  await t.api(t.path + "/comments", { content: "first" });
  const row = await t.storage.first<{ id: string; updated_at: string }>("SELECT id, updated_at FROM comments");
  const path = "/comments/" + row!.id;
  const edit = (expected_updated_at: string) => t.request(path, "PATCH", { content: "edit", expected_updated_at });
  expect((await edit("stale")).status).toBe(409);
  t.events.mockClear();
  const race = async (run: () => Promise<Response>) => (await Promise.all([run(), run()])).map(r => r.status).sort();
  expect(await race(() => edit(row!.updated_at))).toEqual([200, 409]);
  expect([[200, 404], [200, 409]]).toContainEqual(await race(() => t.request(path, "DELETE")));
  expect(t.changes()).toHaveLength(2);
  expect(await t.storage.first("SELECT version FROM memos")).toEqual({ version: 1 });
});

it.each(["PUT", "PATCH", "trash", "restore", "pin", "reindex", "MCP"])("rechecks an agent lock at %s commit time", async kind => {
  const t = await fixture();
  if (kind === "restore") await t.api(t.path, {}, "DELETE");
  if (kind === "reindex") await t.storage.execute("UPDATE memos SET title = 'outdated'");
  t.race(async () => { await t.storage.execute("UPDATE memos SET locked = 1"); });
  const edit = { expected_version: 1, content: "# Changed" };
  const run = async (actor: string) => {
    if (kind === "MCP") return t.rpc("update_note", { ...edit, id: t.id }, actor);
    if (kind === "PUT") return t.request(t.path, "PUT", edit, actor);
    if (kind === "PATCH") return t.request(t.path, "PATCH", { pinned: true }, actor);
    if (kind === "trash") return t.request(t.path, "DELETE", undefined, actor);
    return t.request(t.path + "/" + kind, "POST", {}, actor);
  };
  const blocked = await run(t.write);
  if (kind === "MCP") expect(blocked).toMatchObject({ code: -32003, data: "ERR|note_locked" });
  else {
    expect(blocked.status).toBe(423);
    expect(await blocked.json()).toMatchObject({ error: "ERR|note_locked" });
  }
  const allowed = await run(t.admin);
  expect(kind === "MCP" ? allowed.version : allowed.status).toBe(kind === "MCP" ? 2 : 200);
});

it("a stale republish request cannot reopen a privately restored note", async () => {
  const t = await fixture();
  await t.api(t.path + "/share", {});
  const human = await t.publish(t.id);
  await t.api(t.path, {}, "DELETE");
  t.events.mockClear();
  t.race(async () => { await t.api(t.path + "/restore", {}); });
  const res = await t.request(t.path + "/restore", "POST", { republish_blog: true, republish_link: true }, human);
  expect(res.status).toBe(409);
  expect(await t.storage.first("SELECT suspended_at FROM public_shares")).toEqual({ suspended_at: expect.any(String) });
  expect(await t.storage.first("SELECT status FROM public_posts")).toEqual({ status: "deleted" });
  expect(t.changes()).toHaveLength(1);
});

it("rolls back the other import items when another restore wins", async () => {
  const t = await fixture();
  await t.api(t.path, {}, "DELETE");
  t.events.mockClear();
  t.race(async () => { await t.api(t.path + "/restore", {}); });
  const res = await t.request("/import", "POST", { files: [
    { path: "Garden.md", content: t.content },
    { path: "Other.md", content: "# Other" },
  ] });
  expect(res.status).toBe(409);
  expect(await t.storage.query("SELECT id, version FROM memos")).toEqual([{ id: t.id, version: 3 }]);
  expect(t.changes()).toHaveLength(1);
});
