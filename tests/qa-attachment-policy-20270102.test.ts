import { expect, it } from "vitest";
import { setup, bearer } from "./attachment-fixture.js";

it("keeps new uploads private and rejects scoped credentials", async () => {
  const { get, scoped, read } = await setup();
  expect((await get()).status).toBe(401);
  expect((await get(await scoped(""))).status).toBe(403);
  const res = await get(bearer(read));
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("private, no-store");
});

it.each(["expire", "revoke"])("checks access before honoring a stale validator after %s", async action => {
  const { get, note, api, storage } = await setup();
  const path = "/pages/" + await note() + "/share";
  await api(path, {});
  const live = await get();
  expect(live.status).toBe(200);
  expect(live.headers.get("cache-control")).toBe("private, no-cache");
  const headers = { "If-None-Match": live.headers.get("etag")! };
  expect((await get(headers)).status).toBe(304);
  if (action === "expire") await storage.execute("UPDATE public_shares SET expires_at='2000-01-01'");
  else await api(path, {}, "DELETE");
  expect((await get(headers)).status).toBe(401);
});

it("prefers link policy to blog caching and changes the validator on transition", async () => {
  const { get, note, api, publish } = await setup();
  const id = await note();
  await publish(id);
  const blog = await get();
  expect(blog.headers.get("cache-control")).toBe("public, max-age=60, must-revalidate");
  const headers = { "If-None-Match": blog.headers.get("etag")! };
  expect((await get(headers)).status).toBe(304);
  await api("/pages/" + id + "/share", {});
  const link = await get(headers);
  expect(link.status).toBe(200);
  expect(link.headers.get("cache-control")).toBe("private, no-cache");
});

async function references() {
  const ctx = await setup();
  const { note, storage, api, publish, app, admin } = ctx;
  const id = await note("parent");
  const add = async (kind: string, image: string) => {
    if (kind === "comment") await storage.execute(
      "INSERT INTO comments (id,memo_id,content,created_at,updated_at) VALUES (?,?,?,datetime('now'),datetime('now'))",
      [crypto.randomUUID(), id, image]);
    if (kind === "history") await storage.execute(
      "INSERT INTO memo_snapshots (id,memo_id,version,content,reason,created_at) VALUES (?,?,2,?,'edit',datetime('now'))",
      [crypto.randomUUID(), id, image]);
    if (kind === "share" || kind === "title") {
      await api("/pages/" + id + "/share", {});
      await storage.execute(kind === "share" ? "UPDATE public_shares SET share_content=?" :
        "UPDATE public_shares SET share_title=?", [image]);
    }
    if (kind === "post") {
      await publish(id);
      await storage.execute("UPDATE public_posts SET content_md=?, status='deleted'", [image]);
    }
    if (kind === "trash") await storage.execute("UPDATE memos SET content=?, status='trashed' WHERE id=?", [image, id]);
  };
  const remove = (suffix = "") => app.request(ctx.url + suffix, { method: "DELETE", headers: bearer(admin) });
  return { ...ctx, add, remove };
}

it.each(["comment", "history", "share", "title", "post", "trash"])("protects a lone %s reference", async kind => {
  const { add, image, remove, get } = await references();
  await add(kind, image);
  const res = await remove();
  expect(res.status).toBe(409);
  expect(await res.text()).toBe("ERR|file_in_use");
  expect((await remove("?force=true")).status).toBe(200);
  expect((await get()).status).toBe(404);
});

it("allows deletion when only a longer filename matches", async () => {
  const { url, remove, note } = await references();
  await note("[x](" + url + ".bak)");
  expect((await remove()).status).toBe(200);
});

it("counts only unreferenced blobs after purging a memo", async () => {
  const { add, note, upload, api, read, get, image } = await references();
  const retained = [];
  for (const kind of ["comment", "history", "share", "post", "trash"]) {
    const file = await upload();
    retained.push(file);
    await add(kind, file.image);
  }
  const id = await note([image, ...retained.map(file => file.image)].join("\n"));
  expect(await api("/pages/" + id + "?hard=true", {}, "DELETE")).toMatchObject({ files_deleted: 1 });
  expect((await get()).status).toBe(404);
  for (const file of retained) expect((await file.get(bearer(read))).status).toBe(200);
});
