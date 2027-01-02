import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

async function setup() {
  const storage = new NodeSqliteAdapter(":memory:", readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  onTestFinished(() => storage.close());
  const credential = randomUUID();
  const app = createBraidlogApp({
    storage, buildSha: "qa", humanActors: "owner,alice",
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

it("prioritizes incremental reads across selectors and applies only the chosen fallback", async () => {
  const { request, page, call, storage, id } = await setup();
  for (const expected_version of [1, 2]) {
    const res = await request(page, "PUT", { expected_version, content_md: "# After\n\n## Part\n\n" + expected_version });
    expect(res.status).toBe(200);
  }
  const both = async (extra: Record<string, string>) => {
    const rest = await request(page + "?since_version=1&" + new URLSearchParams(extra));
    expect(rest.status).toBe(200);
    const result = await call("read_note", { since_version: 1, ...extra });
    const data = JSON.parse(result.result.content[0].text);
    const { content, ...common } = data;
    expect(content ? { ...common, content_md: content } : common).toEqual(await rest.json());
    return data;
  };
  for (const extra of [{}, { view: "status" }, { view: "outline" }, { section: "Part" }, { todos: "all" }]) {
    expect(await both(extra as Record<string, string>)).toMatchObject({ mode: "diff", version: 3, since_version: 1 });
  }
  await storage.execute("DELETE FROM memo_snapshots WHERE memo_id = ? AND version = 1", [id]);
  expect(await both({ fallback: "outline", view: "status" })).toMatchObject({
    mode: "outline", version: 3, diff_fallback: "snapshot_not_found",
  });
  expect(await both({ section: "missing" })).toMatchObject({
    content: "# After\n\n## Part\n\n2", diff_fallback: "snapshot_not_found",
  });
});

it("rejects invalid selectors with the same error code", async () => {
  const { request, page, call } = await setup();
  for (const [key, value] of [["view", "bad"], ...[0, -1, "abc", 1.25].map(v => ["since_version", v])] as const) {
    const res = await request(page + "?" + key + "=" + value);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("ERR|invalid_" + key);
    expect((await call("read_note", { [key]: value })).error).toMatchObject({ code: -32602, data: "ERR|invalid_" + key });
  }
});

it("fits mixed Markdown into the same UTF-8 budget, including TOON", async () => {
  const { request, page, call } = await setup();
  const content_md = "# 문서\n\n" + "| 표 | 값 |\n|---|---|\n| 한국어 | 🧶 |\n\n~~~js\n문서()\n~~~\n\n".repeat(250);
  expect((await request(page, "PUT", { expected_version: 1, content_md })).status).toBe(200);
  for (const format of ["json", "toon"]) {
    for (const max_bytes of [128, 512, 2048, 24000, 200000]) {
      const rest = await request(page + "?format=" + format + "&max_bytes=" + max_bytes);
      expect(rest.status).toBe(200);
      const wire = await rest.text();
      const mcp = (await call("read_note", { format, max_bytes })).result.content[0].text;
      for (const text of [wire, mcp]) expect(Buffer.byteLength(text)).toBeLessThanOrEqual(max_bytes);
      if (format === "json" && max_bytes >= 24000) {
        const { content, ...common } = JSON.parse(mcp);
        expect(content).toBe(JSON.parse(wire).content_md);
        expect({ ...common, content_md: content }).toEqual(JSON.parse(wire));
      } else expect(mcp).toBe(wire);
    }
  }
});

it("publishes matching tool names, read schemas and expiry options", async () => {
  const { request, rpc } = await setup();
  const { instructions } = (await rpc("initialize")).result;
  const { tools } = (await rpc("tools/list")).result;
  expect(tools).toHaveLength(15);
  expect(instructions.match(/Tools: ([^.]+)/)[1].split(", ").sort()).toEqual(tools.map((t: { name: string }) => t.name).sort());
  expect(instructions).toContain("📚 LLM 위키 인덱스");
  const props = tools.find((t: { name: string }) => t.name === "read_note").inputSchema.properties;
  expect(props.format.enum).toContain("toon");
  expect(props.include.enum).toContain("blocks");
  expect(props.max_bytes).toMatchObject({ minimum: 128, maximum: 200000 });
  const { paths } = JSON.parse(await (await request("/openapi.json")).text());
  const base = "/api/v1/pages/{id}";
  expect(paths[base].get.parameters.map((p: { name: string }) => p.name)).toEqual(
    expect.arrayContaining(["max_bytes", "fallback", "with_share", "fields", "format", "fold", "include"]));
  expect(paths[base + "/share"].post.requestBody.content["application/json"].schema.properties).toHaveProperty("expires_in_days");
  expect(paths[base + "/restore"].post.requestBody.content["application/json"].schema.properties).toHaveProperty("republish_link");
});

it("returns the same bounded share metadata before and after expiry over REST and MCP", async () => {
  const { request, page, call, storage } = await setup();
  expect((await request(page + "/share", "POST", {})).ok).toBe(true);
  for (const live of [true, false]) {
    const expires_at = new Date(live ? Date.now() + 60000 : 0).toISOString();
    await storage.execute("UPDATE public_shares SET expires_at=?", [expires_at]);
    const expected = { expires_at, shared: live, share_state: live ? "public" : "private", visibility: { link: live ? "live" : "expired" } };
    expect(await (await request("/query")).json()).toMatchObject({ items: [expected] });
    expect(await (await request("/query?format=toon")).text()).toContain(expires_at);
    for (const view of ["full", "meta", "status"]) {
      const rest = await (await request(page + "?with_share=1&max_bytes=1024&view=" + view)).text();
      const mcp = (await call("read_note", { view, with_share: true, max_bytes: 1024 })).result.content[0].text;
      for (const wire of [rest, mcp]) {
        expect(Buffer.byteLength(wire)).toBeLessThanOrEqual(1024);
        expect(JSON.parse(wire)).toMatchObject(expected);
      }
    }
  }
});
