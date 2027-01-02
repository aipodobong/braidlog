// 2026-12-23 — vooy QA 9건 (P1 5 · P2 4) 구현 검증.
// 1) write 응답 url  2) 400 오류 힌트 + unknown route vs note not found
// 3) fields=tags     4) /auth/me expires_at · allowed_folders · comment_only
// 5) superseded_by   6) fold=svg|code|all  7) /query?q=<short8> id prefix
// 8) view 안내 강화   9) allowed_folders 운영 가이드(llms.txt · agent guide)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const asJson = (r: Response) => r.json() as Promise<any>;

function setup() {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createBraidlogApp({
    storage,
    buildSha: "vooy-qa-test",
    bootstrapTokens: {
      "tok-admin": { agentId: "owner", role: "admin" },
      "tok-write": { agentId: "rina-main", role: "write" },
      "tok-read": { agentId: "muse", role: "read" },
    },
    humanActors: "podobong",
  });
  const admin = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
  const write = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const read = { Authorization: "Bearer tok-read" };
  return { app, storage, admin, write, read };
}

async function ingest(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, body: Record<string, unknown>) {
  const res = await app.request("/api/v1/ingest", { method: "POST", headers, body: JSON.stringify(body) });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; version: number; url?: string };
}

describe("vooy QA #1 — write answers carry the canonical url", () => {
  it("ingest (create + dedup), PUT, PATCH blocks/organise and comments return /?note=<id>", async () => {
    const { app, write } = setup();
    const created = await ingest(app, write, { content: "# Link Note\n\nbody" });
    expect(created.url).toBe(`/?note=${created.id}`);

    const dedupRes = await app.request("/api/v1/ingest", { method: "POST", headers: write, body: JSON.stringify({ content: "# Link Note\n\nbody" }) });
    expect(dedupRes.status).toBe(200);
    const dedup = (await dedupRes.json()) as { dedup: number; url?: string };
    expect(dedup.dedup).toBe(1);
    expect(dedup.url).toBe(`/?note=${created.id}`);

    const putRes = await app.request(`/api/v1/pages/${created.id}`, {
      method: "PUT",
      headers: write,
      body: JSON.stringify({ expected_version: 1, content_md: "# Link Note\n\nbody v2" }),
    });
    const put = (await putRes.json()) as { url?: string };
    expect(put.url).toBe(`/?note=${created.id}`);

    const blocksRes = await app.request(`/api/v1/pages/${created.id}/blocks`, {
      method: "PATCH",
      headers: write,
      body: JSON.stringify({ expected_version: 2, ops: [{ op: "replace", target: "b1", text: "body v3" }] }),
    });
    const blocks = (await blocksRes.json()) as { url?: string };
    expect(blocks.url).toBe(`/?note=${created.id}`);

    const orgRes = await app.request(`/api/v1/pages/${created.id}`, {
      method: "PATCH",
      headers: write,
      body: JSON.stringify({ pinned: true }),
    });
    const org = (await orgRes.json()) as { url?: string };
    expect(org.url).toBe(`/?note=${created.id}`);

    const commentRes = await app.request(`/api/v1/pages/${created.id}/comments`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content: "reviewed" }),
    });
    expect(commentRes.status).toBe(201);
    const comment = (await commentRes.json()) as { url?: string; id: string };
    expect(comment.url).toBe(`/?note=${created.id}#comments`);
  });
});

