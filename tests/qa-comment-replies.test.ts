/**
 * 2026-12-22 — one-level comment replies (`comments.parent_id`).
 *
 * Covers the agreed spec on the real Node SQLite app:
 *   - POST without parent_id stays a top-level comment (parent_id null) — 100% compatible;
 *   - a reply carries parent_id = the top-level comment id + parent_author;
 *   - a reply to a reply is flattened to the thread root and the targeted author is kept as an
 *     @mention in the body (and reaches that author's inbox);
 *   - parent_id must be a comment on the same note → 400 ERR|invalid_parent otherwise;
 *   - GET list/single include parent_id + parent_author, incremental `since` keeps working;
 *   - deleting a top-level comment takes its replies with it;
 *   - MCP add_comment / list_comments follow the same rules.
 */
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
    buildSha: "comment-replies-test",
    bootstrapTokens: {
      "tok-admin": { agentId: "owner", role: "admin" },
      "tok-write": { agentId: "rina-main", role: "write" },
      "tok-other": { agentId: "muse", role: "write" },
      "tok-read": { agentId: "reader", role: "read" },
    },
    humanActors: "podobong",
  });
  const admin = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
  const write = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const other = { Authorization: "Bearer tok-other", "Content-Type": "application/json" };
  const read = { Authorization: "Bearer tok-read" };
  return { app, storage, admin, write, other, read };
}

async function seedNote(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, content: string) {
  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers,
    body: JSON.stringify({ content }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string };
}

function rpc(method: string, params?: unknown) {
  return { jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) };
}

