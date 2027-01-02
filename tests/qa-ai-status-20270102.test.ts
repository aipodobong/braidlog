import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const content = "# Status\n\n- [ ] open\n- [x] done\n\n## Hidden heading\n" + "본문 ".repeat(200).trimEnd();
async function setup() {
  const storage = new NodeSqliteAdapter(":memory:", readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  onTestFinished(() => storage.close());
  const credential = randomUUID();
  const app = createBraidlogApp({
    storage, buildSha: "qa-status", humanActors: "owner",
    bootstrapTokens: { [credential]: { agentId: "owner", role: "admin" } },
  });
  const request = (path: string, method = "GET", body?: object, etag?: string) =>
    app.request("/api/v1" + path, {
      method, body: JSON.stringify(body),
      headers: { Authorization: "Bearer " + credential, "Content-Type": "application/json", ...(etag && { "If-None-Match": etag }) },
    });
  const created = await request("/ingest", "POST", { content });
  expect(created.status).toBe(201);
  const { id } = await created.json() as { id: string };
  const page = "/pages/" + id;
  const read = (view = "status", etag?: string) => request(page + "?view=" + view, "GET", undefined, etag);
  const share = (method = "POST") => request(page + "/share", method);
  async function mcp(view: string, max_bytes?: number) {
    const res = await request("/mcp", "POST", {
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_note", arguments: { id, view, max_bytes } },
    });
    const rpc = JSON.parse(await safeText(res));
    return rpc.error ?? JSON.parse(rpc.result.content[0].text);
  }
  return { storage, id, read, share, mcp };
}

async function safeText(res: Response) {
  const text = await res.text();
  expect(/shr_|\/p\/|\/blog\//.test(text)).toBe(false);
  return text;
}

it("returns only status fields without parsing or including the body", async () => {
  const { read, id } = await setup();
  const body = JSON.parse(await safeText(await read()));
  expect(body).toEqual({
    ok: true, mode: "status", id, title: "Status", version: 1, status: "normal", folder: "", pinned: false,
    tags: expect.any(Array), locked: false, updated_at: expect.any(String), last_actor: "owner", actor_kind: "human",
    content_bytes: Buffer.byteLength(content), superseded_by: null, superseded_by_title: null, superseded_by_url: null,
    validity_state: "active", expired_at: null, superseded_at: null, work: null, shared: false, share_state: "private",
    visibility: { link: "none", blog: "none", current_version: 1, published_version: null, modified: false },
  });
  expect(await (await read("status&include=all")).json()).toEqual(body);
});

it("revalidates link changes in status and meta without exposing URLs", async () => {
  const { read, share } = await setup();
  const before = await read();
  const meta = await read("meta");
  expect((await share()).ok).toBe(true);
  for (const [view, res] of [["status", before], ["meta", meta]] as const) {
    const after = await read(view, res.headers.get("etag")!);
    expect(after.status).toBe(200);
    const body = JSON.parse(await safeText(after));
    expect(body).toMatchObject({ shared: true, share_state: "public", visibility: { link: "live" } });
    expect(body).not.toHaveProperty("content_md");
    if (view === "meta") expect(body.counts).toMatchObject({ blocks: expect.any(Number), todos_open: 1, todos_done: 1 });
    const line = await safeText(await read(view + "&format=toon&with_share=1"));
    expect(line.split("\n")).toHaveLength(1);
    expect(line).toContain("|view=" + view + "|");
    expect(line.match(/\|shared=/g)).toHaveLength(1);
    expect(line).toContain("|shared=1|share_state=public|link=live|blog=none|pub_ver=|modified=0");
    if (view === "meta") expect(line).toContain("|todos_open=1|todos_done=1|");
  }
  expect((await share("DELETE")).ok).toBe(true);
  expect(await (await read()).json()).toMatchObject({ shared: false, share_state: "private", visibility: { link: "none" } });
});

it("uses distinct validators and respects projection and byte limits", async () => {
  const { id, read } = await setup();
  const res = await read();
  expect(res.status).toBe(200);
  const tag = res.headers.get("etag")!;
  expect((await read("status", tag)).status).toBe(304);
  for (const view of ["full", "meta"]) expect((await read(view)).headers.get("etag")).not.toBe(tag);
  expect(await (await read("status&fields=title,version")).json()).toEqual({ id, title: "Status", version: 1 });
  for (const format of ["json", "toon"]) {
    const text = await safeText(await read("status&max_bytes=128&format=" + format));
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(128);
    expect(text).toContain("truncated");
    expect(text).not.toContain("heading");
  }
});

it("matches REST status and core meta over MCP and validates limits and views", async () => {
  const { share, mcp, read } = await setup();
  expect((await share()).ok).toBe(true);
  const status = await (await read()).json();
  expect(await mcp("status")).toEqual(status);
  const { mode, ...core } = status as Record<string, unknown>;
  const { counts } = await (await read("meta")).json() as { counts: object };
  expect(await mcp("meta")).toMatchObject({ ...core, counts });
  const limited = await mcp("status", 128);
  expect(limited.truncated).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(limited))).toBeLessThanOrEqual(128);
  expect(await mcp("bogus")).toMatchObject({ code: -32602, data: "ERR|invalid_view" });
});

it("distinguishes unknown sharing from private and rejects trash", async () => {
  const { storage, read } = await setup();
  storage.execRaw("DROP TABLE public_shares");
  for (const view of ["status", "meta"]) {
    expect(await (await read(view)).json()).toMatchObject({ shared: null, share_state: "unknown", visibility: { link: "unknown", blog: "none" } });
    expect(await (await read(view + "&format=toon")).text()).toContain("|shared=|share_state=unknown|link=unknown|blog=none|");
  }
  storage.execRaw("UPDATE memos SET status = 'trashed'");
  const res = await read();
  expect(res.status).toBe(404);
  expect(await res.text()).toContain("page_trashed");
});
