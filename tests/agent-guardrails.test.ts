// Batch 4 guardrails: human lock, edit reasons, token scope, @mention inbox.
//
// These run against the same Node SQLite harness as the contract suite, so a guard that passes
// here is the guard the local server and the Worker share.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSupernoteApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

const asJson = (r: Response) => r.json() as Promise<any>;

function setup(opts?: { readOnlyDemo?: boolean }) {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createSupernoteApp({
    storage,
    buildSha: "guardrail-test",
    readOnlyDemo: opts?.readOnlyDemo,
    bootstrapTokens: {
      "tok-admin": { agentId: "owner", role: "admin" },
      "tok-write": { agentId: "rina-main", role: "write" },
    },
    humanActors: "podobong",
  });
  const admin = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
  const writer = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  return { app, storage, admin, writer };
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

/** A signed-in person's `bl_h_...` token — the only identity that may lock a note. */
async function humanToken(app: ReturnType<typeof setup>["app"], admin: Record<string, string>): Promise<string> {
  const created = await app.request("/api/v1/auth/users", {
    method: "POST",
    headers: admin,
    body: JSON.stringify({ username: "podobong", password: "guardrail-pass-1", agent_id: "podobong", role: "admin" }),
  });
  expect([200, 201]).toContain(created.status);
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "podobong", password: "guardrail-pass-1" }),
  });
  expect(login.status).toBe(200);
  return ((await asJson(login)) as { token: string }).token;
}

async function createNote(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, content: string, folder?: string) {
  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers,
    body: JSON.stringify({ content, ...(folder === undefined ? {} : { folder }) }),
  });
  expect(res.status).toBe(201);
  return (await asJson(res)) as { id: string; version: number };
}

describe("Batch 4 — human lock and edit reasons", () => {
  it("R2: a locked note refuses agent writes, still takes comments, and only a person can unlock", async () => {
    const { app, admin, writer } = setup();
    const note = await createNote(app, writer, "# Confirmed\n\nfrozen text");
    const human = await humanToken(app, admin);
    const H = { Authorization: `Bearer ${human}`, "Content-Type": "application/json" };

    expect((await app.request(`/api/v1/pages/${note.id}/lock`, { method: "POST", headers: writer })).status).toBe(403);
    const locked = await app.request(`/api/v1/pages/${note.id}/lock`, { method: "POST", headers: H });
    expect(locked.status).toBe(200);
    const lockedBody = await asJson(locked);
    expect(lockedBody.locked).toBe(true);
    expect(lockedBody.locked_by).toBe("podobong");

    const write = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: writer,
      body: JSON.stringify({ expected_version: 1, content_md: "# Confirmed\n\nagent rewrite" }),
    });
    expect(write.status).toBe(423);
    const refusal = await asJson(write);
    expect(refusal.error).toBe("ERR|note_locked");
    expect(refusal.next_action).toContain("/comments");

    const patch = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PATCH",
      headers: writer,
      body: JSON.stringify({ folder: "moved" }),
    });
    expect(patch.status).toBe(423);

    const comment = await app.request(`/api/v1/pages/${note.id}/comments`, {
      method: "POST",
      headers: writer,
      body: JSON.stringify({ content: "Change proposal: retitle to Confirmed v2" }),
    });
    expect(comment.status).toBe(201);

    const humanEdit = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ expected_version: 1, content_md: "# Confirmed\n\nhuman edit", edit_reason: "typo" }),
    });
    expect(humanEdit.status).toBe(200);
    const page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: H }));
    expect(page.locked).toBe(true);

    const unlock = await app.request(`/api/v1/pages/${note.id}/unlock`, { method: "POST", headers: H });
    expect(unlock.status).toBe(200);
    expect((await asJson(unlock)).locked).toBe(false);

    const after = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: writer,
      body: JSON.stringify({ expected_version: 2, content_md: "# Confirmed\n\nagent edit again" }),
    });
    expect(after.status).toBe(200);
  });

  it("R2b: READ_ONLY_DEMO refuses /lock and every other new write", async () => {
    const { app, admin } = setup({ readOnlyDemo: true });
    // No note is created here: ingest is itself a write, and the demo must refuse it first.
    const res = await app.request("/api/v1/pages/any-note/lock", { method: "POST", headers: admin });
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("ERR|demo_read_only");
    const ack = await app.request("/api/v1/inbox/ack", {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ memo_id: "any-note" }),
    });
    expect(ack.status).toBe(403);
    expect(await ack.text()).toBe("ERR|demo_read_only");
  });

  it("R1: a 409 carries capped block detail when asked for JSON, and edit_reason is stored", async () => {
    const { app, admin, writer } = setup();
    const note = await createNote(app, writer, "# Long\n\noriginal body");
    const human = await humanToken(app, admin);
    void human;
    const v2 = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: writer,
      body: JSON.stringify({
        expected_version: 1,
        content_md: "# Long\n\nedited body\n\n## Added\n\nmore words",
        edit_reason: "Add the missing section",
      }),
    });
    expect(v2.status).toBe(200);

    const stale = await app.request(`/api/v1/pages/${note.id}?format=json`, {
      method: "PUT",
      headers: writer,
      body: JSON.stringify({ expected_version: 1, content_md: "# Long\n\nstale writer" }),
    });
    expect(stale.status).toBe(409);
    const conflict = await asJson(stale);
    expect(conflict.error).toBe("ERR|version_conflict");
    expect(conflict.current_version).toBe(2);
    expect(conflict.expected_version).toBe(1);
    expect(conflict.last_edit_reason).toBe("Add the missing section");
    expect(conflict.diff_bytes).toBeLessThanOrEqual(2048);
    expect(conflict.next_action).toContain("expected_version=2");

    // The default answer stays the plain line every existing client parses.
    const plain = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: writer,
      body: JSON.stringify({ expected_version: 1, content_md: "# Long\n\nstale writer" }),
    });
    expect(await plain.text()).toBe("ERR|version_conflict");

    const history = await asJson(await app.request(`/api/v1/pages/${note.id}/history`, { headers: writer }));
    expect(history.items[0].edit_reason).toBe("Add the missing section");

    const tooLong = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: writer,
      body: JSON.stringify({ expected_version: 2, content_md: "# Long\n\nx", edit_reason: "x".repeat(161) }),
    });
    expect(tooLong.status).toBe(400);
    expect(await tooLong.text()).toBe("ERR|invalid_edit_reason");
  });
});

