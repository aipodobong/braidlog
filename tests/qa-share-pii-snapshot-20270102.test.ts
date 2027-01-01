import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { ensureShareColumns } from "../src/storage/schema.js";

const migration = (name: string) => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), "utf8");
const clean = "# Garden\n\nSunflower";
const email = ["sample", "example.invalid"].join("@");
const phone = ["010", "0000", "0000"].join("-");
const key = "sk-" + "x".repeat(24);

async function setup(content = clean, tags = ["garden"]) {
  const storage = new NodeSqliteAdapter(":memory:", migration("0001_init"));
  onTestFinished(() => storage.db.close());
  const auth = crypto.randomUUID();
  const app = createBraidlogApp({
    storage, buildSha: "test",
    bootstrapTokens: { [auth]: { agentId: "owner", role: "write" } },
  });
  const headers = { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" };
  const created = await app.request("/api/v1/ingest", {
    method: "POST", headers, body: JSON.stringify({ content, tags }),
  });
  expect(created.ok).toBe(true);
  let { id, version } = await created.json() as { id: string; version: number };
  const path = `/api/v1/pages/${id}`;
  const post = () => app.request(path + "/share", { method: "POST", headers });
  const approve = async (status = 201) => {
    const response = await post();
    expect(response.status).toBe(status);
    return (await response.json() as { token: string }).token;
  };
  const reject = async () => {
    const response = await post();
    expect(response.status).toBe(400);
    const body = await response.json() as Record<string, unknown>;
    expect(Object.keys(body).sort().join() === "count,error,ok").toBe(true);
    expect(body.ok === false && body.error === "ERR|pii_detected").toBe(true);
    expect(typeof body.count === "number" && body.count > 0).toBe(true);
  };
  const edit = async (content: string, tags = ["garden"]) => {
    const response = await app.request(path, {
      method: "PUT", headers, body: JSON.stringify({ expected_version: version, content_md: content, tags }),
    });
    expect(response.status).toBe(200);
    version++;
  };
  const check = async (token: string, content: string, title = "Garden", tag = "garden") => {
    const json = await app.request(`/api/v1/public/pages/${token}`);
    const md = await app.request(`/p/${token}.md`);
    for (const response of [json, md]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    const page = await json.json() as { content_md: string; title: string; tags: string[] };
    // Boolean assertions keep private data out of failure diffs.
    expect(page.content_md === content && page.title === title && page.tags.join() === tag).toBe(true);
    expect(await md.text() === content).toBe(true);
  };
  return { storage, app, approve, reject, edit, check, post };
}

it.each(["email", "phone", "key", "share", "tag", "title"] as const)("blocks %s before sharing", async (kind) => {
  const value = { email, phone, key, share: "shr_" + "a".repeat(32), tag: "", title: "" }[kind];
  const { reject, storage, app } = await setup(clean + "\n" + value, kind === "tag" ? [email] : []);
  if (kind === "title") await storage.execute("UPDATE memos SET title = ?", [email]);
  await reject();
  expect((await storage.query("SELECT 1 FROM public_shares")).length).toBe(0);
  expect((await app.request("/api/v1/public/pages/missing")).status).toBe(404);
});

it("uses the approved copy for unsafe edits and previews safe edits without approving them", async () => {
  const { approve, reject, edit, check } = await setup();
  const token = await approve();
  await check(token, clean);
  const safe = "# Spring\n\nFlowers";
  await edit(safe, ["spring"]);
  await check(token, safe, "Spring", "spring");
  await edit([safe, phone, key, email].join("\n"), ["private"]);
  await reject();
  await check(token, clean);
  await edit(safe, ["spring"]);
  expect(await approve(200) === token).toBe(true);
  await edit(clean, [email]);
  await check(token, safe, "Spring", "spring");
});

it("withholds sensitive legacy reads and promotes the first clean read", async () => {
  const { storage, app, approve, reject, edit, check } = await setup();
  const token = await approve();
  await storage.execute("UPDATE public_shares SET share_title=NULL, share_content=NULL, share_tags_json=NULL, approved_version=NULL");
  await edit(clean + email);
  await reject();
  expect((await app.request("/api/v1/public/pages/" + token)).status).toBe(404);
  expect((await app.request("/p/" + token + ".md")).status).toBe(404);
  await edit(clean);
  // A held link stays closed until the owner re-approves it (POST /share): a clean edit alone
  // never revives a link that was taken down for unscreened PII.
  expect((await app.request("/api/v1/public/pages/" + token)).status).toBe(404);
  expect(await approve(200) === token).toBe(true);
  await check(token, clean);
  expect((await storage.query("SELECT 1 FROM public_shares s JOIN memos m ON m.id=s.memo_id WHERE s.approved_version=m.version")).length).toBe(1);
  await edit(clean + phone);
  await check(token, clean);
});

it("returns one stable link under concurrent creation and reapproval", async () => {
  const { post } = await setup();
  const tokens = new Set<string>();
  for (const created of [1, 0]) {
    const responses = await Promise.all(Array.from({ length: 10 }, post));
    expect(responses.filter(r => r.status === 201).length).toBe(created);
    for (const response of responses) {
      expect(response.ok).toBe(true);
      tokens.add((await response.json() as { token: string }).token);
    }
    expect(tokens.size).toBe(1);
  }
});

it("upgrades old tables idempotently on Node and the Worker adapter path", async () => {
  const storage = new NodeSqliteAdapter(":memory:", migration("0001_init") + migration("0006_public_share"));
  onTestFinished(() => storage.db.close());
  const columns = async () => (await storage.query<{ name: string }>("PRAGMA table_info(public_shares)")).map(c => c.name);
  const expected = await columns();
  expect(expected.length).toBe(10);
  for (const manual of [false, true]) {
    storage.execRaw("DROP TABLE public_shares;" + migration("0006_public_share"));
    if (manual) {
      storage.execRaw(migration("0019_public_share_snapshot"));
      storage.execRaw(migration("0022_public_share_expires_at"));
      storage.execRaw(migration("0023_public_share_suspended"));
    }
    await ensureShareColumns(storage);
    await ensureShareColumns(storage);
    expect(await columns()).toEqual(expected);
  }
});
