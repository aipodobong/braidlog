import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { sha256Hex } from "../src/lib/note-utils.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const bearer = (token: string) => ({ Authorization: "Bearer " + token });

async function setup() {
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
  async function scoped(folder: string) {
    const token = randomUUID();
    await storage.execute(
      `INSERT INTO agent_tokens (id, agent_id, token_hash, role, created_at, allowed_folders)
       VALUES (?, ?, ?, 'read', datetime('now'), ?)`,
      [randomUUID(), randomUUID(), await sha256Hex(token), JSON.stringify([folder])],
    );
    return bearer(token);
  }
  return { ...file, upload, storage, read, write, api, note, scoped };
}

function checkPublic(res: Response) {
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(res.headers.get("vary") ?? "").not.toMatch(/authorization|cookie/i);
}

function checkPrivate(res: Response) {
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect(res.headers.get("vary")).toContain("Authorization, Cookie");
  expect(res.headers.get("content-type")).toBe("image/png");
  expect(res.headers.get("content-length")).toBe("4");
}

it("requires valid read credentials and gives explicit authorization priority", async () => {
  const { note, get, read, write } = await setup();
  await note();
  const cookie = "other=1; sn2_file_auth=" + encodeURIComponent(read) + "; end=2";
  for (const headers of [bearer(read), bearer(write), { cookie }]) checkPrivate(await get(headers));
  for (const headers of [undefined, { cookie: "sn2_file_auth=%ZZ" }, { cookie: "sn2_file_auth=bad" },
    { cookie: "xsn2_file_auth=" + encodeURIComponent(read) }, { cookie, ...bearer(randomUUID()) }]) {
    expect((await get(headers)).status).toBe(401);
  }
});

it("requires at least one live in-scope reference and treats root as exact", async () => {
  const { note, get, scoped, read, image } = await setup();
  const work = await scoped("work"), root = await scoped("");
  await note(image, "home");
  const denied = await get(work);
  expect(denied.status).toBe(403);
  expect(await denied.text()).toBe("ERR|folder_scope_denied");
  checkPrivate(await get(bearer(read)));
  await note("second " + image, "work/sub");
  checkPrivate(await get(work));
  expect((await get(root)).status).toBe(403);
  await note("third " + image);
  checkPrivate(await get(root));
});

it("revokes anonymous access after safe removal, including after unsharing", async () => {
  const { note, api, get } = await setup();
  const path = "/pages/" + await note();
  await api(path + "/share", {});
  checkPublic(await get());
  await api(path, { expected_version: 1, content_md: "# Garden\n\nFlowers" }, "PUT");
  expect((await get()).status).toBe(401);
  await api(path + "/share", {}, "DELETE");
  expect((await get()).status).toBe(401);
});

it("follows approved content on sensitive edits and current content on safe edits", async () => {
  const { note, api, get, upload } = await setup();
  const second = await upload();
  const path = "/pages/" + await note();
  await api(path + "/share", {});
  const body = "# Garden\n\n" + second.image;
  await api(path, { expected_version: 1, content_md: body + "\nsample@example.invalid" }, "PUT");
  checkPublic(await get());
  expect((await second.get()).status).toBe(401);
  await api(path, { expected_version: 2, content_md: body }, "PUT");
  checkPublic(await second.get());
  expect((await get()).status).toBe(401);
  await api(path + "/share", {}, "DELETE");
  expect((await second.get()).status).toBe(401);
});

it("serves legacy shares from the source memo", async () => {
  const { storage, note, api, get } = await setup();
  await api("/pages/" + await note() + "/share", {});
  await storage.execute("UPDATE public_shares SET share_content=NULL, share_title=NULL, share_tags_json=NULL, approved_version=NULL");
  checkPublic(await get());
});

it("serves only live blog copies, including after the source changes", async () => {
  const { note, api, get, storage } = await setup();
  const login = { username: "author", password: randomUUID() };
  await api("/auth/users", { ...login, agent_id: "author", role: "admin" });
  const { token } = await api("/auth/login", login);
  const memo_id = await note();
  await api("/public-posts/publish", { memo_id, slug: "garden" }, "POST", token);
  checkPublic(await get());
  await storage.execute("UPDATE public_posts SET schedule_status='canceled'");
  expect((await get()).status).toBe(401);
  await storage.execute("UPDATE public_posts SET schedule_status=NULL");
  await api("/pages/" + memo_id, { expected_version: 1, content_md: "# Garden\n\nFlowers" }, "PUT");
  checkPublic(await get());
  await api("/public-posts/unpublish", { memo_id }, "POST", token);
  expect((await get()).status).toBe(401);
});

it("uses the parent folder for comment-only embeds", async () => {
  const { storage, note, image, get, scoped, read } = await setup();
  const id = await note("Flowers", "work/sub");
  await storage.execute(`INSERT INTO comments (id,memo_id,content,created_at,updated_at)
    VALUES (?,?,?,datetime('now'),datetime('now'))`, [randomUUID(), id, image]);
  expect((await get()).status).toBe(401);
  checkPrivate(await get(bearer(read)));
  checkPrivate(await get(await scoped("work")));
  expect((await get(await scoped("home"))).status).toBe(403);
});

it("keeps unlinked uploads public and ignores partial matches", async () => {
  const { note, url, get } = await setup();
  checkPublic(await get());
  await note("[x](" + url + ".bak) [y](" + url.replace("/files/", "/files/other-") + ")");
  checkPublic(await get());
});

it("keeps trashed references private without granting scope", async () => {
  const { storage, api, note, get, scoped } = await setup();
  await api("/pages/" + await note() + "/share", {});
  await storage.execute("UPDATE memos SET status='trashed'");
  expect((await get()).status).toBe(401);
  expect((await get(await scoped(""))).status).toBe(403);
});