describe("Batch 4 — token scope", () => {
  it("R4: allowed_folders admits descendants only, and never a prefix lookalike or a move out of scope", async () => {
    const { app, admin, writer } = setup();
    const scoped = await mintToken(app, admin, { agent_id: "cursor-fe", role: "write", allowed_folders: ["work"] });
    const S = { Authorization: `Bearer ${scoped}`, "Content-Type": "application/json" };

    const ok = await createNote(app, S, "# Scoped\n\ninside work/sub", "work/sub");
    expect(ok.id).toBeTruthy();
    for (const folder of ["workshop", ""]) {
      const denied = await app.request("/api/v1/ingest", {
        method: "POST",
        headers: S,
        body: JSON.stringify({ content: `# Outside\n\n${folder || "root"}`, folder }),
      });
      expect(denied.status).toBe(403);
      expect((await asJson(denied)).error).toBe("ERR|folder_scope_denied");
    }
    const traversal = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: S,
      body: JSON.stringify({ content: "# Bad\n\npath", folder: "work/../secret" }),
    });
    expect(traversal.status).toBe(400);

    const secret = await createNote(app, writer, "# Secret\n\nnot yours", "secret");
    const move = await app.request(`/api/v1/pages/${secret.id}`, {
      method: "PATCH",
      headers: S,
      body: JSON.stringify({ folder: "work/stolen" }),
    });
    expect(move.status).toBe(403);
    expect((await asJson(move)).error).toBe("ERR|folder_scope_denied");

    const listed = await asJson(await app.request("/api/v1/tokens", { headers: admin }));
    const row = listed.items.find((item: { agent_id: string }) => item.agent_id === "cursor-fe");
    expect(row.allowed_folders).toEqual(["work"]);
  });

  it("R4b: comment_only may comment but never edit or ingest", async () => {
    const { app, admin, writer } = setup();
    const note = await createNote(app, writer, "# Discuss\n\nbody");
    const token = await mintToken(app, admin, { agent_id: "reviewer", role: "write", comment_only: true });
    const R = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const ingest = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: R,
      body: JSON.stringify({ content: "# Nope\n\nbody" }),
    });
    expect(ingest.status).toBe(403);
    expect((await asJson(ingest)).error).toBe("ERR|comment_only_token");

    const put = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: R,
      body: JSON.stringify({ expected_version: 1, content_md: "# Discuss\n\nedited" }),
    });
    expect(put.status).toBe(403);
    expect((await asJson(put)).error).toBe("ERR|comment_only_token");

    const comment = await app.request(`/api/v1/pages/${note.id}/comments`, {
      method: "POST",
      headers: R,
      body: JSON.stringify({ content: "@rina-main please apply the rename" }),
    });
    expect(comment.status).toBe(201);
  });
});

