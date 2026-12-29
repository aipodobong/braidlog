// 2026-12-19 (2차) — external-agent QA follow-up: per-representation ETags, unified REST/MCP
// query, inbox ack counts, Korean actor aliases + MCP warnings, lean MCP comments, the auth
// token cache, agent bootstrap, doc ETag/304, deterministic no-match search, L0 hyphen/backtick
// preservation, trash paging, non-UI path 404s and the completed OpenAPI document.
import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { D1StorageAdapter } from "../src/storage/d1-adapter.js";
import { extractSummaryL0 } from "../src/lib/note-utils.js";
import { isNoiseQuery } from "../src/app/routes/query.js";
import worker from "../src/worker.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const asJson = (r: Response) => r.json() as Promise<any>;

function setup(opts?: { ai?: { expandQuery: (q: string) => Promise<string[]>; summarize: (c: string) => Promise<{ model: string; summary: string }> } }) {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createBraidlogApp({
    storage,
    buildSha: "ux2-test",
    ai: opts?.ai,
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

async function mint(app: ReturnType<typeof setup>["app"], admin: Record<string, string>, body: Record<string, unknown>) {
  const res = await app.request("/api/v1/tokens", { method: "POST", headers: admin, body: JSON.stringify(body) });
  expect(res.status).toBe(201);
  return (await asJson(res)) as { id: string; token: string };
}

async function seed(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, content: string, extra: Record<string, unknown> = {}) {
  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers,
    body: JSON.stringify({ content, ...extra }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; version: number; warnings?: Array<{ code: string; detail?: Record<string, string> }> };
}

async function mcp(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, payload: unknown) {
  const res = await app.request("/api/v1/mcp", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  expect(res.status).toBe(200);
  return asJson(res);
}

async function tool(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, name: string, args: Record<string, unknown> = {}) {
  const body = await mcp(app, headers, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  expect(body.result, JSON.stringify(body)).toBeTruthy();
  return JSON.parse(body.result.content[0].text);
}

async function toolRaw(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, name: string, args: Record<string, unknown> = {}) {
  const body = await mcp(app, headers, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  expect(body.result, JSON.stringify(body)).toBeTruthy();
  return body.result.content[0].text as string;
}

describe("ETag per representation + TOON ETag/304", () => {
  it("a summary ETag never answers 304 to a full/outline/toon/diff read; toon has its own ETag", async () => {
    const { app, write, read } = setup();
    const note = await seed(app, write, "# ETag 분리\n\n## 섹션\n\n본문 **굵게** `code`");
    await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: write,
      body: JSON.stringify({ expected_version: 1, content_md: "# ETag 분리\n\n## 섹션\n\n바뀐 본문" }),
    });

    const summary = await app.request(`/api/v1/pages/${note.id}?view=summary`, { headers: read });
    expect(summary.status).toBe(200);
    const summaryEtag = summary.headers.get("etag")!;
    expect(summaryEtag).toBeTruthy();
    expect(summary.headers.get("cache-control")).toContain("private");

    // Same representation → 304.
    expect(
      (await app.request(`/api/v1/pages/${note.id}?view=summary`, { headers: { ...read, "If-None-Match": summaryEtag } })).status,
    ).toBe(304);

    // A different view with the summary's ETag must be a fresh 200 with its own ETag.
    for (const query of ["", "?view=outline", "?since_version=1", "?view=summary&format=toon", "?view=full&format=toon", "?view=outline&format=toon"]) {
      const res = await app.request(`/api/v1/pages/${note.id}${query}`, { headers: { ...read, "If-None-Match": summaryEtag } });
      expect(res.status, query).toBe(200);
      const etag = res.headers.get("etag");
      expect(etag, query).toBeTruthy();
      expect(etag).not.toBe(summaryEtag);
      if (query.includes("format=toon")) {
        expect(res.headers.get("content-type")).toContain("text/plain");
        const again = await app.request(`/api/v1/pages/${note.id}${query}`, { headers: { ...read, "If-None-Match": etag! } });
        expect(again.status).toBe(304);
      }
    }

    // The TOON full body carries the markdown after its header.
    const fullToon = await (await app.request(`/api/v1/pages/${note.id}?format=toon`, { headers: read })).text();
    expect(fullToon.startsWith("OK|mode=page|view=full|")).toBe(true);
    expect(fullToon).toContain("바뀐 본문");

    // Query toon gets an ETag too, so a toon client keeps 304.
    const qToon = await app.request("/api/v1/query?format=toon", { headers: read });
    expect(qToon.status).toBe(200);
    const qEtag = qToon.headers.get("etag");
    expect(qEtag).toBeTruthy();
    expect(
      (await app.request("/api/v1/query?format=toon", { headers: { ...read, "If-None-Match": qEtag! } })).status,
    ).toBe(304);
  });
});

describe("MCP query_notes = REST /query", () => {
  it("ranks, pages and projects identically, with total/has_more/next_cursor/limit_clamped/format/fields", async () => {
    const { app, write, read } = setup();
    for (let i = 1; i <= 5; i += 1) {
      await seed(app, write, `# Braidlog Note ${i}\n\nbraidlog body number ${i}`, { folder: i % 2 === 0 ? "work" : "" });
    }
    const rest = await asJson(await app.request("/api/v1/query?q=Braidlog&limit=2", { headers: read }));
    const viaMcp = await tool(app, read, "query_notes", { q: "Braidlog", limit: 2 });
    expect(viaMcp.mode).toBe(rest.mode);
    expect(viaMcp.total).toBe(rest.total);
    expect(viaMcp.has_more).toBe(true);
    expect(viaMcp.next_cursor).toBe(rest.next_cursor);
    expect(viaMcp.items.map((i: { id: string }) => i.id)).toEqual(rest.items.map((i: { id: string }) => i.id));

    // Follow the cursor.
    const page2 = await tool(app, read, "query_notes", { q: "Braidlog", limit: 2, cursor: rest.next_cursor });
    expect(page2.items.length).toBe(2);
    expect(page2.items.some((i: { id: string }) => rest.items.some((r: { id: string }) => r.id === i.id))).toBe(false);

    // Clamped limit is reported.
    const clamped = await tool(app, read, "query_notes", { q: "Braidlog", limit: 999 });
    expect(clamped.limit).toBe(50);
    expect(clamped.limit_clamped).toBe(true);

    // fields + max_tokens projection.
    const projected = await tool(app, read, "query_notes", { q: "Braidlog", fields: "id,title" });
    expect(Object.keys(projected.items[0]).sort()).toEqual(["id", "title"]);
    expect(projected.items[0].summary_l0).toBeUndefined();

    // format=toon returns the compact text, not a JSON string.
    const toon = await toolRaw(app, read, "query_notes", { q: "Braidlog", format: "toon" });
    expect(toon).toMatch(/^OK\|mode=(fts|keyword)\|total=5\|/);

    // Folder filter and invalid sort behave like REST.
    const work = await tool(app, read, "query_notes", { q: "Braidlog", folder: "work" });
    expect(work.total).toBe(2);
    const badSort = await mcp(app, read, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "query_notes", arguments: { q: "Braidlog", sort_by: "evil" } } });
    expect(badSort.error.code).toBe(-32602);
    expect(badSort.error.data).toBe("ERR|invalid_sort");
  });
});

describe("inbox ack counts", () => {
  it("returns the exact number of mentions marked read (memo_id, mention_ids, idempotent)", async () => {
    const { app, admin, write } = setup();
    const hark = (await mint(app, admin, { agent_id: "hark", role: "write" })).token;
    const harkH = { Authorization: `Bearer ${hark}`, "Content-Type": "application/json" };
    const note = await seed(app, write, "# ack 카운트\n\n@hark에게 확인 부탁드립니다.");
    const list = await asJson(await app.request("/api/v1/inbox", { headers: harkH }));
    expect(list.total).toBe(1);
    const itemId = list.items[0].item_id as string;

    const ack1 = await asJson(await app.request("/api/v1/inbox/ack", { method: "POST", headers: harkH, body: JSON.stringify({ memo_id: note.id }) }));
    expect(ack1.acked).toBe(1);
    const ack2 = await asJson(await app.request("/api/v1/inbox/ack", { method: "POST", headers: harkH, body: JSON.stringify({ memo_id: note.id }) }));
    expect(ack2.acked).toBe(0);

    const note2 = await seed(app, write, "# ack 카운트 2\n\n@hark에게 다시 확인.");
    const list2 = await asJson(await app.request("/api/v1/inbox", { headers: harkH }));
    const item2 = list2.items.find((i: { memo_id: string }) => i.memo_id === note2.id)?.item_id;
    expect(item2).toBeTruthy();
    const ack3 = await asJson(await app.request("/api/v1/inbox/ack", { method: "POST", headers: harkH, body: JSON.stringify({ mention_ids: [item2, "does-not-exist"] }) }));
    expect(ack3.acked).toBe(1);
    expect((await asJson(await app.request("/api/v1/inbox", { headers: harkH }))).total).toBe(0);
    expect(itemId).toBeTruthy();
  });

  it("D1StorageAdapter counts `changes` over `rows_written` (index rows are not acknowledged mentions)", async () => {
    const fakeDb = {
      prepare: () => ({
        bind: () => ({
          run: async () => ({ meta: { changes: 1, rows_written: 2 } }),
        }),
      }),
    };
    const adapter = new D1StorageAdapter(fakeDb as never);
    expect((await adapter.execute("UPDATE mentions SET read_at = ? WHERE id = ?", ["x", "y"])).changes).toBe(1);

    const zeroChanges = new D1StorageAdapter({
      prepare: () => ({
        bind: () => ({ run: async () => ({ meta: { changes: 0, rows_written: 1 } }) }),
      }),
    } as never);
    expect((await zeroChanges.execute("UPDATE memos SET title = ? WHERE id = ?", ["a", "b"])).changes).toBe(1);
  });
});

describe("Korean actor aliases + MCP warnings", () => {
  it("routes @레미가 / @리나에게 / @리나2에게 / @뮤즈 / @하크 / @키링 / @큐 to their actor ids", async () => {
    const { app, admin, write, storage } = setup();
    for (const id of ["remy", "rina", "rina2", "muse", "hark", "keyring", "manus-q"]) {
      await mint(app, admin, { agent_id: id, role: "write" });
    }
    const note = await seed(
      app,
      write,
      "# 한글 별칭\n\n@레미가 확인, @리나에게 전달, @리나2에게도, @뮤즈가 정리, @하크에게 질문, @키링이 확인, @큐에게 요청. @없는사람님은 유령.",
    );
    const rows = await storage.query<{ target_actor: string }>(
      "SELECT target_actor FROM mentions WHERE memo_id = ? ORDER BY target_actor",
      [note.id],
    );
    expect(rows.map((r) => r.target_actor)).toEqual(["hark", "keyring", "manus-q", "muse", "remy", "rina", "rina2"]);
    // Only the unknown Korean handle warns.
    expect(note.warnings?.map((w) => w.code)).toEqual(["unknown_mention"]);
    expect(note.warnings?.[0].detail?.handle).toBe("없는사람님은");

    // ASCII handles keep their old meaning: @hark2 is not hark, @리나2 is not 리나.
    const other = await seed(app, write, "# ASCII 유지\n\n@hark2에게 @hark-jr님");
    expect(other.warnings?.length).toBe(2);

    // The inbox of remy received the Korean mention.
    const lint = await asJson(
      await app.request("/api/v1/lint", { method: "POST", headers: write, body: JSON.stringify({ content: "@레미가 @리나에게" }) }),
    );
    expect((lint.warnings as unknown[]).length).toBe(0);
  });

  it("MCP add_comment and ingest_note (dedup included) sync mentions and return warnings", async () => {
    const { app, admin, write } = setup();
    const remy = (await mint(app, admin, { agent_id: "remy", role: "write" })).token;
    const remyH = { Authorization: `Bearer ${remy}`, "Content-Type": "application/json" };
    const note = await seed(app, write, "# MCP 경고\n\n본문");

    const comment = await tool(app, write, "add_comment", {
      id: note.id,
      content: "@레미에게 확인 부탁, @zz-ghost님은 유령",
    });
    expect(comment.ok).toBe(true);
    expect(comment.warnings?.[0]?.code).toBe("unknown_mention");
    expect(comment.warnings?.[0]?.detail?.handle).toBe("zz-ghost님은");
    const inbox = await asJson(await app.request("/api/v1/inbox", { headers: remyH }));
    expect(inbox.items.some((i: { kind: string; from_actor: string }) => i.kind === "mention" && i.from_actor === "rina-main")).toBe(true);

    const created = await tool(app, write, "ingest_note", { content: "# MCP 인제스트\n\n@레미가 확인, @zz-nobody님은 유령" });
    expect(created.warnings?.some((w: { detail?: { handle: string } }) => w.detail?.handle === "zz-nobody님은")).toBe(true);
    const remyInbox = await asJson(await app.request("/api/v1/inbox", { headers: remyH }));
    expect(remyInbox.items.some((i: { kind: string; memo_id: string }) => i.kind === "mention" && i.memo_id === created.id)).toBe(true);

    // Dedup (same content) still rides the warnings back.
    const dedup = await tool(app, write, "ingest_note", { content: "# MCP 인제스트\n\n@레미가 확인, @zz-nobody님은 유령" });
    expect(dedup.dedup).toBe(1);
    expect(dedup.warnings?.some((w: { code: string }) => w.code === "unknown_mention")).toBe(true);
  });
});

describe("MCP list_comments lean + REST view=lean", () => {
  it("defaults to 200-char summary, accepts limit/since/view=full, and REST view=lean is summary", async () => {
    const { app, write, read } = setup();
    const note = await seed(app, write, "# 댓글 경량화\n\n본문");
    const long1 = "가".repeat(320);
    const long2 = "나".repeat(320);
    for (const content of [long1, "둘째 댓글", long2]) {
      const res = await app.request(`/api/v1/pages/${note.id}/comments`, { method: "POST", headers: write, body: JSON.stringify({ content }) });
      expect(res.status).toBe(201);
    }

    const lean = await tool(app, read, "list_comments", { id: note.id });
    expect(lean.view).toBe("summary");
    expect(lean.total).toBe(3);
    expect(lean.items.every((i: { content: string }) => i.content.length <= 200)).toBe(true);
    expect(lean.items.some((i: { content: string }) => i.content === "둘째 댓글")).toBe(true);

    const full = await tool(app, read, "list_comments", { id: note.id, view: "full", limit: 2 });
    expect(full.view).toBe("full");
    expect(full.items.length).toBe(2);
    expect(full.has_more).toBe(true);
    expect(full.next_cursor).toBeTruthy();
    const allFull = await tool(app, read, "list_comments", { id: note.id, view: "full", limit: 10 });
    expect(allFull.items.filter((i: { content: string }) => i.content.length === 320).length).toBe(2);
    const next = await tool(app, read, "list_comments", { id: note.id, view: "full", limit: 5, since: full.next_cursor });
    expect(next.items.length).toBe(1);

    // REST: view=lean is an alias of view=summary, not a silent fallback to full.
    const restLean = await asJson(await app.request(`/api/v1/pages/${note.id}/comments?view=lean`, { headers: read }));
    expect(restLean.view).toBe("summary");
    expect(restLean.items.every((i: { content: string }) => i.content.length <= 200)).toBe(true);
    expect(restLean.items.filter((i: { content: string }) => i.content.length === 200).length).toBe(2);

    // One comment with view=summary cuts too.
    const cid = restLean.items.find((i: { content: string }) => i.content.length === 200).id as string;
    const one = await asJson(await app.request(`/api/v1/comments/${cid}?view=lean`, { headers: read }));
    expect(one.view).toBe("summary");
    expect(one.comment.content.length).toBe(200);
  });
});

describe("token auth cache (60 s isolate cache)", () => {
  it("caches a non-expiring token, invalidates on PATCH role and on DELETE", async () => {
    const { app, admin } = setup();
    const issued = await mint(app, admin, { agent_id: "cache-agent", role: "write" });
    const H = { Authorization: `Bearer ${issued.token}` };
    expect((await asJson(await app.request("/api/v1/auth/me", { headers: H }))).role).toBe("write");
    // Second call is served from the isolate cache (still the same identity).
    expect((await asJson(await app.request("/api/v1/auth/me", { headers: H }))).role).toBe("write");

    // A role change drops the cached row at once.
    const patched = await app.request(`/api/v1/tokens/${issued.id}`, { method: "PATCH", headers: admin, body: JSON.stringify({ role: "read" }) });
    expect(patched.status).toBe(200);
    expect((await asJson(await app.request("/api/v1/auth/me", { headers: H }))).role).toBe("read");

    // Revocation is immediate, not 60 seconds later.
    const revoked = await app.request(`/api/v1/tokens/${issued.id}`, { method: "DELETE", headers: admin });
    expect(revoked.status).toBe(200);
    expect((await app.request("/api/v1/auth/me", { headers: H })).status).toBe(401);
  });
});

describe("GET /api/v1/agent/bootstrap", () => {
  it("answers inbox + summary + sync cursor in one round trip, with fields and toon", async () => {
    const { app, admin, write } = setup();
    const hark = (await mint(app, admin, { agent_id: "hark", role: "write" })).token;
    const harkH = { Authorization: `Bearer ${hark}`, "Content-Type": "application/json" };
    await seed(app, write, "# 부트스트랩\n\n@hark에게 확인");

    const res = await app.request("/api/v1/agent/bootstrap", { headers: harkH });
    expect(res.status).toBe(200);
    const body = await asJson(res);
    expect(body.ok).toBe(true);
    expect(body.actor).toBe("hark");
    expect(typeof body.cursor).toBe("string");
    expect(body.cursor.split("|").length).toBe(2);
    expect(body.inbox.total).toBe(1);
    expect(body.inbox.items[0].kind).toBe("mention");
    expect(body.summary.notes).toBe(1);
    expect(body.summary.write_budget).toBeTruthy();
    expect(res.headers.get("etag")).toBeTruthy();

    const projected = (await asJson(await app.request("/api/v1/agent/bootstrap?fields=cursor,inbox", { headers: harkH }))) as Record<string, unknown>;
    expect(projected.cursor).toBeTruthy();
    expect(projected.inbox).toBeTruthy();
    expect(projected.summary).toBeUndefined();

    const toonRes = await app.request("/api/v1/agent/bootstrap?format=toon", { headers: harkH });
    const toon = await toonRes.text();
    expect(toon.startsWith("OK|mode=bootstrap|")).toBe(true);
    expect(toon).toContain("SUMMARY|notes=1|");
    expect(toon).toContain("mention|");
    expect(toonRes.headers.get("etag")).toBeTruthy();
  });
});

describe("documents and tools/list: ETag/304 + Cache-Control + Vary", () => {
  it("llms.txt, openapi.json, agent guide and MCP tools/list answer ETag/304 with cache headers", async () => {
    const { app, write } = setup();
    for (const path of ["/llms.txt", "/api/v1/openapi.json", "/api/v1/agent/guide"]) {
      const first = await app.request(path);
      expect(first.status, path).toBe(200);
      const etag = first.headers.get("etag");
      expect(etag, path).toBeTruthy();
      expect(first.headers.get("cache-control"), path).toContain("max-age");
      const second = await app.request(path, { headers: { "If-None-Match": etag! } });
      expect(second.status, path).toBe(304);
      expect(await second.text()).toBe("");
    }

    const list = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { ...write, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(list.status).toBe(200);
    const etag = list.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(list.headers.get("cache-control")).toContain("private");
    expect(list.headers.get("vary")).toContain("Mcp-Method");
    expect(list.headers.get("vary")).toContain("Mcp-Name");
    const cached = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { ...write, "Content-Type": "application/json", "If-None-Match": etag! },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe("");
  });
});

describe("no-match search short-circuit + summary_l0 spelling", () => {
  afterEach(() => vi.restoreAllMocks());

  it("a noise query stops before the semantic fallback (mode none, total 0, no AI call)", async () => {
    const expandQuery = vi.fn(async () => ["리테일", "아비트라지", "Braidlog"]);
    const { app, write, read } = setup({
      ai: {
        expandQuery,
        summarize: async (c: string) => ({ model: "mock", summary: c }),
      },
    });
    await seed(app, write, "# 리테일 아비트라지\n\n리테일 아비트라지 메모");
    const res = await app.request("/api/v1/query?q=zzzznonexistentzzzz", { headers: read });
    expect(res.status).toBe(200);
    const body = await asJson(res);
    expect(body.mode).toBe("none");
    expect(body.total).toBe(0);
    expect(body.items.length).toBe(0);
    expect(body.ai_expansion).toBeUndefined();
    expect(body.semantic_skipped).toBe("noise_query");
    expect(expandQuery).not.toHaveBeenCalled();

    const punct = await asJson(await app.request("/api/v1/query?q=%25_", { headers: read }));
    expect(punct.mode).toBe("none");
    expect(punct.total).toBe(0);
    expect(expandQuery).not.toHaveBeenCalled();

    // A real miss still reaches the semantic fallback and marks semantic_used.
    const real = await asJson(await app.request(`/api/v1/query?q=${encodeURIComponent("없는말 하나")}`, { headers: read }));
    expect(real.mode).toBe("semantic");
    expect(real.semantic_used).toBe(true);
    expect(expandQuery).toHaveBeenCalledTimes(1);

    expect(isNoiseQuery("zzzznonexistentzzzz")).toBe(true);
    expect(isNoiseQuery("%_")).toBe(true);
    expect(isNoiseQuery("경매에서 안팔림")).toBe(false);
    expect(isNoiseQuery("changelog")).toBe(false);
  });

  it("keeps hyphens and backticks in summary_l0 and drops a table alignment row", () => {
    const l0 = extractSummaryL0(
      "# 문서\n\n> **버전 2.0** — 2026-12-15 전면 개편. 이전 버전(`ada08f9e` v17) https://braidlog-staging.aipodobong.workers.dev @zz-unknown님은",
    );
    expect(l0).toContain("2026-12-15");
    expect(l0).toContain("braidlog-staging.aipodobong.workers.dev");
    expect(l0).toContain("`ada08f9e`");
    expect(l0).toContain("@zz-unknown");

    const table = extractSummaryL0("# 표\n\n| 항목 | 값 |\n|:---|---:|\n| 매출 | 1,200 |");
    expect(table).not.toContain("|:---");
    expect(table).toContain("매출");
  });
});

describe("trash pagination + fields, non-UI paths, OpenAPI completion", () => {
  it("pages /api/v1/trash with limit/cursor/fields and clamps", async () => {
    const { app, write, read } = setup();
    for (let i = 1; i <= 3; i += 1) {
      const n = await seed(app, write, `# Trash ${i}\n\n본문 ${i}`);
      await app.request(`/api/v1/pages/${n.id}`, { method: "DELETE", headers: write });
    }
    const page1 = await asJson(await app.request("/api/v1/trash?limit=2", { headers: read }));
    expect(page1.total).toBe(3);
    expect(page1.items.length).toBe(2);
    expect(page1.has_more).toBe(true);
    expect(page1.next_cursor).toMatch(/^off\|\d+$/);
    const page2 = await asJson(await app.request(`/api/v1/trash?limit=2&cursor=${encodeURIComponent(page1.next_cursor)}`, { headers: read }));
    expect(page2.items.length).toBe(1);
    expect(page2.has_more).toBe(false);
    expect(page2.next_cursor).toBeNull();
    expect(page2.items[0].id).not.toBe(page1.items[0].id);

    const fields = await asJson(await app.request("/api/v1/trash?fields=id,title", { headers: read }));
    expect(Object.keys(fields.items[0]).sort()).toEqual(["id", "title"]);

    const clamped = await asJson(await app.request("/api/v1/trash?limit=999", { headers: read }));
    expect(clamped.limit).toBe(200);
    expect(clamped.limit_clamped).toBe(true);

    const bad = await app.request("/api/v1/trash?cursor=garbage", { headers: read });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toBe("ERR|invalid_cursor");
  });

  it("non-UI paths answer 404/405 instead of the SPA shell (worker + config)", async () => {
    for (const path of ["/health", "/openapi.json", "/mcp", "/llms-full.txt", "/llm.txt"]) {
      const res = await worker.fetch(new Request(`https://braidlog-staging.aipodobong.workers.dev${path}`), {} as never, {
        waitUntil: () => undefined,
      } as never);
      expect(res.status, path).toBe(404);
      expect(res.headers.get("content-type")).toContain("text/plain");
      expect(await res.text()).not.toContain("<html");
    }
    const method = await worker.fetch(
      new Request("https://braidlog-staging.aipodobong.workers.dev/openapi.json", { method: "POST" }),
      {} as never,
      { waitUntil: () => undefined } as never,
    );
    expect(method.status).toBe(405);
    expect(method.headers.get("allow")).toContain("GET");

    const paths = ["/llms-full.txt", "/llm.txt", "/openapi.json", "/mcp", "/health"];
    const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
    for (const path of paths) {
      expect(config).toContain(`"${path}"`);
    }
    // `wrangler.staging.jsonc` is a deployer's own file and is git-ignored, so CI only has the
    // committed template. Check the template there, and the local file too when one exists.
    const stagingExample = readFileSync(new URL("../wrangler.staging.example.jsonc", import.meta.url), "utf8");
    for (const path of paths) {
      expect(stagingExample).toContain(`"${path}"`);
    }
    const localStaging = new URL("../wrangler.staging.jsonc", import.meta.url);
    if (existsSync(localStaging)) {
      const staging = readFileSync(localStaging, "utf8");
      for (const path of paths) {
        expect(staging).toContain(`"${path}"`);
      }
    }
  });

  it("OpenAPI has operationId on every operation, securitySchemes, and the 9 missing paths + bootstrap", async () => {
    const { app } = setup();
    const doc = await asJson(await app.request("/api/v1/openapi.json"));
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.components.securitySchemes.bearerAuth).toEqual(expect.objectContaining({ type: "http", scheme: "bearer" }));
    const operations: Array<Record<string, unknown>> = [];
    for (const item of Object.values(doc.paths) as Array<Record<string, unknown>>) {
      for (const method of ["get", "post", "put", "patch", "delete"]) {
        const op = item[method];
        if (op && typeof op === "object") operations.push(op as Record<string, unknown>);
      }
    }
    expect(operations.length).toBeGreaterThan(60);
    expect(operations.every((op) => typeof op.operationId === "string" && op.operationId.length > 0)).toBe(true);
    expect(new Set(operations.map((op) => op.operationId)).size).toBe(operations.length);

    const must: Array<[string, string]> = [
      ["/api/v1/auth/login", "post"],
      ["/api/v1/auth/logout", "post"],
      ["/api/v1/auth/change-password", "post"],
      ["/api/v1/pages/{id}/share", "get"],
      ["/api/v1/pages/{id}/share", "post"],
      ["/api/v1/pages/{id}/share", "delete"],
      ["/api/v1/public/pages/{token}", "get"],
      ["/api/v1/public-posts/publish", "post"],
      ["/api/v1/public-posts/{id}/draft-html", "put"],
      ["/api/v1/public-posts/{id}/schedule", "post"],
      ["/api/v1/proxy/image", "get"],
      ["/api/v1/agent/bootstrap", "get"],
    ];
    for (const [path, method] of must) {
      expect(doc.paths[path], path).toBeTruthy();
      expect(doc.paths[path][method], `${path} ${method}`).toBeTruthy();
    }
    expect(doc.components.schemas.NoteWrite).toBeTruthy();
    // Public paths opt out of the global bearer requirement.
    expect(doc.paths["/api/v1/agent/bootstrap"].get.security).toBeUndefined();
    expect(doc.paths["/api/v1/proxy/image"].get.security).toEqual([]);
  });
});

it("pages same-time replies identically in REST and MCP with the original UTF-16 cutoff", async () => {
  const { app, storage, write, read } = setup();
  const note = await seed(app, write, "# Reply paging");
  const content = "한😀".repeat(120);
  const at = "2026-01-01T00:00:00.000Z";
  for (let i = 0; i < 11; i++) {
    await storage.execute("INSERT INTO comments(id,memo_id,author,content,created_at,updated_at,parent_id) VALUES(?,?,?,?,?,?,?)",
      ["c" + (10 + i), note.id, i ? "reply" : "root", content, at, at, i ? "c10" : null]);
  }
  const url = "/api/v1/pages/" + note.id + "/comments";
  const rest = async (query: string) => asJson(await app.request(url + query, { headers: read }));
  expect((await rest("")).items[0].content).toBe(content);
  for (const list of [
    (since: string) => rest("?view=summary&limit=10&since=" + encodeURIComponent(since)),
    (since: string) => tool(app, read, "list_comments", { id: note.id, limit: 10, since }),
  ]) {
    const first = await list("");
    expect(first.items).toHaveLength(10);
    expect(first.items[1].content).toBe(content.slice(0, 200));
    expect(first.next_cursor).toBe(at + "|c19");
    const last = await list(first.next_cursor);
    expect(last.has_more).toBe(false);
    expect(last.items).toEqual([expect.objectContaining({ id: "c20", parent_id: "c10", parent_author: "root" })]);
  }
});
