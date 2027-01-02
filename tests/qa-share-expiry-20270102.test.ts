import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { readPublicShare } from "../src/lib/public-share.js";

const migration = (name: string) => readFileSync(new URL("../migrations/" + name + ".sql", import.meta.url), "utf8");
const day = 86_400_000;
const past = new Date(Date.now() - day).toISOString();

async function setup(attach = false) {
  const storage = new NodeSqliteAdapter(":memory:", migration("0001_init"));
  onTestFinished(() => storage.close());
  const auth = crypto.randomUUID();
  const app = createBraidlogApp({
    storage, buildSha: "test", bootstrapTokens: { [auth]: { agentId: "owner", role: "write" } },
  });
  const bearer = { Authorization: "Bearer " + auth };
  const headers = { ...bearer, "Content-Type": "application/json" };
  let url = "";
  if (attach) {
    const form = new FormData();
    form.set("file", new File([new Uint8Array([137, 80, 78, 71])], "photo.png", { type: "image/png" }));
    const file = await app.request("/api/v1/files", { method: "POST", headers: bearer, body: form });
    expect(file.status).toBe(201);
    url = (await file.json() as { url: string }).url;
  }
  const created = await app.request("/api/v1/ingest", {
    method: "POST", headers, body: JSON.stringify({ content: "# Garden\n\n" + (url ? "![x](" + url + ")" : "Rose") }),
  });
  expect(created.ok).toBe(true);
  const { id } = await created.json() as { id: string };
  const path = "/api/v1/pages/" + id;
  const get = async (target = path + "/share") => (await app.request(target, { headers })).json() as Promise<Record<string, unknown>>;
  const post = async (body?: object | string, status = 200) => {
    const res = await app.request(path + "/share", {
      method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body),
    });
    expect(res.status).toBe(status);
    return await res.json() as Record<string, unknown>;
  };
  const expire = () => storage.execute("UPDATE public_shares SET expires_at = ?", [past]);
  return { app, storage, url, path, post, get, expire };
}

it("expires public JSON, Markdown, attachments and all link visibility together", async () => {
  const { app, storage, url, path, post, get, expire } = await setup(true);
  const start = Date.now();
  const { token, expires_at, expired } = await post({ expires_in_days: 7 }, 201);
  expect(expired).toBe(false);
  const deadline = Date.parse(String(expires_at));
  expect(deadline).toBeGreaterThanOrEqual(start + 7 * day);
  expect(deadline).toBeLessThanOrEqual(Date.now() + 7 * day);
  const state = await get();
  expect(state.expires_at === expires_at && state.expired === false && state.shared === true).toBe(true);
  expect(await readPublicShare(storage, String(token), deadline)).toBeNull();
  const targets = ["/api/v1/public/pages/" + token, "/p/" + token + ".md", url];
  const statuses = () => Promise.all(targets.map(async target => (await app.request(target)).status));
  const counts = () => Promise.all(["shared=1", "visibility=link", "visibility=public"].map(async filter =>
    ((await get("/api/v1/query?" + filter)).items as unknown[]).length));
  expect(await statuses()).toEqual([200, 200, 200]);
  expect(await counts()).toEqual([1, 1, 1]);
  expect((await get("/api/v1/query")).items).toMatchObject([{ expires_at, shared: true }]);
  await expire();
  expect(await statuses()).toEqual([404, 404, 401]);
  expect(await counts()).toEqual([0, 0, 0]);
  const privateState = { shared: false, share_state: "private", visibility: { link: "expired" } };
  expect(await get(path + "?with_share=1")).toMatchObject(privateState);
  expect(await get(path + "?view=status")).toMatchObject(privateState);
  expect((await get("/api/v1/query")).items).toMatchObject([{ ...privateState, expires_at: past }]);
  const info = await get();
  expect("token" in info || "path" in info).toBe(false);
  expect(info).toMatchObject({ ...privateState, expired: true, expires_at: past });
});

it("keeps legacy shares permanent through the migration without snapshots", async () => {
  const { storage, app, post, get } = await setup();
  const { token, expires_at, expired } = await post(undefined, 201);
  expect(expires_at === null && expired === false).toBe(true);
  storage.execRaw("ALTER TABLE public_shares DROP COLUMN expires_at");
  storage.execRaw("UPDATE public_shares SET share_title=NULL, share_content=NULL, share_tags_json=NULL, approved_version=NULL");
  storage.execRaw(migration("0022_public_share_expires_at"));
  const info = await get();
  expect(info.expires_at === null && info.expired === false && info.shared === true).toBe(true);
  expect((await app.request("/api/v1/public/pages/" + token)).status).toBe(200);
  expect(Boolean(await readPublicShare(storage, String(token), Date.now() + 1000 * day))).toBe(true);
});

it("rejects invalid durations and timestamps without creating a share", async () => {
  const { post, get } = await setup();
  for (const body of [
    ...[0, -1, 366, "7", 1.5, null].map(expires_in_days => ({ expires_in_days })),
    ...[past, "invalid", 7, new Date(Date.now() + 367 * day).toISOString()].map(expires_at => ({ expires_at })),
    { expires_at: null, expires_in_days: 7 },
  ]) expect((await post(body, 400)).error).toBe("ERR|invalid_expires_at");
  expect((await get()).shared).toBe(false);
});

it("preserves expiry on approval and resumes the same link only on explicit updates", async () => {
  const { post, expire, app } = await setup();
  const { token, expires_at } = await post("not JSON", 201);
  expect(expires_at).toBeNull();
  const at = new Date(Date.now() + 12 * day).toISOString();
  expect((await post({ expires_at: at })).expires_at).toBe(at);
  for (const body of [undefined, "", "not JSON", {}]) expect((await post(body)).expires_at).toBe(at);
  await expire();
  const inactive = await post();
  expect(inactive.expired === true && inactive.shared === false && !("token" in inactive)).toBe(true);
  const resumed = await post({ expires_in_days: 365 });
  expect(resumed.token === token && resumed.expired === false && !!resumed.expires_at).toBe(true);
  expect((await app.request("/api/v1/public/pages/" + token)).status).toBe(200);
  const permanent = await post({ expires_at: null });
  expect(permanent.token === token && permanent.expires_at === null && permanent.expired === false).toBe(true);
});