describe("vooy QA #2 — 400 error hints and route vs note 404", () => {
  it("invalid_ingest_payload names the missing field and the received keys (JSON + text)", async () => {
    const { app, write } = setup();
    const jsonRes = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { ...write, Accept: "application/json" },
      body: JSON.stringify({ title: "x", content_md: "y" }),
    });
    expect(jsonRes.status).toBe(400);
    expect(jsonRes.headers.get("content-type")).toContain("application/json");
    const body = (await jsonRes.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(body.error).toBe("ERR|invalid_ingest_payload");
    expect(String(body.hint)).toContain("'content'");
    expect(body.missing).toBe("content");
    expect(body.received_fields).toEqual(["content_md", "title"]);
    expect(body.allowed_fields).toContain("content");

    const textRes = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: write,
      body: JSON.stringify({ title: "x", content_md: "y" }),
    });
    expect(textRes.status).toBe(400);
    const text = await textRes.text();
    expect(text.split("\n")[0]).toBe("ERR|invalid_ingest_payload");
    expect(text).toContain("content_md");
  });

  it("PUT and comment payload mistakes carry a hint; PATCH JSON mode lists allowed fields", async () => {
    const { app, write } = setup();
    const note = await ingest(app, write, { content: "# Hint Note\n\nbody" });

    const putRes = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: { ...write, Accept: "application/json" },
      body: JSON.stringify({ content: "x" }),
    });
    expect(putRes.status).toBe(400);
    const putBody = (await putRes.json()) as Record<string, unknown>;
    expect(putBody.error).toBe("ERR|invalid_patch_payload");
    expect(putBody.missing).toEqual(["expected_version"]);
    expect(putBody.received_fields).toEqual(["content"]);

    const commentRes = await app.request(`/api/v1/pages/${note.id}/comments`, {
      method: "POST",
      headers: { ...write, Accept: "application/json" },
      body: JSON.stringify({ body: "wrong field" }),
    });
    expect(commentRes.status).toBe(400);
    const commentBody = (await commentRes.json()) as Record<string, unknown>;
    expect(commentBody.error).toBe("ERR|empty_content");
    expect(String(commentBody.hint)).toContain("{ content }");
    expect(commentBody.received_fields).toEqual(["body"]);
    expect(commentBody.allowed_fields).toEqual(["content", "parent_id"]);

    const patchRes = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PATCH",
      headers: { ...write, Accept: "application/json" },
      body: JSON.stringify({ bogus: 1 }),
    });
    expect(patchRes.status).toBe(400);
    const patchBody = (await patchRes.json()) as Record<string, unknown>;
    expect(patchBody.error).toBe("ERR|invalid_patch_payload");
    expect(patchBody.allowed_fields).toEqual(expect.arrayContaining(["folder", "pinned", "status", "tags", "superseded_by"]));
    expect(patchBody.received_fields).toEqual(["bogus"]);

    // Plain text for the pinned PATCH case stays the bare code.
    const plainPatch = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PATCH",
      headers: write,
      body: JSON.stringify({}),
    });
    expect(await plainPatch.text()).toBe("ERR|invalid_patch_payload");
  });

  it("404 ERR|not_found (unknown route) vs 404 ERR|page_not_found (missing note)", async () => {
    const { app, read } = setup();
    const unknown = await app.request("/api/v1/notes/abc", { headers: { ...read, Accept: "application/json" } });
    expect(unknown.status).toBe(404);
    const unknownBody = (await unknown.json()) as Record<string, unknown>;
    expect(unknownBody.error).toBe("ERR|not_found");
    expect(String(unknownBody.hint)).toContain("page_not_found");
    expect(unknownBody.path).toBe("/api/v1/notes/abc");
    expect(unknownBody.method).toBe("GET");

    const missing = await app.request("/api/v1/pages/00000000", { headers: { ...read, Accept: "application/json" } });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ ok: false, error: "ERR|page_not_found" });

    // Plain wire text is unchanged.
    const plain = await app.request("/api/v1/notes/abc", { headers: read });
    expect(await plain.text()).toBe("ERR|not_found");
  });
});

describe("vooy QA #3 — fields=tags derives the tag list; requested fields never vanish", () => {
  it("returns tags from tags_json and null for a requested field the row lacks", async () => {
    const { app, write, read } = setup();
    const note = await ingest(app, write, { content: "# Tagged\n\nbody #hashtag", tags: ["explicit"] });

    const res = await app.request("/api/v1/query?q=Tagged&fields=id,title,version,tags,folder", { headers: read });
    const body = (await res.json()) as { items: Array<Record<string, unknown>> };
    const row = body.items.find((it) => it.id === note.id)!;
    expect(Object.keys(row).sort()).toEqual(["folder", "id", "tags", "title", "version"]);
    expect(row.tags).toEqual(expect.arrayContaining(["explicit", "hashtag"]));

    const listRes = await app.request("/api/v1/query?fields=id,title,missing_field", { headers: read });
    const list = (await listRes.json()) as { items: Array<Record<string, unknown>> };
    expect(Object.keys(list.items[0]).sort()).toEqual(["id", "missing_field", "title"]);
    expect(list.items[0].missing_field).toBeNull();

    // Without fields the stored shape is unchanged (tags_json still there for existing clients).
    const whole = (await asJson(await app.request("/api/v1/query?q=Tagged", { headers: read }))) as { items: Array<Record<string, unknown>> };
    expect(typeof whole.items.find((it) => it.id === note.id)!.tags_json).toBe("string");
  });
});

