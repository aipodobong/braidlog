// Batch 5 — the four QA reports on a2d9471 (keyring, muse, manus-q, hark) closed in one place.
//
// Every test here reproduces a reported defect and pins the fix: the folder scope on the surfaces
// that forgot it (comments, share read/revoke, purge, restore, reindex, insight, MCP ingest, dedup
// export, graph sync), the races that answered 500 (share link, blog settings, subscribe), the
// publish lifecycle through the trash, the untyped bodies that reached `.trim()` or the SQL binder,
// and the RSS/CDATA mismatch.
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createSupernoteApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { DEFAULT_BLOG_SETTINGS, generateRssXml } from "../src/lib/public-blog.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const asJson = (r: Response) => r.json() as Promise<any>;

function setup() {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createSupernoteApp({
    storage,
    buildSha: "qa-batch5",
    bootstrapTokens: {
      "tok-admin": { agentId: "owner", role: "admin" },
      "tok-write": { agentId: "rina-main", role: "write" },
      "tok-read": { agentId: "reader", role: "read" },
    },
    humanActors: "podobong",
  });
  const admin = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
  const writer = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const reader = { Authorization: "Bearer tok-read", "Content-Type": "application/json" };
  return { app, storage, admin, writer, reader };
}

async function mintToken(
  app: ReturnType<typeof setup>["app"],
  admin: Record<string, string>,
  body: Record<string, unknown>,
): Promise<string> {
  const res = await app.request("/api/v1/tokens", { method: "POST", headers: admin, body: JSON.stringify(body) });
  expect(res.status).toBe(201);
  return ((await asJson(res)) as { token: string }).token;
}

/** A signed-in person's `bl_h_...` session — the only identity that may publish. */
async function humanToken(app: ReturnType<typeof setup>["app"], admin: Record<string, string>): Promise<string> {
  const created = await app.request("/api/v1/auth/users", {
    method: "POST",
    headers: admin,
    body: JSON.stringify({ username: "podobong", password: "batch5-pass-1", agent_id: "podobong", role: "admin" }),
  });
  expect([200, 201]).toContain(created.status);
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "podobong", password: "batch5-pass-1" }),
  });
  expect(login.status).toBe(200);
  return ((await asJson(login)) as { token: string }).token;
}

async function createNote(
  app: ReturnType<typeof setup>["app"],
  headers: Record<string, string>,
  content: string,
  folder?: string,
) {
  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers,
    body: JSON.stringify({ content, ...(folder === undefined ? {} : { folder }) }),
  });
  expect(res.status).toBe(201);
  return (await asJson(res)) as { id: string; version: number };
}

/** Local ZIP entries: name → bytes. buildZip writes deflate (8) or store (0) with no extra field. */
function unzip(buf: Uint8Array): Map<string, string> {
  const out = new Map<string, string>();
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const dec = new TextDecoder();
  let offset = 0;
  while (offset + 30 <= buf.length && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const compressed = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const name = dec.decode(buf.subarray(offset + 30, offset + 30 + nameLen));
    const dataStart = offset + 30 + nameLen + extraLen;
    const payload = buf.subarray(dataStart, dataStart + compressed);
    out.set(name, dec.decode(method === 8 ? inflateRawSync(payload) : payload));
    offset = dataStart + compressed;
  }
  return out;
}