async function mcp(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, body: unknown) {
  const res = await app.request("/api/v1/mcp", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return asJson(res);
}

async function callTool(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, name: string, args: unknown) {
  const res = await mcp(app, headers, rpc("tools/call", { name, arguments: args }));
  const text = res.result?.content?.[0]?.text;
  return { res, data: text ? JSON.parse(text) : null };
}

describe("comment replies — one-level threads (parent_id)", () => {
  it("adds comments.parent_id via the migration and the runtime ensure path", async () => {
    const migration = readFileSync(new URL("../migrations/0015_comment_replies.sql", import.meta.url), "utf8");
    expect(migration).toContain("ALTER TABLE comments ADD COLUMN parent_id TEXT NULL");
    expect(migration).toContain("idx_comments_parent");
    const { storage } = setup();
    const cols = await storage.query<{ name: string }>("PRAGMA table_info(comments)");
    expect(cols.map((c) => c.name)).toContain("parent_id");
  });

  it("keeps top-level comments compatible and stores replies under the top-level id", async () => {
    const { app, write } = setup();
    const note = await seedNote(app, write, "# 댓글 테스트\n\n본문");

    // Old-style call: no parent_id → top-level, parent_id null.
    const topRes = await app.request(`/api/v1/pages/${note.id}/comments`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content: "최상위 댓글" }),
    });
    expect(topRes.status).toBe(201);
    const top = (await asJson(topRes)) as any;
    expect(top.comment.parent_id).toBeNull();
    expect(top.comment.parent_author).toBeNull();

    // Reply → parent_id = top comment id, parent_author = its author.
    const replyRes = await app.request(`/api/v1/pages/${note.id}/comments`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content: "첫 답글", parent_id: top.comment.id }),
    });
    expect(replyRes.status).toBe(201);
    const reply = (await asJson(replyRes)) as any;
    expect(reply.comment.parent_id).toBe(top.comment.id);
    expect(reply.comment.parent_author).toBe("rina-main");
    expect(reply.comment.content).toBe("첫 답글");

    // List carries parent_id and parent_author for both rows.
    const list = (await asJson(await app.request(`/api/v1/pages/${note.id}/comments`, { headers: write }))) as any;
    expect(list.items).toHaveLength(2);
    expect(list.items[0]).toMatchObject({ content: "최상위 댓글", parent_id: null, parent_author: null });
    expect(list.items[1]).toMatchObject({ content: "첫 답글", parent_id: top.comment.id, parent_author: "rina-main" });

    // Single read carries them too.
    const single = (await asJson(await app.request(`/api/v1/comments/${reply.comment.id}`, { headers: write }))) as any;
    expect(single.comment.parent_id).toBe(top.comment.id);
    expect(single.comment.parent_author).toBe("rina-main");
  });

  it("flattens a reply to a reply to the thread root and keeps the targeted author as an @mention", async () => {
    const { app, admin, write, storage } = setup();
    // Mint muse's token so it is a known mention actor (agent_tokens), like a real agent.
    const minted = await app.request("/api/v1/tokens", {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ agent_id: "muse", role: "write" }),
    });
    expect(minted.status).toBe(201);
    const other = { Authorization: `Bearer ${((await asJson(minted)) as { token: string }).token}`, "Content-Type": "application/json" };
    const note = await seedNote(app, write, "# 스레드 평탄화\n\n본문");

    const top = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/comments`, {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content: "루트 댓글" }),
      }),
    )) as any;
    const firstReply = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/comments`, {
        method: "POST",
        headers: other,
        body: JSON.stringify({ content: "뮤즈의 답글", parent_id: top.comment.id }),
      }),
    )) as any;

    // rina-main replies to muse's reply: stored under the root, muse is @mentioned in the body.
    const nested = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/comments`, {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content: "뮤즈에게 다시", parent_id: firstReply.comment.id }),
      }),
    )) as any;
    expect(nested.comment.parent_id).toBe(top.comment.id);
    expect(nested.comment.parent_author).toBe("rina-main");
    expect(nested.comment.content).toBe("@muse 뮤즈에게 다시");

    // No 2-level row exists in storage.
    const rows = await storage.query<{ id: string; parent_id: string | null }>("SELECT id, parent_id FROM comments");
    expect(rows.every((r) => r.parent_id === null || r.parent_id === top.comment.id)).toBe(true);
    expect(rows.filter((r) => r.parent_id === top.comment.id)).toHaveLength(2);

    // The flattened @mention reached muse's inbox.
    const inbox = (await asJson(await app.request("/api/v1/inbox", { headers: other }))) as any;
    const items = (inbox.items ?? inbox.mentions ?? inbox.inbox ?? []) as Array<Record<string, unknown>>;
    const mention = items.find(
      (item) => item.kind === "mention" && item.from_actor === "rina-main" && String(item.snippet ?? "").includes("뮤즈에게 다시"),
    );
    expect(mention).toBeTruthy();

    // If the writer already mentions the target, it is not doubled.
    const again = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/comments`, {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content: "@muse 이미 멘션함", parent_id: firstReply.comment.id }),
      }),
    )) as any;
    expect(again.comment.content).toBe("@muse 이미 멘션함");
  });

  it("rejects an invalid parent_id: unknown id, another note's comment, or a non-string", async () => {
    const { app, write } = setup();
    const note = await seedNote(app, write, "# 엄마 노트\n\n본문");
    const otherNote = await seedNote(app, write, "# 다른 노트\n\n본문");
    const foreign = (await asJson(
      await app.request(`/api/v1/pages/${otherNote.id}/comments`, {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content: "다른 노트 댓글" }),
      }),
    )) as any;

    for (const parent_id of ["00000000-0000-0000-0000-000000000000", foreign.comment.id, 123, { id: "x" }]) {
      const res = await app.request(`/api/v1/pages/${note.id}/comments`, {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content: "잘못된 답글", parent_id }),
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toBe("ERR|invalid_parent");
    }
    // Empty string / null behave like "no parent" (top-level) for compatibility.
    for (const parent_id of ["", null]) {
      const res = await app.request(`/api/v1/pages/${note.id}/comments`, {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content: "최상위로", parent_id }),
      });
      expect(res.status).toBe(201);
      expect(((await asJson(res)) as any).comment.parent_id).toBeNull();
    }
    const list = (await asJson(await app.request(`/api/v1/pages/${note.id}/comments`, { headers: write }))) as any;
    expect(list.items).toHaveLength(2);
  });

  it("keeps the incremental `since` read and view=summary working with parent fields", async () => {
    const { app, write } = setup();
    const note = await seedNote(app, write, "# 증분 읽기\n\n본문");
    const top = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/comments`, {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content: "댓글 하나" }),
      }),
    )) as any;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const reply = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/comments`, {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content: "답글 " + "가".repeat(260), parent_id: top.comment.id }),
      }),
    )) as any;

    const cursor = `${top.comment.created_at}|${top.comment.id}`;
    const delta = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/comments?since=${encodeURIComponent(cursor)}`, { headers: write }),
    )) as any;
    expect(delta.items).toHaveLength(1);
    expect(delta.items[0].id).toBe(reply.comment.id);
    expect(delta.items[0].parent_id).toBe(top.comment.id);
    expect(delta.items[0].parent_author).toBe("rina-main");

    const summary = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/comments?since=${encodeURIComponent(cursor)}&view=summary`, { headers: write }),
    )) as any;
    expect(summary.items[0].content.length).toBe(200);
    expect(summary.items[0].parent_id).toBe(top.comment.id);
  });

  it("deletes a top-level comment together with its replies (a reply deletes alone)", async () => {
    const { app, write } = setup();
    const note = await seedNote(app, write, "# 삭제 연쇄\n\n본문");
    const top = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/comments`, {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content: "루트" }),
      }),
    )) as any;
    const r1 = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/comments`, {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content: "답글1", parent_id: top.comment.id }),
      }),
    )) as any;
    const r2 = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/comments`, {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content: "답글2", parent_id: top.comment.id }),
      }),
    )) as any;

    const delReply = await app.request(`/api/v1/comments/${r1.comment.id}`, { method: "DELETE", headers: write });
    expect(delReply.status).toBe(200);
    expect(((await asJson(delReply)) as any).deleted_replies).toBe(0);

    const delRoot = await app.request(`/api/v1/comments/${top.comment.id}`, { method: "DELETE", headers: write });
    expect(delRoot.status).toBe(200);
    expect(((await asJson(delRoot)) as any).deleted_replies).toBe(1);
    const after = (await asJson(await app.request(`/api/v1/pages/${note.id}/comments`, { headers: write }))) as any;
    expect(after.items).toHaveLength(0);
    expect(r2.comment.parent_id).toBe(top.comment.id);
  });

  it("MCP add_comment accepts parent_id (same validation + flattening) and list_comments returns it", async () => {
    const { app, write, other } = setup();
    const note = await seedNote(app, write, "# MCP 답글\n\n본문");

    const top = await callTool(app, write, "add_comment", { id: note.id, content: "MCP 루트" });
    expect(top.data.parent_id).toBeNull();
    const reply = await callTool(app, other, "add_comment", { id: note.id, content: "MCP 답글", parent_id: top.data.comment_id });
    expect(reply.data.parent_id).toBe(top.data.comment_id);
    expect(reply.data.parent_author).toBe("rina-main");
    const nested = await callTool(app, write, "add_comment", {
      id: note.id,
      content: "다시 뮤즈에게",
      parent_id: reply.data.comment_id,
    });
    expect(nested.data.parent_id).toBe(top.data.comment_id);
    expect(nested.data.parent_author).toBe("rina-main");

    const list = await callTool(app, write, "list_comments", { id: note.id, view: "full" });
    const items = list.data.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(3);
    const nestedRow = items.find((row) => row.id === nested.data.comment_id)!;
    expect(nestedRow.parent_id).toBe(top.data.comment_id);
    expect(nestedRow.parent_author).toBe("rina-main");
    expect(String(nestedRow.content)).toBe("@muse 다시 뮤즈에게");

    // Invalid parent through MCP → JSON-RPC error with data invalid_parent.
    const bad = await mcp(app, write, rpc("tools/call", { name: "add_comment", arguments: { id: note.id, content: "x", parent_id: "nope" } }));
    expect(bad.error?.code).toBe(-32602);
    expect(String(bad.error?.data)).toContain("invalid_parent");
  });
});
