import { D1StorageAdapter } from "../src/storage/d1-adapter.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished, vi } from "vitest";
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
  return { page, request, storage };
}

const locked = new Error("D1_ERROR: database is locked");

function fake(failures: number, error = locked) {
  const run = vi.fn(async () => {
    if (failures-- > 0) throw error;
    return { results: [1], value: 1 };
  });
  const db = { prepare: () => ({ bind: () => ({ all: run, first: run, run }) }), batch: run };
  return { adapter: new D1StorageAdapter(db as unknown as D1Database), run };
}

it.each(["query", "first"] as const)("%s retries only transient reads, up to three attempts", async method => {
  const ok = fake(2);
  expect(await ok.adapter[method]("SELECT 1")).toEqual(method === "query" ? [1] : { results: [1], value: 1 });
  expect(ok.run).toHaveBeenCalledTimes(3);
  for (const [error, attempts] of [[locked, 3], [new Error("D1_ERROR: syntax error"), 1]] as const) {
    const bad = fake(5, error);
    await expect(bad.adapter[method]("SELECT 1")).rejects.toBe(error);
    expect(bad.run).toHaveBeenCalledTimes(attempts);
  }
});

it("does not retry ambiguous writes", async () => {
  const { adapter, run } = fake(5);
  await expect(adapter.execute("UPDATE t SET n=1")).rejects.toBe(locked);
  await expect(adapter.batch([{ sql: "DELETE FROM t" }])).rejects.toBe(locked);
  expect(run).toHaveBeenCalledTimes(2);
});

it.each(["GET", "DELETE"])("%s maps storage failures after authentication", async method => {
  const { page, request, storage } = await setup();
  const path = method === "GET" ? "/query?limit=40" : page + "?soft=1";
  const batch = storage.batch.bind(storage);
  let attempts = 0;
  let failure = locked;
  storage.batch = async statements => {
    if (statements.some(s => /\bmemos\b/i.test(s.sql))) {
      attempts++;
      throw failure;
    }
    return batch(statements);
  };
  const plain = await request(path, method);
  expect(attempts).toBe(method === "GET" ? 3 : 1);
  expect(plain.status).toBe(503);
  expect(plain.headers.get("Retry-After")).toBe("2");
  expect(await plain.text()).toBe("ERR|storage_unavailable");
  const json = await request(path + "&format=json", method);
  expect(json.status).toBe(503);
  expect(await json.json()).toEqual({ ok: false, error: "ERR|storage_unavailable" });
  failure = new Error("syntax error");
  const bad = await request(path, method);
  expect(bad.status).toBe(500);
  expect(await bad.json()).toEqual({ ok: false, error: "ERR|internal_error" });
});
