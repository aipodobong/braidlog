// 2026-12-25 roadmap backlog: one-click context pack + per-note agent work marker (doing/done).
// Covers: REST + MCP context_pack, selection/budget/ETag, work status lifecycle, list filter,
// expired claim, version invariance, guards, and the write-budget hydration on /health.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { attachmentKeysIn } from "../src/app/routes/transfer.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const ftsSql = readFileSync(new URL("../migrations/0002_fts5.sql", import.meta.url), "utf8");
const asJson = (r: Response) => r.json() as Promise<any>;

function setup() {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  try {
    storage.execRaw(ftsSql);
  } catch {
    // Node builds without FTS5 exercise the LIKE fallback
  }
  const app = createBraidlogApp({
    storage,
    buildSha: "context-pack-work-test",
    bootstrapTokens: {
      "tok-admin": { agentId: "owner", role: "admin" },
      "tok-write": { agentId: "rina-main", role: "write" },
      "tok-write2": { agentId: "vooy", role: "write" },
      "tok-read": { agentId: "muse", role: "read" },
    },
    humanActors: "podobong",
  });
  const admin = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
  const write = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
  const write2 = { Authorization: "Bearer tok-write2", "Content-Type": "application/json" };
  const read = { Authorization: "Bearer tok-read", "Content-Type": "application/json" };
  return { app, storage, admin, write, write2, read };
}

async function create(
  app: ReturnType<typeof setup>["app"],
  headers: Record<string, string>,
  content: string,
  extra: Record<string, unknown> = {},
) {
  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers,
    body: JSON.stringify({ content, ...extra }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; version: number };
}

