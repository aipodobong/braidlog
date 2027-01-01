import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const sql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const paragraphs = (label: string) => "# 제목\n\n" + Array.from({ length: 30 },
  (_, i) => `- [ ] ${label} ${i} ${'한글🙂"'.repeat(50)}`).join("\n\n");
const current = paragraphs("after");

async function setup(before = paragraphs("before"), after = current) {
  const storage = new NodeSqliteAdapter(":memory:", sql);
  const auth = crypto.randomUUID();
  const app = createBraidlogApp({
    storage, buildSha: "incremental-test",
    bootstrapTokens: { [auth]: { agentId: "writer", role: "write" } },
  });
  const headers = { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" };
  const write = (path: string, body: unknown, method = "POST") =>
    app.request("/api/v1/" + path, { method, headers, body: JSON.stringify(body) });
  const seed = await write("ingest", { content: before });
  expect(seed.status).toBe(201);
  const { id } = await seed.json() as { id: string };
  expect((await write("pages/" + id, { expected_version: 1, content_md: after }, "PUT")).status).toBe(200);
  const get = (query: string, tag?: string) => app.request(`/api/v1/pages/${id}?${query}`, {
    headers: { ...headers, ...(tag && { "If-None-Match": tag }) },
  });
  const rest = async (query: string, max?: number) => {
    const response = await get(query);
    expect(response.status).toBe(200);
    const text = await response.text();
    if (max) expect(Buffer.byteLength(text)).toBeLessThanOrEqual(max);
    return text;
  };
  const call = async (args: Record<string, unknown>) => (await write("mcp", {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_note", arguments: { id, ...args } },
  })).json() as Promise<any>;
  const mcp = async (args: Record<string, unknown>) => {
    const rpc = await call(args);
    expect(rpc.error).toBeUndefined();
    const text = rpc.result.content[0].text;
    if (typeof args.max_bytes === "number") expect(Buffer.byteLength(text)).toBeLessThanOrEqual(args.max_bytes);
    return JSON.parse(text);
  };
  const clear = () => storage.execute("DELETE FROM memo_snapshots WHERE memo_id = ?", [id]);
  return { get, rest, call, mcp, clear };
}

it("shares snapshot, equal and ahead diffs including explicit ahead guidance", async () => {
  const { rest, mcp } = await setup();
  for (const since_version of [1, 2, 99]) {
    const diff = JSON.parse(await rest("since_version=" + since_version));
    expect(diff.mode).toBe("diff");
    expect(await mcp({ since_version })).toEqual(diff);
    if (since_version === 1) expect(diff.changed_blocks).toHaveLength(30);
    else expect(diff.changed_blocks).toEqual([]);
    if (since_version === 99) expect(diff).toMatchObject({ since_version_ahead: true, hint: expect.any(String) });
    else expect(diff.since_version_ahead).toBeUndefined();
  }
});

it("offers the same small outline on snapshot loss and preserves both full defaults", async () => {
  const { rest, mcp, clear } = await setup();
  await clear();
  const full = await rest("since_version=1");
  expect(JSON.parse(full)).toMatchObject({ content_md: current, diff_fallback: "snapshot_not_found" });
  expect(JSON.parse(await rest("since_version=1&fallback=full"))).toEqual(JSON.parse(full));
  expect(await mcp({ since_version: 1 })).toMatchObject({ content: current, diff_fallback: "snapshot_not_found" });
  const text = await rest("since_version=1&fallback=outline");
  expect(Buffer.byteLength(text)).toBeLessThan(Buffer.byteLength(full) / 10);
  const outline = JSON.parse(text);
  expect(outline).toMatchObject({
    version: 2, since_version: 1, mode: "outline", diff_fallback: "snapshot_not_found",
    headings: [{ block_id: "b0", level: 1, text: "제목" }], hint: expect.any(String),
  });
  for (const key of ["content", "content_md", "ignored_params"]) expect(outline).not.toHaveProperty(key);
  expect(await mcp({ since_version: 1, fallback: "outline" })).toEqual(outline);
  const toon = await rest("since_version=1&format=toon");
  expect(toon.split("\n")[0]).toContain("diff_fallback=snapshot_not_found");
  expect(toon.endsWith(current)).toBe(true);
  const small = JSON.parse(await rest("since_version=1&max_bytes=512", 512));
  expect(small).toMatchObject({ truncated: true, diff_fallback: "snapshot_not_found" });
  expect(await mcp({ since_version: 1, max_bytes: 512 })).toEqual(small);
});

it("places deleted ids immediately after the TOON header", async () => {
  const { rest } = await setup("# Keep\n\nFirst\n\nSecond", "# Keep");
  const lines = (await rest("since_version=1&format=toon")).split("\n");
  expect(lines[0]).toMatch(/^OK\|mode=diff\|/);
  expect(lines[1]).toBe("REMOVED|b1|b2");
  expect(await rest("since_version=2&format=toon")).not.toContain("REMOVED|");
});

it("fits whole changed blocks, preserving all ids and deletions in JSON and MCP", async () => {
  const { rest, mcp } = await setup();
  const all = JSON.parse(await rest("since_version=1"));
  const diff = JSON.parse(await rest("since_version=1&max_bytes=2048", 2048));
  expect(diff).toMatchObject({
    mode: "diff", truncated: true, changed_block_ids: all.changed_blocks.map((b: { id: string }) => b.id),
    removed_block_ids: all.removed_block_ids, hint: expect.any(String),
  });
  expect(diff.changed_blocks.length).toBeGreaterThan(0);
  expect(diff.changed_blocks).toEqual(all.changed_blocks.slice(0, diff.changed_blocks.length));
  expect(diff.omitted_changed_blocks).toBe(30 - diff.changed_blocks.length);
  expect(diff.omitted_changed_blocks).toBeGreaterThan(0);
  expect(await mcp({ since_version: 1, max_bytes: 2048 })).toEqual(diff);
  const toon = await rest("since_version=1&format=toon&max_bytes=1024", 1024);
  expect(toon).toMatch(/^OK\|mode=diff\|.*\|truncated=1\|omitted=\d+\nREMOVED\|/);
  expect(toon.split("\n")[1]).toBe("REMOVED|" + all.removed_block_ids.join("|"));
});

it("downgrades oversized full, projected and slice reads without cutting markdown", async () => {
  const { rest, mcp } = await setup();
  const summary = JSON.parse(await rest("max_bytes=1024", 1024));
  expect(summary).toMatchObject({
    truncated: true, max_bytes_exceeded: true, content_bytes: Buffer.byteLength(current), headings: expect.any(Array),
  });
  expect(summary).not.toHaveProperty("content_md");
  expect(await mcp({ max_bytes: 1024 })).toEqual(summary);
  for (const option of ["section=제목", "fields=content_md", "from=b1", "todos=all", "include=all"]) {
    expect(JSON.parse(await rest(option + "&max_bytes=1024", 1024))).toEqual(summary);
    expect(await rest(option + "&format=toon&max_bytes=1024", 1024)).toContain("max_bytes_exceeded=1");
  }
  expect(await mcp({ section: "제목", max_bytes: 1024 })).toEqual(summary);
  expect(JSON.parse(await rest("max_bytes=200000", 200000)).content_md).toBe(current);
});

it("bounds heading lists in both formats", async () => {
  const { rest, mcp, clear } = await setup("# Old", Array.from({ length: 40 }, (_, i) => `## Heading ${i} 한글🙂`).join("\n\n"));
  await clear();
  for (const query of ["view=outline", "since_version=1&fallback=outline"]) {
    const body = JSON.parse(await rest(query + "&max_bytes=512", 512));
    expect(body.headings_truncated).toBe(true);
    expect(body.total_headings).toBeGreaterThan(body.headings.length);
    expect(await rest(query + "&max_bytes=512&format=toon", 512)).toContain("headings_truncated=1");
  }
  expect(await mcp({ since_version: 1, fallback: "outline", max_bytes: 512 })).toEqual(
    JSON.parse(await rest("since_version=1&fallback=outline&max_bytes=512")));
});

it("rejects invalid options and limits smaller than required deletion metadata", async () => {
  const { get, call } = await setup();
  for (const [key, value] of [["fallback", "foo"], ...["abc", 10, 1.5, 200001, 128].map(v => ["max_bytes", v])] as const) {
    const response = await get(`since_version=1&${key}=${value}`);
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("ERR|invalid_" + key);
    expect((await call({ since_version: 1, [key]: value })).error).toMatchObject({ code: -32602, data: "ERR|invalid_" + key });
  }
});

it("varies conditional reads by fallback and byte limit", async () => {
  const { get } = await setup();
  const base = (await get("since_version=1")).headers.get("etag")!;
  for (const option of ["fallback=outline", "max_bytes=2048"]) {
    const query = "since_version=1&" + option;
    const response = await get(query, base);
    expect(response.status).toBe(200);
    const tag = response.headers.get("etag")!;
    expect(tag).not.toBe(base);
    expect((await get(query, tag)).status).toBe(304);
  }
});

it("honors the lower bound on compact reads and lookup errors", async () => {
  const { get, rest, mcp } = await setup("# Title", current);
  const tiny = JSON.parse(await rest("max_bytes=128", 128));
  expect(tiny.max_bytes_exceeded).toBe(true);
  expect(await mcp({ max_bytes: 128 })).toEqual(tiny);
  const compact = JSON.parse(await rest("since_version=1&max_bytes=192", 192));
  expect(compact).toMatchObject({ mode: "diff", truncated: true, changed_blocks: [], removed_block_ids: ["b0"] });
  for (const query of ["section=missing&format=json", "from=missing"]) {
    const response = await get(query + "&max_bytes=128");
    expect(response.status).toBe(query.startsWith("section") ? 404 : 400);
    expect(Buffer.byteLength(await response.text())).toBeLessThanOrEqual(128);
  }
});
