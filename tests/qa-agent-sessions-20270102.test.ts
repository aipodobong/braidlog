import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished, vi } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { changeFeed } from "../src/lib/change-feed.js";
import { HUMAN_TOKEN_PREFIX } from "../src/lib/human-auth.js";
import { sha256Hex } from "../src/lib/note-utils.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

function setup(vectorIds?: string[]) {
  const storage = new NodeSqliteAdapter(":memory:", readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  onTestFinished(() => storage.close());
  if (vectorIds) {
    try {
      storage.execRaw(readFileSync(new URL("../migrations/0002_fts5.sql", import.meta.url), "utf8"));
    } catch {
      // Node builds without FTS5 exercise the instr() fallback, as in api-gap-15.
    }
  }
  const write = randomUUID(), read = randomUUID(), other = randomUUID();
  const app = createBraidlogApp({ storage, buildSha: "qa",
    vector: vectorIds && {
      async upsert() {}, async delete() {},
      async search() { return vectorIds.map((id, i) => ({ id, score: 1 / (i + 1) })); },
    },
    bootstrapTokens: {
      [write]: { role: "write", agentId: "writer" }, [read]: { role: "read", agentId: "viewer" },
      [other]: { role: "write", agentId: "other" },
    },
  });
  const request = (path: string, method = "GET", body?: object, actor: string = write, headers = {}) =>
    app.request("/api/v1" + path, { method, body: JSON.stringify(body),
      headers: { Authorization: "Bearer " + actor, "Content-Type": "application/json", ...headers } });
  async function json(path: string, method = "GET", body?: object, actor?: string, headers = {}) {
    const res = await request(path, method, body, actor, headers);
    expect(res.ok, path).toBe(true);
    return JSON.parse(await res.text());
  }
  const seed = async (title: string) => (await json("/ingest", "POST", { content: "# " + title })).id as string;
  const put = (id: string, expected_version: number, title: string, session?: string) =>
    json("/pages/" + id, "PUT", { content_md: "# " + title, expected_version }, write, session ? { "X-Session-Id": session } : {});
  const rpc = (name: string, args: object, actor: string = read, headers = {}) =>
    json("/mcp", "POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, actor, headers);
  const call = async (name: string, args: object) => JSON.parse((await rpc(name, args)).result.content[0].text);
  return { app, storage, request, json, seed, put, write, read, other, rpc, call };
}

it("keeps retired reads available, tracks the first replacement and clears expiry independently", async () => {
  const { seed, json, call, rpc, write, request } = setup();
  const id = await seed("Old"), current = await seed("Latest"), path = "/pages/" + id;
  expect(await json(path)).toMatchObject({ validity_state: "active", expired_at: null, superseded_at: null });
  const past = "2020-01-01T00:00:00.000Z";
  const first = await json(path, "PATCH", { superseded_by: current, expired_at: past });
  expect(first).toMatchObject({ validity_state: "superseded", superseded_by_title: "Latest" });
  expect(Date.parse(first.superseded_at)).toBeTruthy();
  await json(path, "PATCH", { superseded_by: current });
  for (const view of ["summary", "meta", "status", "full"]) {
    const result = await json(path + "?view=" + view);
    expect(result).toMatchObject({ validity_state: "superseded", superseded_at: first.superseded_at,
      superseded_by: current, superseded_by_title: "Latest", expired_at: past });
    expect(result.validity_hint).toContain(result.superseded_by_url);
    expect(result.validity_hint).toContain("Latest");
  }
  expect(await (await request(path + "?format=toon")).text()).toContain("|validity=superseded");
  expect(await call("read_note", { id })).toMatchObject({ validity_state: "superseded", validity_hint: expect.stringContaining("Latest") });
  await json(path, "PATCH", { superseded_by: null });
  expect(await json(path)).toMatchObject({ validity_state: "expired", superseded_at: null, validity_hint: expect.stringContaining(past) });
  for (const expired_at of ["2099-01-01T09:00:00+09:00", null]) {
    expect((await rpc("organize_note", { id, expired_at }, write, { "Mcp-Session-Id": "alias" })).result).toBeTruthy();
    expect((await json(path)).validity_state).toBe("active");
  }
  expect((await json("/sessions/alias/changes")).items[0].restorable).toBe(true);
  const invalid = await request(path, "PATCH", { expired_at: "2025-02-30T12:00:00Z" });
  expect(invalid.status).toBe(400);
  expect(await invalid.text()).toBe("ERR|invalid_expired_at");
  expect((await rpc("organize_note", { id, expired_at: 0 }, write)).error.code).toBe(-32602);
});

it("filters lists, search, MCP, packs and statistics independently of status and paging", async () => {
  const { seed, json, call, request } = setup();
  const a = await seed("Garden A"), b = await seed("Garden B"), c = await seed("Garden C");
  await json("/pages/" + a, "PATCH", { superseded_by: c, pinned: true });
  await json("/pages/" + b, "PATCH", { expired_at: "2021-01-01T00:00:00Z", status: "archived" });
  for (const q of ["", "&q=Garden", "&q=Garden&validity=active"]) {
    const active = await json("/query?status=all&limit=100" + q);
    expect(active).toMatchObject({ total: 1, retired_excluded: 2, limit_clamped: true, hint: expect.stringContaining("validity=all"), items: [{ id: c }] });
  }
  const page = await json("/query?status=all&validity=retired&limit=1");
  expect(page.total).toBe(2);
  expect((await json("/query?status=all&validity=retired&cursor=" + encodeURIComponent(page.next_cursor))).items[0].id).not.toBe(page.items[0].id);
  expect((await json("/query?validity=all&status=all")).total).toBe(3);
  expect((await request("/query?validity=unknown")).status).toBe(400);
  expect(await call("query_notes", { q: "Garden" })).toMatchObject({ total: 1, retired_excluded: 1 });
  expect((await call("query_notes", { q: "Garden", validity: "retired" })).items[0].id).toBe(a);
  expect(await call("get_summary", {})).toMatchObject({ notes: 1, archived: 0 });
  expect((await call("context_pack", { pinned: true })).notes).toEqual([]);
});

it("previews, restores the earliest bodies, publishes updates and undoes the undo", async () => {
  const { app, seed, json, put, read, storage, request, other, write } = setup();
  const a = await seed("A"), b = await seed("B");
  await put(a, 1, "A2", "s1");
  await put(b, 1, "B2", "s1");
  await put(a, 2, "A3", "s1");
  const path = "/sessions/s1/undo";
  const changes = await json("/sessions/s1/changes", "GET", undefined, read);
  expect(changes.actor).toBe("writer");
  expect(changes.items).toHaveLength(2);
  for (const row of changes.items) expect(row).toMatchObject({ restorable: true, pre_version: 1 });
  expect((await request(path, "POST", undefined, other)).status).toBe(403);
  expect((await request(path, "POST", undefined, read)).status).toBe(403);
  expect(await json(path + "?dry_run=1", "POST")).toMatchObject({ restored: 0, skipped: 0, dry_run: true });
  // An empty POST body (Content-Length: 0 on a deployed worker) is the same whole-session undo.
  const empty = await request(path + "?dry_run=1", "POST");
  expect(empty.status).toBe(200);
  expect(await empty.json()).toMatchObject({ restored: 0, skipped: 0, dry_run: true });
  const emptyBody = await app.request("/api/v1" + path + "?dry_run=1", { method: "POST", body: "",
    headers: { Authorization: "Bearer " + write, "Content-Type": "application/json" } });
  expect(emptyBody.status).toBe(200);
  expect((await json("/pages/" + a)).version).toBe(3);
  const events = vi.spyOn(changeFeed, "publish");
  onTestFinished(() => { events.mockRestore(); });
  const undo = await json(path, "POST");
  expect(undo).toMatchObject({ restored: 2, skipped: 0 });
  expect(events).toHaveBeenCalledWith(expect.objectContaining({ type: "note.updated", memo_id: a, version: 4 }));
  expect(await json("/pages/" + a)).toMatchObject({ content_md: "# A", version: 4 });
  expect(await json("/pages/" + b)).toMatchObject({ content_md: "# B", version: 3 });
  expect(await storage.query("SELECT actor, reason FROM memo_snapshots WHERE session_id = ?", [undo.undo_session_id]))
    .toEqual(Array(2).fill({ actor: "writer", reason: "undo" }));
  expect((await json("/sessions/" + undo.undo_session_id + "/undo", "POST")).restored).toBe(2);
  expect((await json("/pages/" + a)).content_md).toBe("# A3");
});

it("groups batch writes and skips intervening edits, locks and trash", async () => {
  const { seed, json, put, storage } = setup();
  const ids = await Promise.all(["A", "B", "C", "D"].map(seed));
  const batch = await json("/batch", "POST", { requests: ids.map(id => ({
    path: "/pages/" + id, method: "PUT", body: { content_md: "# Changed " + id, expected_version: 1 },
  })) });
  expect(batch.succeeded).toBe(4);
  const path = "/sessions/" + batch.session_id;
  expect((await json(path + "/changes")).items).toHaveLength(4);
  await put(ids[0], 2, "Outside");
  await storage.execute("UPDATE memos SET locked = 1 WHERE id = ?", [ids[2]]);
  await json("/pages/" + ids[3], "DELETE");
  const undo = await json(path + "/undo", "POST");
  expect(undo).toMatchObject({ restored: 1, skipped: 3 });
  for (const [index, error] of [[0, "version_conflict"], [2, "locked"], [3, "trashed"]] as const) {
    expect(undo.items).toContainEqual(expect.objectContaining({ memo_id: ids[index], error: "ERR|" + error }));
  }
  expect((await json("/pages/" + ids[1])).title).toBe("B");
});

it("uses mutation_id as fallback and allows a human to restore another actor's session", async () => {
  const { seed, json, put, storage, request } = setup();
  const id = await seed("Before");
  const { mutation_id } = await put(id, 1, "After", "bad header");
  expect((await json("/sessions/" + mutation_id + "/changes")).items[0].memo_id).toBe(id);
  expect((await request("/sessions/missing/changes")).status).toBe(404);
  const human = HUMAN_TOKEN_PREFIX + randomUUID(), now = new Date().toISOString();
  await storage.execute("INSERT INTO human_users(username, agent_id, iterations, salt, password_hash, created_at, updated_at) VALUES ('owner','owner',1,'','',?,?)", [now, now]);
  await storage.execute("INSERT INTO human_sessions(id, username, token_hash, created_at, expires_at) VALUES (?, 'owner', ?, ?, ?)",
    [randomUUID(), await sha256Hex(human), now, "2099-01-01T00:00:00Z"]);
  expect((await json("/sessions/" + mutation_id + "/undo", "POST", { memo_ids: [id] }, human)).restored).toBe(1);
});

it("derives role-specific discovery and instructions and rejects hidden writes", async () => {
  const { request, json, read, write, rpc } = setup();
  const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  const full = await request("/mcp", "POST", list, write);
  const lean = await request("/mcp", "POST", list, read, { "If-None-Match": full.headers.get("etag") });
  expect(lean.status).toBe(200);
  expect(lean.headers.get("etag")).not.toBe(full.headers.get("etag"));
  expect(lean.headers.get("vary")).toContain("Authorization");
  const tools: { name: string; annotations: { readOnlyHint: boolean } }[] = JSON.parse(await full.text()).result.tools;
  const reads = JSON.parse(await lean.text()).result.tools;
  expect(tools).toHaveLength(15);
  expect(reads).toHaveLength(6);
  expect(reads).toEqual(tools.filter(t => t.annotations.readOnlyHint));
  for (const actor of [read, write]) {
    const instructions = (await json("/mcp", "POST", { ...list, method: "initialize" }, actor)).result.instructions;
    for (const tool of tools) expect(instructions.includes(tool.name)).toBe(actor === write || tool.annotations.readOnlyHint);
  }
  for (const tool of tools.filter(t => !t.annotations.readOnlyHint)) expect((await rpc(tool.name, {})).error.code).toBe(-32003);
  expect((await rpc("get_summary", {})).result).toBeTruthy();
});

it("counts distinct retired matches across FTS and vector search before paging", async () => {
  const hits: string[] = [];
  const { seed, json } = setup(hits);
  const old = await seed("Orchid classic"), expired = await seed("Faded");
  const live = await seed("Orchid current"), related = await seed("Related");
  await json("/pages/" + old, "PATCH", { superseded_by: live });
  await json("/pages/" + expired, "PATCH", { expired_at: "2001-01-01T00:00:00Z" });
  hits.push(old, expired, related, live);
  const hybrid = await json("/query?q=Orchid");
  expect(hybrid).toMatchObject({ mode: "hybrid", total: 2, retired_excluded: 2 });
  expect(hybrid.items.map((row: { id: string }) => row.id).sort()).toEqual([related, live].sort());
  expect(await json("/query?q=botanical")).toMatchObject({ mode: "semantic", total: 2, retired_excluded: 2 });
});

it("refuses mixed owners and skips non-contiguous session history", async () => {
  const { seed, json, put, request, other } = setup();
  const id = await seed("One");
  await put(id, 1, "Two", "group");
  await put(id, 2, "Outside");
  await put(id, 3, "Four", "group");
  const path = "/sessions/group/undo";
  expect((await json(path, "POST")).items[0].error).toBe("ERR|version_conflict");
  await json("/pages/" + id, "PUT", { content_md: "# Five", expected_version: 4 }, other, { "X-Session-Id": "group" });
  const rejected = await request(path, "POST");
  expect(rejected.status).toBe(403);
  expect(await rejected.text()).toBe("ERR|session_forbidden");
});