describe("vooy QA #4 — /auth/me exposes expires_at, allowed_folders and comment_only", () => {
  it("a bootstrap token reports nulls; a scoped expiring token reports its scope and expiry", async () => {
    const { app, admin, read } = setup();
    const boot = (await asJson(await app.request("/api/v1/auth/me", { headers: admin }))) as Record<string, unknown>;
    expect(boot.expires_at).toBeNull();
    expect(boot.allowed_folders).toBeNull();
    expect(boot.comment_only).toBe(false);

    const issued = await app.request("/api/v1/tokens", {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ agent_id: "vooy-scoped", role: "write", allowed_folders: ["아이디어", "생활행정/기기"], expires_in_days: 7, comment_only: false }),
    });
    expect(issued.status).toBe(201);
    const token = (await issued.json()) as { token: string; expires_at: string };

    const me = (await asJson(await app.request("/api/v1/auth/me", { headers: { Authorization: `Bearer ${token.token}` } }))) as Record<string, unknown>;
    expect(me.allowed_folders).toEqual(["아이디어", "생활행정/기기"]);
    expect(me.expires_at).toBe(token.expires_at);
    expect(me.comment_only).toBe(false);

    const commentOnly = await app.request("/api/v1/tokens", {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ agent_id: "vooy-comment", role: "write", comment_only: true }),
    });
    const co = (await commentOnly.json()) as { token: string };
    const coMe = (await asJson(await app.request("/api/v1/auth/me", { headers: { Authorization: `Bearer ${co.token}` } }))) as Record<string, unknown>;
    expect(coMe.comment_only).toBe(true);
    expect(coMe.expires_at).toBeNull();
    expect(coMe.allowed_folders).toBeNull();

    // The read token's identity is unchanged (existing fields stay).
    const readMe = (await asJson(await app.request("/api/v1/auth/me", { headers: read }))) as Record<string, unknown>;
    expect(readMe).toMatchObject({ ok: true, agent_id: "muse", role: "read" });
  });

  it("a human session reports its session expiry", async () => {
    const { app, admin } = setup();
    const created = await app.request("/api/v1/auth/users", {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ username: "podobong", password: "vooy-qa-pass-1", agent_id: "podobong", role: "admin" }),
    });
    expect(created.status).toBe(201);
    const login = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "podobong", password: "vooy-qa-pass-1" }),
    });
    expect(login.status).toBe(200);
    const session = (await login.json()) as { token: string; expires_at: string };
    const me = (await asJson(await app.request("/api/v1/auth/me", { headers: { Authorization: `Bearer ${session.token}` } }))) as Record<string, unknown>;
    expect(me.auth_kind).toBe("human");
    expect(me.expires_at).toBe(session.expires_at);
    expect(me.allowed_folders).toBeNull();
  });
});

