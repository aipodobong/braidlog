import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import type { SqlParam } from "../src/storage/adapter.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { ensureBlogColumns, ensureOpsSchema } from "../src/storage/schema.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

class TestStorage extends NodeSqliteAdapter {
  fail = "";
  postReads = 0;
  override async first<T>(sql: string, params?: SqlParam[]) {
    if (this.fail && sql.includes(this.fail)) throw new Error("simulated read failure");
    return super.first<T>(sql, params);
  }
  override async query<T>(sql: string, params?: SqlParam[]) {
    if (sql.includes("FROM public_posts WHERE memo_id IN")) this.postReads++;
    if (this.fail && sql.includes(this.fail)) throw new Error("simulated read failure");
    return super.query<T>(sql, params);
  }
}

function setup() {
  const storage = new TestStorage(":memory:", initSql);
  onTestFinished(() => storage.close());
  const admin = randomUUID();
  const app = createBraidlogApp({
    storage, buildSha: "qa-visibility", humanActors: "author",
    bootstrapTokens: { [admin]: { agentId: "owner", role: "admin" } },
  });
  async function request(path: string, body?: object, method = body ? "POST" : "GET", token: string = admin) {
    return app.request("/api/v1" + path, {
      method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  async function json(...args: Parameters<typeof request>) {
    const response = await request(...args);
    expect(response.ok, args[0]).toBe(true);
    return response.json() as Promise<any>;
  }
  async function humanToken(): Promise<string> {
    const login = { username: "author", password: randomUUID() };
    await json("/auth/users", { ...login, agent_id: "author", role: "admin" });
    return (await json("/auth/login", login)).token;
  }
  const create = async (title = "Visibility") => (await json("/ingest", { content: `# ${title}\n\nVisibility example body.` })).id as string;
  const list = async (filter = "") => (await json("/query?" + filter)).items;
  const publish = async (id: string, human: string) =>
    (await json("/public-posts/publish", { memo_id: id, slug: "visibility" }, "POST", human)).id as string;
  return { storage, request, json, create, list, humanToken, publish };
}

it("keeps link sharing separate from blog publication and handles invalid filters", async () => {
  const { create, json, list, request, storage } = setup();
  const id = await create();
  expect((await list())[0]).toMatchObject({
    shared: false, share_state: "private",
    visibility: { link: "none", blog: "none", published_version: null, current_version: 1, modified: false },
  });
  await json(`/pages/${id}/share`, {});
  await create("Private");
  storage.postReads = 0;
  expect(await list()).toHaveLength(2);
  expect(storage.postReads).toBe(1);
  for (const filter of ["visibility=public", "visibility=link", "shared=1"]) {
    expect(await list(filter)).toMatchObject([{ id, shared: true, visibility: { link: "live", blog: "none" } }]);
  }
  expect(await list("visibility=blog")).toEqual([]);
  const bad = await request("/query?visibility=foo");
  expect(bad.status).toBe(400);
  expect(await bad.text()).toContain("ERR|invalid_visibility");
  storage.fail = "FROM public_posts";
  expect((await list("shared=1"))[0]).toMatchObject({ shared: true, visibility: { link: "live", blog: "unknown" } });
});

it("tracks the published snapshot across edits, revival, scheduling and cancellation", async () => {
  const { create, list, json, storage, humanToken, publish } = setup();
  const id = await create();
  const human = await humanToken();
  const post = await publish(id, human);
  const visibility = { link: "none", blog: "published", published_version: 1, current_version: 1, modified: false };
  for (const filter of ["public", "blog"]) {
    expect(await list("visibility=" + filter)).toMatchObject([{ id, shared: false, visibility }]);
  }
  expect(await list("shared=1")).toEqual([]);
  expect(await list("visibility=link")).toEqual([]);
  for (const filter of ["link", "blog"]) {
    const rpc = await json("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "query_notes", arguments: { q: "Visibility", visibility: filter } } });
    expect(JSON.parse(rpc.result.content[0].text).items).toHaveLength(filter === "blog" ? 1 : 0);
  }
  await json(`/pages/${id}`, { expected_version: 1, content_md: "# Visibility\n\nUpdated example body." }, "PUT");
  const edited = { ...visibility, current_version: 2, modified: true };
  expect((await list())[0].visibility).toEqual(edited);
  expect((await json(`/pages/${id}/share`)).visibility).toEqual(edited);
  await storage.execute("UPDATE public_posts SET status = 'deleted' WHERE id = ?", [post]);
  expect(await publish(id, human)).toBe(post);
  expect((await list())[0].visibility).toEqual({ ...edited, modified: false, published_version: 2 });
  await json(`/public-posts/${post}/schedule`, { at: new Date(Date.now() + 3600000).toISOString() }, "POST", human);
  expect(await list("visibility=scheduled")).toMatchObject([{ id, visibility: { blog: "scheduled", modified: false } }]);
  expect(await list("visibility=public")).toEqual([]);
  expect(await list("visibility=blog")).toEqual([]);
  await json(`/pages/${id}/share`, {});
  expect(await list("visibility=public")).toMatchObject([{ id, visibility: { link: "live", blog: "scheduled" } }]);
  await storage.execute("UPDATE public_posts SET schedule_status = 'canceled' WHERE id = ?", [post]);
  expect(await list("visibility=scheduled")).toEqual([]);
  expect((await list())[0].visibility.blog).toBe("none");
});

it("upgrades legacy posts and still reports the blog when the share read fails", async () => {
  const { storage, create, list, publish, humanToken } = setup();
  const id = await create();
  await publish(id, await humanToken());
  // The legacy schema predates the triggers that reference published_version.
  for (const action of ["insert", "update", "delete"]) await storage.execute("DROP TRIGGER refs_post_" + action);
  await storage.execute("ALTER TABLE public_posts DROP COLUMN published_version");
  await ensureBlogColumns(storage);
  await ensureOpsSchema(storage);
  await storage.execute("UPDATE public_posts SET published_version = NULL, last_synced_at = '2020-01-01T00:00:00Z'");
  await storage.execute("UPDATE memos SET updated_at = '2021-01-01T00:00:00Z' WHERE id = ?", [id]);
  storage.fail = "FROM public_shares";
  expect(await list()).toMatchObject([{ id, shared: null, share_state: "unknown",
    visibility: { link: "unknown", blog: "published", published_version: null, modified: true } }]);
});

it.each(["links", "posts", "expired", "none"])("keeps independent visibility across REST, MCP and TOON for %s", async mode => {
  const { create, list, storage, json, request, humanToken, publish } = setup();
  const id = await create();
  const page = "/pages/" + id;
  if (mode !== "none") await json(page + "/share", {});
  await publish(id, await humanToken());
  if (mode === "expired") await storage.execute("UPDATE public_shares SET expires_at = '2000-01-01T00:00:00Z'");
  storage.fail = mode === "links" ? "FROM public_shares" : mode === "posts" ? "FROM public_posts" : "";
  const link = mode === "links" ? "unknown" : mode === "posts" ? "live" : mode;
  const blog = mode === "posts" ? "unknown" : "published";
  const shared = link === "unknown" ? null : link === "live";
  const share_state = shared === null ? "unknown" : shared ? "public" : "private";
  const expected = { shared, share_state, visibility: { link, blog, modified: false } };
  expect(await list()).toMatchObject([expected]);
  expect(await json(page + "?with_share=1")).toMatchObject(expected);
  for (const view of ["status", "meta"]) {
    expect(await json(page + "?view=" + view)).toMatchObject(expected);
    const toon = await (await request(page + "?view=" + view + "&format=toon")).text();
    expect(toon).toContain(`|share_state=${share_state}|link=${link}|blog=${blog}|`);
    const rpc = await json("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "read_note", arguments: { id, view } } });
    expect(JSON.parse(rpc.result.content[0].text)).toMatchObject(expected);
  }
  if (mode === "links") {
    const response = await request(page + "/share");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ shared: null, share_state: "unknown", visibility: null });
  } else expect(await json(page + "/share")).toMatchObject(expected);
});