describe("Batch 5 — scope binds on every surface, not only notes.ts", () => {
  it("comments: a scoped token cannot commit outside its folders, inside it can — even on a locked note", async () => {
    const { app, admin, writer } = setup();
    const scoped = await mintToken(app, admin, { agent_id: "cursor-fe", role: "write", allowed_folders: ["work"] });
    const S = { Authorization: `Bearer ${scoped}`, "Content-Type": "application/json" };
    const inside = await createNote(app, writer, "# Inside\n\nwork body", "work");
    const outside = await createNote(app, writer, "# Outside\n\nsecret body", "secret");

    const denied = await app.request(`/api/v1/pages/${outside.id}/comments`, {
      method: "POST",
      headers: S,
      body: JSON.stringify({ content: "@rina-main please look" }),
    });
    expect(denied.status).toBe(403);
    expect((await asJson(denied)).error).toBe("ERR|folder_scope_denied");

    const allowed = await app.request(`/api/v1/pages/${inside.id}/comments`, {
      method: "POST",
      headers: S,
      body: JSON.stringify({ content: "proposal: rename" }),
    });
    expect(allowed.status).toBe(201);

    // A locked note still takes comments: that is the whole reason comments exist for agents.
    const human = await humanToken(app, admin);
    const H = { Authorization: `Bearer ${human}`, "Content-Type": "application/json" };
    expect((await app.request(`/api/v1/pages/${inside.id}/lock`, { method: "POST", headers: H })).status).toBe(200);
    const onLocked = await app.request(`/api/v1/pages/${inside.id}/comments`, {
      method: "POST",
      headers: S,
      body: JSON.stringify({ content: "still able to propose" }),
    });
    expect(onLocked.status).toBe(201);
  });

  it("share: reading the token back is closed to scoped and read-only tokens, open to a writer", async () => {
    const { app, admin, writer, reader } = setup();
    const note = await createNote(app, writer, "# Shared\n\nbody", "secret");
    const created = await app.request(`/api/v1/pages/${note.id}/share`, { method: "POST", headers: writer });
    expect(created.status).toBe(201);

    const scoped = await mintToken(app, admin, { agent_id: "scoped-reader", role: "write", allowed_folders: ["work"] });
    const commenter = await mintToken(app, admin, { agent_id: "commenter", role: "write", comment_only: true });
    for (const headers of [
      { Authorization: `Bearer ${scoped}` },
      { Authorization: `Bearer ${commenter}` },
    ]) {
      const res = await app.request(`/api/v1/pages/${note.id}/share`, { headers });
      expect(res.status).toBe(403);
      expect((await asJson(res)).error).toBe("ERR|folder_scope_denied");
    }

    const readRes = await app.request(`/api/v1/pages/${note.id}/share`, { headers: reader });
    expect(readRes.status).toBe(200);
    const readBody = await asJson(readRes);
    expect(readBody.shared).toBe(true);
    expect(readBody.token).toBeUndefined();
    expect(readBody.path).toBeUndefined();

    const writerRes = await asJson(await app.request(`/api/v1/pages/${note.id}/share`, { headers: writer }));
    expect(writerRes.token).toMatch(/^shr_/);
  });

  it("share: revoking a link obeys the same scope as creating one", async () => {
    const { app, admin, writer } = setup();
    const note = await createNote(app, writer, "# Shared\n\nbody", "secret");
    expect((await app.request(`/api/v1/pages/${note.id}/share`, { method: "POST", headers: writer })).status).toBe(201);

    const scopedAdmin = await mintToken(app, admin, { agent_id: "scoped-admin", role: "admin", allowed_folders: ["allowed"] });
    const SA = { Authorization: `Bearer ${scopedAdmin}`, "Content-Type": "application/json" };
    const denied = await app.request(`/api/v1/pages/${note.id}/share`, { method: "DELETE", headers: SA });
    expect(denied.status).toBe(403);
    expect((await asJson(await app.request(`/api/v1/pages/${note.id}/share`, { headers: writer }))).shared).toBe(true);

    const revoked = await app.request(`/api/v1/pages/${note.id}/share`, { method: "DELETE", headers: writer });
    expect(revoked.status).toBe(200);
    expect((await asJson(revoked)).revoked).toBe(1);
  });

  it("purge: a scoped admin token cannot destroy a note outside its folders", async () => {
    const { app, admin, writer } = setup();
    const secret = await createNote(app, writer, "# Untouchable\n\nbody", "secret");
    const allowed = await createNote(app, writer, "# Mine\n\nbody", "allowed");
    const scopedAdmin = await mintToken(app, admin, { agent_id: "scoped-admin", role: "admin", allowed_folders: ["allowed"] });
    const SA = { Authorization: `Bearer ${scopedAdmin}`, "Content-Type": "application/json" };

    const denied = await app.request(`/api/v1/pages/${secret.id}?hard=true`, { method: "DELETE", headers: SA });
    expect(denied.status).toBe(403);
    expect((await asJson(denied)).error).toBe("ERR|folder_scope_denied");
    expect((await app.request(`/api/v1/pages/${secret.id}`, { headers: writer })).status).toBe(200);

    const purged = await app.request(`/api/v1/pages/${allowed.id}?hard=true`, { method: "DELETE", headers: SA });
    expect(purged.status).toBe(200);
    expect((await asJson(purged)).status).toBe("purged");
  });

  it("restore and reindex: both writes obey the folder scope and the lock", async () => {
    const { app, admin, writer } = setup();
    const secret = await createNote(app, writer, "# Secret\n\nbody", "secret");
    const inside = await createNote(app, writer, "# Inside\n\ntext", "work");
    const scoped = await mintToken(app, admin, { agent_id: "cursor-fe", role: "write", allowed_folders: ["work"] });
    const S = { Authorization: `Bearer ${scoped}`, "Content-Type": "application/json" };

    expect((await app.request(`/api/v1/pages/${secret.id}`, { method: "DELETE", headers: writer })).status).toBe(200);
    const restoreDenied = await app.request(`/api/v1/pages/${secret.id}/restore`, { method: "POST", headers: S });
    expect(restoreDenied.status).toBe(403);
    expect((await asJson(restoreDenied)).error).toBe("ERR|folder_scope_denied");

    const commenter = await mintToken(app, admin, { agent_id: "commenter", role: "write", comment_only: true });
    const commenterRestore = await app.request(`/api/v1/pages/${secret.id}/restore`, {
      method: "POST",
      headers: { Authorization: `Bearer ${commenter}`, "Content-Type": "application/json" },
    });
    expect(commenterRestore.status).toBe(403);

    const human = await humanToken(app, admin);
    const H = { Authorization: `Bearer ${human}`, "Content-Type": "application/json" };
    expect((await app.request(`/api/v1/pages/${secret.id}/restore`, { method: "POST", headers: H })).status).toBe(200);
    expect((await app.request(`/api/v1/pages/${secret.id}/reindex`, { method: "POST", headers: S })).status).toBe(403);
    expect((await app.request(`/api/v1/pages/${inside.id}/reindex`, { method: "POST", headers: S })).status).toBe(200);

    expect((await app.request(`/api/v1/pages/${inside.id}/lock`, { method: "POST", headers: H })).status).toBe(200);
    const lockedReindex = await app.request(`/api/v1/pages/${inside.id}/reindex`, { method: "POST", headers: S });
    expect(lockedReindex.status).toBe(423);
    expect((await asJson(lockedReindex)).error).toBe("ERR|note_locked");
  });

  it("insight: generating and clearing one is a note write, not a free side channel", async () => {
    const { app, admin, writer } = setup();
    const secret = await createNote(app, writer, "# Secret\n\nsecret body", "secret");
    const inside = await createNote(app, writer, "# Inside\n\ntext", "work");
    const scoped = await mintToken(app, admin, { agent_id: "cursor-fe", role: "write", allowed_folders: ["work"] });
    const S = { Authorization: `Bearer ${scoped}`, "Content-Type": "application/json" };

    const denied = await app.request("/api/v1/app/insights", {
      method: "POST",
      headers: S,
      body: JSON.stringify({ memo_id: secret.id }),
    });
    expect(denied.status).toBe(403);
    expect((await asJson(denied)).error).toBe("ERR|folder_scope_denied");

    const ok = await app.request("/api/v1/app/insights", {
      method: "POST",
      headers: S,
      body: JSON.stringify({ memo_id: inside.id }),
    });
    expect(ok.status).toBe(200);

    const clearDenied = await app.request(`/api/v1/pages/${secret.id}/insight`, { method: "DELETE", headers: S });
    expect(clearDenied.status).toBe(403);
    const clearOk = await app.request(`/api/v1/pages/${inside.id}/insight`, { method: "DELETE", headers: S });
    expect(clearOk.status).toBe(200);
  });

  it("MCP ingest_note: a comment-only or scoped token cannot create a note through the side door", async () => {
    const { app, admin } = setup();
    const commenter = await mintToken(app, admin, { agent_id: "commenter", role: "write", comment_only: true });
    const scoped = await mintToken(app, admin, { agent_id: "cursor-fe", role: "write", allowed_folders: ["work"] });
    const rpc = (token: string) => ({
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name: "ingest_note", arguments: { content: "# Smuggled\n\nbody" } },
      }),
    });

    const commentOnly = await asJson(await app.request("/api/v1/mcp", rpc(commenter)));
    expect(commentOnly.error.code).toBe(-32003);
    expect(commentOnly.error.data).toBe("ERR|comment_only_token");

    const scopedRes = await asJson(await app.request("/api/v1/mcp", rpc(scoped)));
    expect(scopedRes.error.code).toBe(-32003);
    expect(scopedRes.error.data).toBe("ERR|folder_scope_denied");
  });

  it("ingest dedup: an identical body outside the scope neither merges tags nor restores the note", async () => {
    const { app, admin, writer } = setup();
    const secret = await createNote(app, writer, "# Twin\n\nsame bytes", "secret");
    expect((await app.request(`/api/v1/pages/${secret.id}`, { method: "DELETE", headers: writer })).status).toBe(200);
    const scoped = await mintToken(app, admin, { agent_id: "cursor-fe", role: "write", allowed_folders: ["allowed"] });
    const S = { Authorization: `Bearer ${scoped}`, "Content-Type": "application/json" };

    const denied = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: S,
      body: JSON.stringify({ content: "# Twin\n\nsame bytes", folder: "allowed", tags: ["stolen"] }),
    });
    expect(denied.status).toBe(403);
    expect((await asJson(denied)).error).toBe("ERR|folder_scope_denied");
    // The note stayed in the trash with its tags untouched.
    expect((await app.request(`/api/v1/pages/${secret.id}`, { headers: writer })).status).toBe(404);
  });

  it("export: a scoped token's ZIP holds its own subtree only", async () => {
    const { app, admin, writer } = setup();
    await createNote(app, writer, "# Work Note\n\nwork body", "work");
    await createNote(app, writer, "# Work Sub\n\nsub body", "work/sub");
    await createNote(app, writer, "# Secret Note\n\nsecret body", "secret");
    const scoped = await mintToken(app, admin, { agent_id: "cursor-fe", role: "read", allowed_folders: ["work"] });
    const S = { Authorization: `Bearer ${scoped}` };

    const zip = await app.request("/api/v1/export/obsidian", { headers: S });
    expect(zip.status).toBe(200);
    const entries = unzip(new Uint8Array(await zip.arrayBuffer()));
    const names = [...entries.keys()];
    expect(names.some((name) => name.includes("Work Note"))).toBe(true);
    expect(names.some((name) => name.includes("Work Sub"))).toBe(true);
    expect(names.some((name) => name.includes("Secret"))).toBe(false);
    const manifest = JSON.parse(entries.get("_braidlog/manifest.json") ?? "{}");
    expect(manifest.note_count).toBe(2);

    // An unscoped reader still gets the whole workspace.
    const all = unzip(new Uint8Array(await (await app.request("/api/v1/export/obsidian", { headers: writer })).arrayBuffer()));
    expect(JSON.parse(all.get("_braidlog/manifest.json") ?? "{}").note_count).toBe(3);
  });

  it("graph sync: scoped tokens are refused and an unknown note id no longer writes a dead edge", async () => {
    const { app, admin, writer } = setup();
    const note = await createNote(app, writer, "# Anchor\n\nbody");
    const scoped = await mintToken(app, admin, { agent_id: "cursor-fe", role: "write", allowed_folders: ["work"] });
    const S = { Authorization: `Bearer ${scoped}`, "Content-Type": "application/json" };

    const denied = await app.request("/api/v1/graph/sync", {
      method: "POST",
      headers: S,
      body: JSON.stringify({ edges: [{ src: "car:1", rel: "x", dst: "2" }] }),
    });
    expect(denied.status).toBe(403);

    const dead = await app.request("/api/v1/graph/sync", {
      method: "POST",
      headers: writer,
      body: JSON.stringify({ edges: [{ src: crypto.randomUUID(), rel: "topic", dst: "ghost" }] }),
    });
    expect(dead.status).toBe(400);
    expect((await asJson(dead)).error).toBe("ERR|unknown_graph_endpoint");

    // Custom entities and real note ids still work — the temporal graph is not only notes.
    const ok = await app.request("/api/v1/graph/sync", {
      method: "POST",
      headers: writer,
      body: JSON.stringify({
        edges: [
          { src: "car:101", rel: "price", dst: "1850", cardinality: "single" },
          { src: note.id, rel: "topic", dst: "car:101" },
        ],
      }),
    });
    expect(ok.status).toBe(200);
    expect((await asJson(ok)).inserted).toBe(2);
  });
});