describe("Batch 4 — @mention inbox", () => {
  it("R3: only active actors are mentioned, TOON inbox is readable, and ack survives an edit", async () => {
    const { app, storage, admin, writer } = setup();
    const claude = await mintToken(app, admin, { agent_id: "claude", role: "write" });
    const C = { Authorization: `Bearer ${claude}`, "Content-Type": "application/json" };
    const note = await createNote(
      app,
      writer,
      "# Pricing\n\n@claude 무료 티어 한도 검토 부탁\n\ndev@claude.com and @cf/meta/llama are noise, @ghost-user too.\n\n```\n@claude inside code\n```",
    );

    const rows = await storage.query<{ target_actor: string; snippet: string }>(
      "SELECT target_actor, snippet FROM mentions WHERE memo_id = ?",
      [note.id],
    );
    expect(rows.map((row) => row.target_actor)).toEqual(["claude"]);
    expect(rows[0].snippet).toContain("@claude");

    const anon = await app.request("/api/v1/inbox?format=toon");
    expect(anon.status).toBe(401);
    const inbox = await app.request("/api/v1/inbox?format=toon", { headers: C });
    expect(inbox.status).toBe(200);
    const text = await inbox.text();
    expect(text.split("\n")[0]).toContain("mode=inbox|actor=claude|total=1");
    expect(text).toContain("mention|");
    expect(text).toContain("Pricing");

    const ack = await app.request("/api/v1/inbox/ack", {
      method: "POST",
      headers: C,
      body: JSON.stringify({ memo_id: note.id }),
    });
    expect(ack.status).toBe(200);
    expect((await asJson(ack)).acked).toBe(1);
    const again = await app.request("/api/v1/inbox/ack", {
      method: "POST",
      headers: C,
      body: JSON.stringify({ memo_id: note.id }),
    });
    expect((await asJson(again)).acked).toBe(0);

    // A typo fix keeps the same mention: read_at must stay, or the inbox re-notifies on every edit.
    const edit = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: writer,
      body: JSON.stringify({
        expected_version: 1,
        content_md: "# Pricing\n\n@claude 무료 티어 한도 재검토 부탁\n\ndev@claude.com and @cf/meta/llama are noise, @ghost-user too.",
      }),
    });
    expect(edit.status).toBe(200);
    const after = await storage.query<{ read_at: string | null }>(
      "SELECT read_at FROM mentions WHERE memo_id = ? AND target_actor = 'claude'",
      [note.id],
    );
    expect(after).toHaveLength(1);
    expect(after[0].read_at).not.toBeNull();
    const inboxAfter = await asJson(await app.request("/api/v1/inbox", { headers: C }));
    expect(inboxAfter.total).toBe(0);

    // Removing the mention removes the row.
    const removed = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: writer,
      body: JSON.stringify({ expected_version: 2, content_md: "# Pricing\n\nno mentions here" }),
    });
    expect(removed.status).toBe(200);
    const left = await storage.query("SELECT id FROM mentions WHERE memo_id = ?", [note.id]);
    expect(left).toHaveLength(0);
  });
});
