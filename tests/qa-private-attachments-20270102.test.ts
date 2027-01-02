import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { bearer, setup } from "./attachment-fixture.js";

async function checkPublic(get: Awaited<ReturnType<typeof setup>>["get"], blog = false) {
  const res = await get();
  expect(res.status).toBe(200);
  const policy = blog ? "public, max-age=60, must-revalidate" : "private, no-cache";
  expect(res.headers.get("cache-control")).toBe(policy);
  if (!blog) expect(res.headers.get("vary")).toContain("Authorization, Cookie");
  const etag = res.headers.get("etag");
  expect(!!etag).toBe(true);
  const cached = await get({ "If-None-Match": etag! });
  expect(cached.status).toBe(304);
  expect(cached.headers.get("cache-control")).toBe(policy);
  expect(cached.headers.get("etag") === etag).toBe(true);
  expect(await cached.text()).toBe("");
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
  await checkPublic(get);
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
  await checkPublic(get);
  expect((await second.get()).status).toBe(401);
  await api(path, { expected_version: 2, content_md: body }, "PUT");
  await checkPublic(second.get);
  expect((await get()).status).toBe(401);
  await api(path + "/share", {}, "DELETE");
  expect((await second.get()).status).toBe(401);
});

it("serves legacy shares from the source memo", async () => {
  const { storage, note, api, get } = await setup();
  await api("/pages/" + await note() + "/share", {});
  await storage.execute("UPDATE public_shares SET share_content=NULL, share_title=NULL, share_tags_json=NULL, approved_version=NULL");
  await checkPublic(get);
});

it("serves only live blog copies, including after the source changes", async () => {
  const { note, api, get, storage, publish } = await setup();
  const memo_id = await note();
  const token = await publish(memo_id);
  await checkPublic(get, true);
  await storage.execute("UPDATE public_posts SET schedule_status='canceled'");
  expect((await get()).status).toBe(401);
  await storage.execute("UPDATE public_posts SET schedule_status=NULL");
  await api("/pages/" + memo_id, { expected_version: 1, content_md: "# Garden\n\nFlowers" }, "PUT");
  await checkPublic(get, true);
  await api("/public-posts/unpublish", { memo_id }, "POST", token);
  expect((await get()).status).toBe(401);
});

it("requires unscoped access for comment-only embeds", async () => {
  const { storage, note, image, get, scoped, read } = await setup();
  const id = await note("Flowers", "work/sub");
  await storage.execute(`INSERT INTO comments (id,memo_id,content,created_at,updated_at)
    VALUES (?,?,?,datetime('now'),datetime('now'))`, [randomUUID(), id, image]);
  expect((await get()).status).toBe(401);
  checkPrivate(await get(bearer(read)));
  expect((await get(await scoped("work"))).status).toBe(403);
  expect((await get(await scoped("home"))).status).toBe(403);
});

it("requires auth for unlinked uploads and ignores partial matches", async () => {
  const { note, url, get, read, scoped } = await setup();
  expect((await get()).status).toBe(401);
  checkPrivate(await get(bearer(read)));
  await note("[x](" + url + ".bak) [y](" + url.replace("/files/", "/files/other-") + ")");
  expect((await get()).status).toBe(401);
  expect((await get(await scoped(""))).status).toBe(403);
});

it("keeps trashed references private without granting scope", async () => {
  const { storage, api, note, get, scoped } = await setup();
  await api("/pages/" + await note() + "/share", {});
  await storage.execute("UPDATE memos SET status='trashed'");
  expect((await get()).status).toBe(401);
  expect((await get(await scoped(""))).status).toBe(403);
});