describe("Batch 5 — races, publish lifecycle and typed bodies", () => {
  it("share link: ten simultaneous creations share one token and none answers 500", async () => {
    const { app, writer } = setup();
    const note = await createNote(app, writer, "# Race\n\nbody");
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => app.request(`/api/v1/pages/${note.id}/share`, { method: "POST", headers: writer })),
    );
    const statuses = responses.map((res) => res.status);
    expect(statuses.filter((status) => status >= 500)).toEqual([]);
    const bodies = await Promise.all(responses.map((res) => asJson(res)));
    expect(new Set(bodies.map((body) => body.token)).size).toBe(1);
  });

  it("blog settings: ten simultaneous first visits answer 200 and keep one singleton row", async () => {
    const { app, storage } = setup();
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, index) => app.request(index % 2 === 0 ? "/blog" : "/en/blog")),
    );
    expect(responses.map((res) => res.status).filter((status) => status !== 200)).toEqual([]);
    const rows = await storage.query<{ c: number }>("SELECT COUNT(*) AS c FROM blog_settings");
    expect(rows[0].c).toBe(1);
  });

  it("newsletter: ten simultaneous subscriptions for one address store one row and no 500", async () => {
    const { app, storage } = setup();
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        app.request("/api/v1/blog/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "race@example.com" }),
        }),
      ),
    );
    expect(responses.map((res) => res.status).filter((status) => status >= 500)).toEqual([]);
    const rows = await storage.query<{ c: number }>("SELECT COUNT(*) AS c FROM blog_subscribers WHERE email = ?", [
      "race@example.com",
    ]);
    expect(rows[0].c).toBe(1);
  });

  it("publish lifecycle: trash → restore puts the post back, and a re-ingest restore can republish", async () => {
    const { app, admin, writer } = setup();
    const human = await humanToken(app, admin);
    const H = { Authorization: `Bearer ${human}`, "Content-Type": "application/json" };
    const note = await createNote(app, writer, "# Lifecycle\n\n체류형 글 본문입니다. 발행 수명주기 점검.");

    const published = await app.request("/api/v1/public-posts/publish", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ memo_id: note.id, slug: "lifecycle-post" }),
    });
    expect(published.status).toBe(201);
    expect((await app.request("/p/lifecycle-post")).status).toBe(200);

    expect((await app.request(`/api/v1/pages/${note.id}`, { method: "DELETE", headers: H })).status).toBe(200);
    expect((await app.request("/p/lifecycle-post")).status).toBe(404);

    expect((await app.request(`/api/v1/pages/${note.id}/restore`, { method: "POST", headers: H })).status).toBe(200);
    // Restoring revives the post instead of leaving a dead link and a 409 waiting.
    expect((await app.request("/p/lifecycle-post")).status).toBe(200);
    const again = await app.request("/api/v1/public-posts/publish", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ memo_id: note.id }),
    });
    expect(again.status).toBe(409);
    expect((await asJson(again)).error).toBe("ERR|already_published");

    // The other door: a trashed note restored through the dedup ingest leaves a `deleted` row,
    // and publishing it again revives that row rather than 409ing on UNIQUE(memo_id).
    expect((await app.request(`/api/v1/pages/${note.id}`, { method: "DELETE", headers: H })).status).toBe(200);
    expect(
      (
        await app.request("/api/v1/ingest", {
          method: "POST",
          headers: H,
          body: JSON.stringify({ content: "# Lifecycle\n\n체류형 글 본문입니다. 발행 수명주기 점검." }),
        })
      ).status,
    ).toBe(200);
    const revived = await app.request("/api/v1/public-posts/publish", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ memo_id: note.id, slug: "lifecycle-post" }),
    });
    expect(revived.status).toBe(201);
    expect((await app.request("/p/lifecycle-post")).status).toBe(200);
  });

  it("/app/insights: a non-string memo_id or content is a 400, never a 500", async () => {
    const { app, writer } = setup();
    for (const body of [
      { memo_id: -1 },
      { memo_id: 1.5 },
      { memo_id: 1e18 },
      { memo_id: true },
      { memo_id: [] },
      { memo_id: {} },
      { content: 1 },
      { content: [] },
      { content: true },
    ]) {
      const res = await app.request("/api/v1/app/insights", {
        method: "POST",
        headers: writer,
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
      expect((await asJson(res)).error).toBe("ERR|invalid_body");
    }
    const okRes = await app.request("/api/v1/app/insights", {
      method: "POST",
      headers: writer,
      body: JSON.stringify({ content: "# Fine\n\nreal text" }),
    });
    expect(okRes.status).toBe(200);
  });

  it("/public-posts/unpublish: a boolean selector is a 400 instead of a binder crash", async () => {
    const { app, admin } = setup();
    const human = await humanToken(app, admin);
    const H = { Authorization: `Bearer ${human}`, "Content-Type": "application/json" };
    for (const body of [{ memo_id: true }, { post_id: true }, { slug: true }, { memo_id: {} }, { memo_id: 1.5 }]) {
      const res = await app.request("/api/v1/public-posts/unpublish", {
        method: "POST",
        headers: H,
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
      expect((await asJson(res)).error).toBe("ERR|invalid_body");
    }
  });

  it("RSS: title and description carry text, not raw HTML, exactly as SSR escapes them", () => {
    const settings = { id: 1, ...DEFAULT_BLOG_SETTINGS, updated_at: "2026-12-13T00:00:00Z" };
    const post = {
      id: "p1",
      memo_id: "m1",
      slug: "feed-post",
      title: "Feed </script><script>alert(1)</script> ]]",
      content_md: "본문",
      excerpt_md: 'Excerpt <script>alert(5)</script> & "quoted" <i>ital</i>',
      og_video_url: null,
      og_image_url: null,
      series_id: null,
      series_part: null,
      series_total: null,
      status: "normal" as const,
      published_at: "2026-12-13T00:00:00Z",
      published_by: "human",
      last_synced_at: "2026-12-13T00:00:00Z",
      canonical_url: null,
      hreflang_en_url: null,
    };
    const rss = generateRssXml([post] as never, settings as never, "https://blog.example");
    expect(rss).not.toContain("<script>alert(5)</script>");
    expect(rss).not.toContain("<script>alert(1)</script>");
    expect(rss).not.toContain("<i>ital</i>");
    // The script's own body goes with its tag; the words around it stay words.
    expect(rss).toContain("<![CDATA[Excerpt & \"quoted\" ital]]>");
    expect(rss).toContain("Feed");
  });
});
