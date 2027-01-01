import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, onTestFinished } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { sha256Hex } from "../src/lib/note-utils.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
export const bearer = (token: string) => ({ Authorization: "Bearer " + token });

export async function setup() {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  onTestFinished(() => storage.close());
  const admin = randomUUID(), write = randomUUID(), read = randomUUID() + "+=";
  const app = createBraidlogApp({
    storage, humanActors: "author",
    bootstrapTokens: {
      [admin]: { agentId: "owner", role: "admin" },
      [write]: { agentId: "writer", role: "write" },
      [read]: { agentId: "reader", role: "read" },
    },
  });
  async function api(path: string, body: object, method = "POST", token: string = admin) {
    const res = await app.request("/api/v1" + path, {
      method, headers: { ...bearer(token), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(res.ok, path + " " + res.status).toBe(true);
    return res.json() as Promise<{ id: string; token: string }>;
  }
  async function upload() {
    const form = new FormData();
    form.set("file", new File([new Uint8Array([137, 80, 78, 71])], "photo.png", { type: "image/png" }));
    const res = await app.request("/api/v1/files", { method: "POST", headers: bearer(write), body: form });
    expect(res.status).toBe(201);
    const { url } = await res.json() as { url: string };
    const get = (headers?: Record<string, string>) => app.request(url, { headers });
    return { url, get, image: "![x](" + url + ")" };
  }
  const file = await upload();
  const note = async (body = file.image, folder = "") =>
    (await api("/ingest", { content: "# Garden\n\n" + body, folder })).id;
  async function scoped(folder: string, role = "read") {
    const token = randomUUID();
    await storage.execute(
      `INSERT INTO agent_tokens (id, agent_id, token_hash, role, created_at, allowed_folders)
       VALUES (?, ?, ?, ?, datetime('now'), ?)`,
      [randomUUID(), randomUUID(), await sha256Hex(token), role, JSON.stringify([folder])],
    );
    return bearer(token);
  }
  async function publish(memo_id: string) {
    const login = { username: "author", password: randomUUID() };
    await api("/auth/users", { ...login, agent_id: "author", role: "admin" });
    const { token } = await api("/auth/login", login);
    await api("/public-posts/publish", { memo_id, slug: "garden" }, "POST", token);
    return token;
  }
  return { app, admin, publish, ...file, upload, storage, read, write, api, note, scoped };
}
