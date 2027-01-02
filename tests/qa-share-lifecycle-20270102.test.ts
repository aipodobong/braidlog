import { expect, it } from "vitest";
import { setup, bearer } from "./attachment-fixture.js";

async function fixture() {
  const ctx = await setup();
  const { app, admin, api, note, storage, url } = ctx;
  const id = await note();
  const path = "/pages/" + id;
  const { token } = await api(path + "/share", {});
  const request = (suffix: string, method = "GET", body?: unknown, headers = bearer(admin)) =>
    app.request("/api/v1" + path + suffix, {
      method, headers: { ...headers, "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const state = async () => (await request("/share")).json() as Promise<Record<string, unknown>>;
  const trash = () => api(path, {}, "DELETE");
  const restore = (body?: unknown, headers?: ReturnType<typeof bearer>) => request("/restore", "POST", body, headers);
  const statuses = () => Promise.all(["/api/v1/public/pages/" + token, "/p/" + token + ".md", url]
    .map(async target => (await app.request(target)).status));
  const legacy = () => storage.execute(
    "UPDATE public_shares SET share_title=NULL, share_content=NULL, share_tags_json=NULL, approved_version=NULL");
  const sensitive = () => storage.execute("UPDATE memos SET content=content || ' sample@example.invalid'");
  return { ...ctx, id, request, state, trash, restore, statuses, legacy, sensitive };
}

it("suspends links in trash and keeps both channels private on empty restore", async () => {
  const { app, admin, statuses, state, trash, restore } = await fixture();
  expect(await statuses()).toEqual([200, 200, 200]);
  await trash();
  for (const trashed of [true, false]) {
    if (!trashed) expect(await (await restore()).json()).toMatchObject({ link_republished: false, blog_republished: false });
    expect(await statuses()).toEqual([404, 404, 401]);
    const info = await state();
    expect(info).toMatchObject({ shared: false, suspended: true, share_state: "private" });
    expect("token" in info).toBe(false);
    for (const filter of ["shared=1", "visibility=link"]) {
      const res = await app.request("/api/v1/query?" + filter, { headers: bearer(admin) });
      expect(await res.json()).toMatchObject({ items: [] });
    }
  }
});

it("approves the restored version on the original link independently of the blog", async () => {
  const { storage, statuses, trash, restore, publish, id, app } = await fixture();
  const human = bearer(await publish(id));
  await trash();
  expect(await (await restore({ republish_link: true, republish_blog: false }, human)).json()).toMatchObject({ link_republished: true, blog_republished: false });
  expect(await storage.first("SELECT approved_version, suspended_at FROM public_shares"))
    .toEqual({ approved_version: 3, suspended_at: null });
  expect(await statuses()).toEqual([200, 200, 200]);
  expect((await app.request("/p/garden")).status).toBe(404);
});

it("only revives a blog copy on explicit request", async () => {
  const { trash, restore, publish, id, app, statuses } = await fixture();
  const human = bearer(await publish(id));
  await trash();
  expect(await (await restore()).json()).toMatchObject({ blog_republished: false });
  expect((await app.request("/p/garden")).status).toBe(404);
  await trash();
  expect(await (await restore({ republish_blog: true }, human)).json()).toMatchObject({ link_republished: false, blog_republished: true });
  expect((await app.request("/p/garden")).status).toBe(200);
  expect(await statuses()).toEqual([404, 404, 200]);
});

it("rejects PII before changing the memo or publishing either channel", async () => {
  const { trash, restore, storage, sensitive, statuses, publish, id } = await fixture();
  const human = bearer(await publish(id));
  await sensitive();
  await trash();
  for (const option of ["republish_link", "republish_blog"]) {
    const res = await restore({ [option]: true }, human);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("ERR|pii_detected");
  }
  expect(await storage.first("SELECT status FROM memos")).toEqual({ status: "trashed" });
  expect(await statuses()).toEqual([404, 404, 401]);
});

it("preserves expired deadlines and never returns the token", async () => {
  const { trash, restore, storage, state, statuses } = await fixture();
  const expires_at = new Date(0).toISOString();
  await storage.execute("UPDATE public_shares SET expires_at=?", [expires_at]);
  await trash();
  expect(await (await restore({ republish_link: true })).json()).toMatchObject({ link_republished: false });
  const info = await state();
  expect(info).toMatchObject({ expired: true, expires_at, shared: false });
  expect("token" in info).toBe(false);
  expect(await statuses()).toEqual([404, 404, 401]);
});

it("promotes a clean legacy copy and keeps all public representations readable", async () => {
  const { legacy, statuses, storage, state } = await fixture();
  await legacy();
  expect(await state()).toMatchObject({ needs_reapproval: true, withheld: false, shared: true });
  expect(await statuses()).toEqual([200, 200, 200]);
  expect(await storage.first(`SELECT 1 AS ok FROM public_shares s JOIN memos m ON s.memo_id=m.id
    WHERE s.share_content=m.content AND s.share_title=m.title AND s.share_tags_json=m.tags_json AND s.approved_version=m.version`))
    .toEqual({ ok: 1 });
  expect(await state()).toMatchObject({ needs_reapproval: false });
});

it("withholds sensitive legacy content and rejects partial snapshots", async () => {
  const { legacy, sensitive, statuses, state, request, storage } = await fixture();
  await legacy();
  await sensitive();
  expect(await statuses()).toEqual([404, 404, 401]);
  const info = await state();
  expect(info).toMatchObject({ needs_reapproval: true, withheld: true, shared: false });
  expect("token" in info).toBe(false);
  const approval = await request("/share", "POST");
  expect(approval.status).toBe(400);
  expect(await approval.json()).toMatchObject({ error: "ERR|pii_detected" });
  await storage.execute("UPDATE memos SET content='clean', version=2");
  await storage.execute("UPDATE public_shares SET approved_version=1");
  expect(await statuses()).toEqual([404, 404, 401]);
  expect(await state()).toMatchObject({ needs_reapproval: true, shared: false });
});

it("quarantines a withheld link so list and detail agree, then re-approves it once clean", async () => {
  const { legacy, sensitive, statuses, state, request, storage, app, admin } = await fixture();
  await legacy();
  await sensitive();
  expect(await statuses()).toEqual([404, 404, 401]);
  const detail = await (await request("?with_share=1")).json() as Record<string, unknown>;
  expect(detail).toMatchObject({ shared: false, share_state: "private", visibility: { link: "none" } });
  const list = await (await app.request("/api/v1/query", { headers: bearer(admin) })).json() as { items: Array<Record<string, unknown>> };
  expect(list.items[0]).toMatchObject({ shared: false, share_state: "private", visibility: { link: "none" } });
  expect(await state()).toMatchObject({ suspended: true, withheld: true, shared: false });
  await storage.execute("UPDATE memos SET content = REPLACE(content, ' sample@example.invalid', ''), version = version + 1");
  const approved = await request("/share", "POST", {});
  expect(approved.status).toBe(200);
  expect(await approved.json()).toMatchObject({ shared: true, suspended: false, share_state: "public" });
  expect(await statuses()).toEqual([200, 200, 200]);
});

it("rejects scoped link publication and invalid flags before a private restore", async () => {
  const { trash, restore, scoped, request, statuses } = await fixture();
  await trash();
  const denied = await restore({ republish_link: true }, await scoped("", "write"));
  expect(denied.status).toBe(403);
  expect(await denied.text()).toBe("ERR|folder_scope_denied");
  for (const body of [{ republish_link: null }, { republish_blog: "true" }]) {
    const res = await restore(body);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("ERR|invalid_republish");
  }
  expect(await (await restore("non-json")).json()).toMatchObject({ link_republished: false, blog_republished: false });
  expect((await request("/share", "POST")).status).toBe(200);
  expect(await statuses()).toEqual([200, 200, 200]);
});

it("does not create missing shares or publications", async () => {
  const { request, trash, restore, api } = await fixture();
  const login = { username: "author", password: crypto.randomUUID() };
  await api("/auth/users", { ...login, agent_id: "author", role: "admin" });
  const human = bearer((await api("/auth/login", login)).token);
  await request("/share", "DELETE");
  await trash();
  expect(await (await restore({ republish_link: true, republish_blog: true }, human)).json())
    .toMatchObject({ link_republished: false, blog_republished: false });
});

it("can restore both channels together", async () => {
  const { trash, restore, publish, id, app, statuses } = await fixture();
  const human = bearer(await publish(id));
  await trash();
  expect(await (await restore({ republish_link: true, republish_blog: true }, human)).json())
    .toMatchObject({ link_republished: true, blog_republished: true });
  expect((await app.request("/p/garden")).status).toBe(200);
  expect(await statuses()).toEqual([200, 200, 200]);
});

it("keeps clean legacy links available when promotion cannot be written", async () => {
  const { storage, legacy, statuses, state } = await fixture();
  await legacy();
  storage.execRaw(`CREATE TRIGGER reject_promotion BEFORE UPDATE ON public_shares
    BEGIN SELECT RAISE(ABORT, 'backfill unavailable'); END;`);
  expect(await statuses()).toEqual([200, 200, 200]);
  expect(await state()).toMatchObject({ needs_reapproval: true, shared: true });
});

it("refuses agent republication before any lifecycle mutation", async () => {
  const { trash, restore, storage, publish, id } = await fixture();
  await publish(id);
  await trash();
  const rows = () => Promise.all(["memos", "public_shares", "public_posts"].map(table => storage.query("SELECT * FROM " + table)));
  const before = await rows();
  const response = await restore({ republish_blog: true });
  expect(response.status).toBe(403);
  expect(await response.text()).toBe("ERR|public_blog_forbidden");
  expect(await rows()).toEqual(before);
  expect(await (await restore({})).json()).toMatchObject({ link_republished: false, blog_republished: false });
});