describe("vooy QA #5 — superseded_by canonical pointer", () => {
  it("PATCH sets a canonical pointer (short id accepted), reads carry title/url, null clears it", async () => {
    const { app, write, read } = setup();
    const oldNote = await ingest(app, write, { content: "# Old Snapshot\n\nstale" });
    const canon = await ingest(app, write, { content: "# Canonical Note\n\nlatest truth" });

    const before = await app.request(`/api/v1/pages/${oldNote.id}`, { headers: read });
    const beforeEtag = before.headers.get("etag");

    const patched = await app.request(`/api/v1/pages/${oldNote.id}`, {
      method: "PATCH",
      headers: write,
      body: JSON.stringify({ superseded_by: canon.id.slice(0, 8) }),
    });
    expect(patched.status).toBe(200);
    const patchBody = (await patched.json()) as { superseded_by?: string; url?: string };
    expect(patchBody.superseded_by).toBe(canon.id);
    expect(patchBody.url).toBe(`/?note=${oldNote.id}`);

    const full = (await asJson(await app.request(`/api/v1/pages/${oldNote.id}`, { headers: { ...read, "If-None-Match": beforeEtag ?? "" } }))) as Record<string, unknown>;
    expect(full.superseded_by).toBe(canon.id);
    expect(full.superseded_by_title).toBe("Canonical Note");
    expect(full.superseded_by_url).toBe(`/?note=${canon.id}`);

    const summary = (await asJson(await app.request(`/api/v1/pages/${oldNote.id}?view=summary`, { headers: read }))) as Record<string, unknown>;
    expect(summary.superseded_by).toBe(canon.id);
    expect(summary.superseded_by_title).toBe("Canonical Note");

    const list = (await asJson(await app.request("/api/v1/query?validity=all&q=Old%20Snapshot", { headers: read }))) as { items: Array<Record<string, unknown>> };
    expect(list.items.find((it) => it.id === oldNote.id)!.superseded_by).toBe(canon.id);

    // Self-reference and an unknown target are refused; null clears.
    const self = await app.request(`/api/v1/pages/${oldNote.id}`, {
      method: "PATCH",
      headers: write,
      body: JSON.stringify({ superseded_by: oldNote.id }),
    });
    expect(self.status).toBe(400);
    expect((await self.text()).split("\n")[0]).toBe("ERR|invalid_superseded_by");

    const missing = await app.request(`/api/v1/pages/${oldNote.id}`, {
      method: "PATCH",
      headers: write,
      body: JSON.stringify({ superseded_by: "ffffffff" }),
    });
    expect(missing.status).toBe(400);

    const cleared = await app.request(`/api/v1/pages/${oldNote.id}`, {
      method: "PATCH",
      headers: write,
      body: JSON.stringify({ superseded_by: null }),
    });
    expect(cleared.status).toBe(200);
    const clearedBody = (await cleared.json()) as { superseded_by?: string | null };
    expect(clearedBody.superseded_by).toBeNull();
  });
});

describe("vooy QA #8 — fold=svg|code|all replaces large fenced blocks at read time", () => {
  const bigSvg = "```svg\n" + "<svg>" + "x".repeat(2048) + "</svg>\n```";
  const bigCode = "```js\n" + "console.log('hi');\n".repeat(80) + "```";
  const smallSvg = "```svg\n<svg><circle r=\"2\"/></svg>\n```";

  it("folds only the requested block type, keeps small blocks, and has its own ETag", async () => {
    const { app, write, read } = setup();
    const note = await ingest(app, write, { content: `# Diagram Note\n\nprose\n\n${bigSvg}\n\n${bigCode}\n\n${smallSvg}\n` });

    const plain = await app.request(`/api/v1/pages/${note.id}`, { headers: read });
    const plainBody = (await plain.json()) as { content_md: string };
    expect(plainBody.content_md).toContain("<svg>");
    expect(plainBody.content_md).toContain("console.log('hi')");

    const foldedRes = await app.request(`/api/v1/pages/${note.id}?fold=svg`, { headers: read });
    expect(foldedRes.status).toBe(200);
    const folded = (await foldedRes.json()) as {
      content_md: string;
      folded_blocks: Array<{ lang: string; placeholder: string }>;
    };
    expect(folded.content_md).not.toContain("x".repeat(50));
    expect(folded.content_md).toContain("[svg 2.0KB]");
    expect(folded.content_md).toContain("console.log('hi')");
    expect(folded.content_md).toContain("<circle"); // small svg stays
    expect(folded.folded_blocks).toHaveLength(1);
    expect(folded.folded_blocks[0].lang).toBe("svg");
    expect(folded.folded_blocks[0].placeholder).toBe("[svg 2.0KB]");
    // A fold is its own representation: the plain ETag cannot 304 it.
    expect(foldedRes.headers.get("etag")).not.toBe(plain.headers.get("etag"));
    const conditional = await app.request(`/api/v1/pages/${note.id}?fold=svg`, {
      headers: { ...read, "If-None-Match": plain.headers.get("etag") ?? "" },
    });
    expect(conditional.status).toBe(200);
    const same = await app.request(`/api/v1/pages/${note.id}?fold=svg`, {
      headers: { ...read, "If-None-Match": foldedRes.headers.get("etag") ?? "" },
    });
    expect(same.status).toBe(304);

    const both = (await asJson(await app.request(`/api/v1/pages/${note.id}?fold=svg,code`, { headers: read }))) as {
      content_md: string;
      folded_blocks: Array<{ lang: string }>;
    };
    expect(both.content_md).toContain("[svg 2.0KB]");
    expect(both.content_md).toContain("[code ");
    expect(both.content_md).not.toContain("console.log('hi')");
    expect(both.folded_blocks.map((b) => b.lang).sort()).toEqual(["code", "svg"]);
  });
});