async function mcp(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, method: string, params?: Record<string, unknown>) {
  const res = await app.request("/api/v1/mcp", {
    method: "POST",
    headers: { Authorization: headers.Authorization, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
  });
  return (await res.json()) as any;
}

async function callTool(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, name: string, args: Record<string, unknown>) {
  const rpc = await mcp(app, headers, "tools/call", { name, arguments: args });
  if (rpc.error) return { error: rpc.error };
  return JSON.parse(rpc.result.content[0].text);
}

const PINNED_A = `# 로드맵 정본

## 결정
- 투자 결정: ISA→연금저축 순서로 적립한다
- 확정: D1 리전은 한국→아시아→미국 순으로 조사한다

## 미결
- 미결: R2 카드 등록은 보류
- [ ] 다음 회차 예산 산정
- [x] 끝난 항목은 open이 아니다

\`\`\`js
// decided: code fence 안의 결정 단어는 무시한다
const decision = "fake";
\`\`\`
`;

const PINNED_B = `# 회의록

확정: 다음 주 월요일 배포.
남은 일: 접근성 점검.
`;

const TAGGED = `# 앵커 노트

결정: 모든 에이전트는 context-pack 부터 읽는다.
미결: layer 2 온톨로지.
`;

describe("context pack — GET /api/v1/context-pack", () => {
  it("selects pinned notes by default and folds decisions and open items under the budget", async () => {
    const { app, write, read } = setup();
    const a = await create(app, write, PINNED_A, { pinned: true });
    const b = await create(app, write, PINNED_B, { pinned: true });
    await create(app, write, TAGGED, { tags: ["anchor"] });

    const unauth = await app.request("/api/v1/context-pack");
    expect(unauth.status).toBe(401);

    const res = await app.request("/api/v1/context-pack", { headers: read });
    expect(res.status).toBe(200);
    const body = await asJson(res);
    expect(body.ok).toBe(true);
    expect(body.selection).toEqual({ pinned: true, tags: [] });
    expect(body.max_chars).toBe(1500);
    expect(body.chars).toBeLessThanOrEqual(1500);
    expect(body.pack.length).toBe(body.chars);
    expect(body.note_count).toBe(2);
    expect(body.notes.map((n: any) => n.id).sort()).toEqual([a.id, b.id].sort());
    // decisions / open lines, not the code fence.
    expect(body.pack).toContain("# Context pack");
    expect(body.pack).toContain(`[${a.id.slice(0, 8)}]`);
    expect(body.pack).toContain("- decision: 투자 결정: ISA→연금저축 순서로 적립한다");
    expect(body.pack).toContain("- decision: 확정: D1 리전은 한국→아시아→미국 순으로 조사한다");
    expect(body.pack).toContain("- open: 미결: R2 카드 등록은 보류");
    expect(body.pack).toContain("- open: 다음 회차 예산 산정");
    expect(body.pack).not.toContain("fake");
    expect(body.pack).not.toContain("끝난 항목은 open이 아니다");
    expect(body.pack).toContain("- decision: 확정: 다음 주 월요일 배포.");
    expect(body.pack).toContain("- open: 남은 일: 접근성 점검.");

    // ETag / 304 over the stable content (generated_at excluded).
    const etag = res.headers.get("etag");
    expect(etag).toBeTruthy();
    const again = await app.request("/api/v1/context-pack", { headers: { Authorization: "Bearer tok-read", "If-None-Match": etag! } });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
  });

  it("filters by tags (comma list, leading # accepted) and unions with pinned when asked", async () => {
    const { app, write, read } = setup();
    await create(app, write, PINNED_A, { pinned: true });
    const tagged = await create(app, write, TAGGED, { tags: ["anchor"] });

    const byTag = await asJson(await app.request("/api/v1/context-pack?tags=%23anchor", { headers: read }));
    expect(byTag.note_count).toBe(1);
    expect(byTag.notes[0].id).toBe(tagged.id);
    expect(byTag.selection.tags).toEqual(["anchor"]);
    expect(byTag.pack).toContain("모든 에이전트는 context-pack 부터 읽는다");

    const union = await asJson(await app.request("/api/v1/context-pack?tags=anchor&pinned=1", { headers: read }));
    expect(union.note_count).toBe(2);

    const noneSelected = await app.request("/api/v1/context-pack?pinned=0", { headers: read });
    expect(noneSelected.status).toBe(400);
    expect(await noneSelected.text()).toBe("ERR|invalid_context_pack");
  });

  it("never exceeds max_chars: rolls back a note that does not fit whole and reports truncation", async () => {
    const { app, write, read } = setup();
    for (let i = 0; i < 8; i += 1) {
      await create(app, write, `# 노트 ${i}\n\n결정: 결정 사항 ${i} — 아주 긴 결정 문장을 여기에 적어 둔다 ${"x".repeat(60)}\n- [ ] 미결 항목 ${i}`, { pinned: true });
    }
    const res = await app.request("/api/v1/context-pack?max_chars=600&limit=8", { headers: read });
    expect(res.status).toBe(200);
    const body = await asJson(res);
    expect(body.chars).toBeLessThanOrEqual(600);
    expect(body.max_chars).toBe(600);
    expect(body.truncated).toBe(true);
    expect(body.note_count).toBeGreaterThan(0);
    expect(body.note_count).toBeLessThan(8);
    expect(body.omitted_notes).toBe(8 - body.note_count);
    // A rolled-back note leaves no dangling heading behind.
    const headingCount = (body.pack.match(/^## /gm) ?? []).length;
    expect(headingCount).toBe(body.note_count);
  });

  it("is exposed as the MCP context_pack tool with the same pack", async () => {
    const { app, write } = setup();
    await create(app, write, PINNED_A, { pinned: true });
    const rest = await asJson(await app.request("/api/v1/context-pack", { headers: write }));
    const tool = await callTool(app, write, "context_pack", {});
    expect(tool.ok).toBe(true);
    expect(tool.pack).toBe(rest.pack);
    expect(tool.note_count).toBe(1);
  });
});

describe("work marker — PUT/DELETE/GET /api/v1/pages/:id/work", () => {
  it("sets doing (default 2 h expiry), done, reads it in every page view, and never bumps version", async () => {
    const { app, write } = setup();
    const note = await create(app, write, "# 작업 노트\n\n본문");

    const before = await app.request(`/api/v1/pages/${note.id}`, { headers: write });
    const etagBefore = before.headers.get("etag");

    const startedAt = Date.now();
    const put = await app.request(`/api/v1/pages/${note.id}/work`, {
      method: "PUT",
      headers: write,
      body: JSON.stringify({ state: "doing", note: "로드맵 정리" }),
    });
    expect(put.status).toBe(200);
    const putBody = await asJson(put);
    expect(putBody.ok).toBe(true);
    expect(putBody.work.state).toBe("doing");
    expect(putBody.work.by).toBe("rina-main");
    expect(putBody.work.note).toBe("로드맵 정리");
    expect(putBody.work.expired).toBe(false);
    const untilMs = Date.parse(putBody.work.until);
    expect(untilMs).toBeGreaterThan(startedAt + 60 * 60 * 1000);
    expect(untilMs).toBeLessThanOrEqual(Date.now() + 2 * 60 * 60 * 1000 + 1000);
    expect(putBody.url).toBe(`/?note=${note.id}`);

    // Version untouched, ETag changed, all views carry `work`.
    const after = await app.request(`/api/v1/pages/${note.id}`, { headers: write });
    expect(after.headers.get("etag")).not.toBe(etagBefore);
    const page = await asJson(after);
    expect(page.version).toBe(1);
    expect(page.work).toMatchObject({ state: "doing", by: "rina-main", note: "로드맵 정리", expired: false });
    const meta = await asJson(await app.request(`/api/v1/pages/${note.id}?view=meta`, { headers: write }));
    expect(meta.work.state).toBe("doing");
    const summary = await asJson(await app.request(`/api/v1/pages/${note.id}?view=summary`, { headers: write }));
    expect(summary.work.state).toBe("doing");
    const toon = await (await app.request(`/api/v1/pages/${note.id}?view=meta&format=toon`, { headers: write })).text();
    expect(toon).toContain("|work=doing");
    const byWork = await asJson(await app.request(`/api/v1/pages/${note.id}/work`, { headers: write }));
    expect(byWork.work.state).toBe("doing");

    // A stale ETag from before the claim is a 200 now, not a 304.
    const stale = await app.request(`/api/v1/pages/${note.id}`, { headers: { Authorization: "Bearer tok-write", "If-None-Match": etagBefore! } });
    expect(stale.status).toBe(200);

    // /query filter: doing lists it, done does not.
    const doing = await asJson(await app.request("/api/v1/query?work=doing", { headers: write }));
    expect(doing.items.map((i: any) => i.id)).toContain(note.id);
    expect(doing.items.find((i: any) => i.id === note.id).work.state).toBe("doing");
    const doneNone = await asJson(await app.request("/api/v1/query?work=done", { headers: write }));
    expect(doneNone.items.map((i: any) => i.id)).not.toContain(note.id);

    // Another agent marks done; until is cleared.
    const done = await app.request(`/api/v1/pages/${note.id}/work`, {
      method: "PUT",
      headers: { Authorization: "Bearer tok-write2", "Content-Type": "application/json" },
      body: JSON.stringify({ state: "done", note: "완료" }),
    });
    const doneBody = await asJson(done);
    expect(doneBody.work).toMatchObject({ state: "done", by: "vooy", until: null, expired: false });
    const doneList = await asJson(await app.request("/api/v1/query?work=done", { headers: write }));
    expect(doneList.items.map((i: any) => i.id)).toContain(note.id);

    // DELETE clears it everywhere.
    const cleared = await app.request(`/api/v1/pages/${note.id}/work`, { method: "DELETE", headers: write });
    expect((await asJson(cleared)).work).toBeNull();
    const clearedPage = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(clearedPage.work).toBeNull();
    const anyList = await asJson(await app.request("/api/v1/query?work=any", { headers: write }));
    expect(anyList.items.map((i: any) => i.id)).not.toContain(note.id);
  });

  it("treats a past `until` claim as expired: shown expired:true and excluded from work=doing", async () => {
    const { app, write, storage } = setup();
    const note = await create(app, write, "# 만료 노트\n\n본문");
    const past = new Date(Date.now() - 60_000).toISOString();
    await storage.execute("UPDATE memos SET work_state = 'doing', work_actor = 'rina-main', work_until = ?, work_at = ? WHERE id = ?", [past, past, note.id]);

    const page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.work).toMatchObject({ state: "doing", expired: true });
    const list = await asJson(await app.request("/api/v1/query?work=doing", { headers: write }));
    expect(list.items.map((i: any) => i.id)).not.toContain(note.id);
    const anyList = await asJson(await app.request("/api/v1/query?work=any", { headers: write }));
    expect(anyList.items.map((i: any) => i.id)).toContain(note.id);
  });

  it("validates the body and guards read-only / unknown ids", async () => {
    const { app, write, read } = setup();
    const note = await create(app, write, "# 가드 노트\n\n본문");

    const badState = await app.request(`/api/v1/pages/${note.id}/work`, { method: "PUT", headers: write, body: JSON.stringify({ state: "busy" }) });
    expect(badState.status).toBe(400);
    expect(await badState.text()).toBe("ERR|invalid_work_state");

    const past = await app.request(`/api/v1/pages/${note.id}/work`, {
      method: "PUT",
      headers: write,
      body: JSON.stringify({ state: "doing", until: new Date(Date.now() - 1000).toISOString() }),
    });
    expect(past.status).toBe(400);
    expect(await past.text()).toBe("ERR|invalid_work_until");

    const longNote = await app.request(`/api/v1/pages/${note.id}/work`, {
      method: "PUT",
      headers: write,
      body: JSON.stringify({ state: "doing", note: "x".repeat(200) }),
    });
    expect(longNote.status).toBe(400);
    expect(await longNote.text()).toBe("ERR|invalid_work_note");

    const readonly = await app.request(`/api/v1/pages/${note.id}/work`, { method: "PUT", headers: read, body: JSON.stringify({ state: "doing" }) });
    expect(readonly.status).toBe(403);
    expect(await readonly.text()).toBe("ERR|forbidden_read_only_token");

    const missing = await app.request("/api/v1/pages/00000000/work", { method: "PUT", headers: write, body: JSON.stringify({ state: "doing" }) });
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("ERR|page_not_found");

    const shortId = await app.request(`/api/v1/pages/${note.id.slice(0, 8)}/work`, { method: "PUT", headers: write, body: JSON.stringify({ state: "doing", until: null }) });
    expect(shortId.status).toBe(200);
    expect((await asJson(shortId)).work.until).toBeNull();

    const invalidFilter = await app.request("/api/v1/query?work=busy", { headers: write });
    expect(invalidFilter.status).toBe(400);
    expect(await invalidFilter.text()).toBe("ERR|invalid_work");
  });

  it("exposes set_work_status and query_notes work filter over MCP", async () => {
    const { app, write } = setup();
    const note = await create(app, write, "# MCP 작업\n\n결정: 처리한다");
    const set = await callTool(app, write, "set_work_status", { id: note.id, state: "doing", note: "확인 중" });
    expect(set.ok).toBe(true);
    expect(set.work.state).toBe("doing");

    const readNote = await callTool(app, write, "read_note", { id: note.id, view: "summary" });
    expect(readNote.work.state).toBe("doing");

    const query = await callTool(app, write, "query_notes", { q: "MCP 작업", work: "doing" });
    expect(query.items.map((i: any) => i.id)).toContain(note.id);
    const queryDone = await callTool(app, write, "query_notes", { q: "MCP 작업", work: "done" });
    expect(queryDone.items.map((i: any) => i.id)).not.toContain(note.id);

    const clear = await callTool(app, write, "set_work_status", { id: note.id, state: "clear" });
    expect(clear.work).toBeNull();
    expect(clear.cleared).toBe(true);
  });
});

describe("2026-12-25 retrospective fixes", () => {
  it("attachmentKeysIn ignores an ellipsis-truncated prose mention (the phantom 14th attachment)", () => {
    expect(attachmentKeysIn("실측: `/api/v1/files/b7a48bf6-…`")).toEqual([]);
    expect(attachmentKeysIn("트리밍: /api/v1/files/b7a48bf6-...")).toEqual([]);
    expect(attachmentKeysIn("![a](/api/v1/files/abc-1.png) and /api/v1/files/b7a48bf6-…")).toEqual(["abc-1.png"]);
  });

  it("health and summary adopt the stored write-budget row before answering", async () => {
    const { app, storage } = setup();
    const day = new Date().toISOString().slice(0, 10);
    await storage.execute("INSERT INTO d1_write_budget (day, rows, budget, updated_at) VALUES (?, ?, ?, ?)", [day, 4321, 100000, new Date().toISOString()]);

    const health = await asJson(await app.request("/api/v1/health"));
    expect(health.write_budget.day).toBe(day);
    expect(health.write_budget.used).toBeGreaterThanOrEqual(4321);
    expect(health.write_budget.state).toBe("ok");

    const summary = await asJson(await app.request("/api/v1/summary", { headers: { Authorization: "Bearer tok-read" } }));
    expect(summary.write_budget.used).toBeGreaterThanOrEqual(4321);
  });
});
