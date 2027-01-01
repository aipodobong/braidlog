import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, onTestFinished } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

export async function setupNote() {
  const sql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
  const storage = new NodeSqliteAdapter(":memory:", sql);
  onTestFinished(() => storage.close());
  const credential = randomUUID();
  const app = createBraidlogApp({
    storage, buildSha: "qa-perf",
    bootstrapTokens: { [credential]: { agentId: "owner", role: "admin" } },
  });
  function request(path: string, body?: object, etag?: string) {
    return app.request("/api/v1" + path, {
      method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: {
        Authorization: `Bearer ${credential}`, "Content-Type": "application/json",
        ...(etag && { "If-None-Match": etag }),
      },
    });
  }
  const created = await request("/ingest", { content: "# TimingTitle\n\n" + "TimingBody ".repeat(100) });
  expect(created.ok).toBe(true);
  const { id } = await created.json() as { id: string };
  return { app, storage, request, id, page: "/pages/" + id };
}