describe("vooy QA #7 — /query?q=<short8> resolves an id prefix", () => {
  it("finds the note by its 8-character prefix in mode 'id' and still searches words", async () => {
    const { app, write, read } = setup();
    const note = await ingest(app, write, { content: "# Prefix Target\n\nfind me" });
    const short8 = note.id.slice(0, 8);

    const byId = (await asJson(await app.request(`/api/v1/query?q=${short8}`, { headers: read }))) as {
      mode: string;
      total: number;
      items: Array<{ id: string }>;
    };
    expect(byId.mode).toBe("id");
    expect(byId.total).toBe(1);
    expect(byId.items[0].id).toBe(note.id);

    // A hex-looking word with no matching id falls through to the normal keyword search.
    const word = (await asJson(await app.request("/api/v1/query?q=cafe", { headers: read }))) as { mode: string; total: number };
    expect(word.total).toBe(0);
    expect(word.mode).toBe("none");

    const title = (await asJson(await app.request("/api/v1/query?q=Prefix", { headers: read }))) as { total: number };
    expect(title.total).toBe(1);
  });
});

describe("vooy QA #9 — scoped-token operational guidance is published", () => {
  it("llms.txt and the agent guide describe scoped tokens, source labels, folding and superseded_by", async () => {
    const { app } = setup();
    const llms = await app.request("/llms.txt");
    expect(llms.status).toBe(200);
    const text = await llms.text();
    for (const needle of [
      "allowed_folders",
      "superseded_by",
      "fold=svg",
      "extracted",
      "inferred",
      "ambiguous",
      "ERR|not_found",
      "fields=...,tags",
    ]) {
      expect(text, needle).toContain(needle);
    }

    const guide = await app.request("/api/v1/agent/guide");
    const guideText = await guide.text();
    expect(guideText).toContain("superseded_by");
    expect(guideText).toContain("fold=svg");
    expect(guideText).toContain("allowed_folders");
    expect(guideText).toContain("[extracted]");

    // The scope really binds writes while existing unscoped tokens keep full access (no regression).
    const { app: app2, admin, write } = setup();
    const issued = await app2.request("/api/v1/tokens", {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ agent_id: "vooy-scope-op", role: "write", allowed_folders: ["work"] }),
    });
    const scoped = (await issued.json()) as { token: string };
    const scopedH = { Authorization: `Bearer ${scoped.token}`, "Content-Type": "application/json" };
    const inside = await app2.request("/api/v1/ingest", { method: "POST", headers: scopedH, body: JSON.stringify({ content: "# In Scope\n\nok", folder: "work/sub" }) });
    expect(inside.status).toBe(201);
    const outside = await app2.request("/api/v1/ingest", { method: "POST", headers: scopedH, body: JSON.stringify({ content: "# Out of Scope\n\nno", folder: "secret" }) });
    expect(outside.status).toBe(403);
    const unscoped = await app2.request("/api/v1/ingest", { method: "POST", headers: write, body: JSON.stringify({ content: "# Unscoped\n\nstill works", folder: "secret" }) });
    expect(unscoped.status).toBe(201);
  });
});
