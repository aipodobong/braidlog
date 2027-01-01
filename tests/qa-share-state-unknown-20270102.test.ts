import { readFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import type { SqlParam } from "../src/storage/adapter.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

class ShareStorage extends NodeSqliteAdapter {
  fail = "";

  private check(sql: string) {
    if (this.fail && sql.startsWith(this.fail)) throw new Error("모의 저장소 오류");
  }

  override async first<T>(sql: string, params?: SqlParam[]) {
    this.check(sql);
    return super.first<T>(sql, params);
  }

  override async query<T>(sql: string, params?: SqlParam[]) {
    this.check(sql);
    return super.query<T>(sql, params);
  }

  override async execute(sql: string, params?: SqlParam[]) {
    this.check(sql);
    return super.execute(sql, params);
  }
}

const init = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
let storage: ShareStorage;
afterEach(() => storage.db.close());

async function setup() {
  storage = new ShareStorage(":memory:", init);
  const credential = crypto.randomUUID();
  const app = createBraidlogApp({
    storage,
    buildSha: "test-share",
    bootstrapTokens: { [credential]: { agentId: "owner", role: "write" } },
  });
  const headers = { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" };
  const create = async (title: string) => {
    const res = await app.request("/api/v1/ingest", {
      method: "POST", headers, body: JSON.stringify({ content: `# ${title}` }),
    });
    expect(res.ok).toBe(true);
    return ((await res.json()) as { id: string }).id;
  };
  const id = await create("공유 테스트");
  const share = (method = "GET") => app.request(`/api/v1/pages/${id}/share`, { method, headers });
  const list = () => app.request("/api/v1/query", { headers });
  return { id, share, list, create };
}

it("공유 조회 실패는 비공개가 아닌 미확인으로 응답한다", async () => {
  const { share } = await setup();
  storage.fail = "SELECT token, created_at, expires_at, suspended_at";
  const res = await share();
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ ok: false, error: "ERR|share_state_unavailable", shared: null, share_state: "unknown", visibility: null });
});

it("해제 실패 후에도 실제 공유 행이 남아 있다", async () => {
  const { share, id } = await setup();
  expect((await share("POST")).status).toBe(201);
  storage.fail = "DELETE FROM public_shares";
  const res = await share("DELETE");
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ ok: false, error: "ERR|share_revoke_failed", share_state: "unknown" });
  expect(await storage.first("SELECT memo_id FROM public_shares WHERE memo_id = ?", [id])).toEqual({ memo_id: id });
  expect(await (await share()).json()).toMatchObject({ shared: true, share_state: "public" });
});

it.each(["INSERT INTO public_shares", "SELECT token, created_at, expires_at, suspended_at"])(
  "공유 생성 중 저장소 오류를 503으로 반환한다 (%s)", async (sql) => {
    const { share } = await setup();
    storage.fail = sql;
    const res = await share("POST");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: "ERR|share_create_failed" });
  },
);

it("목록의 공유 조회만 실패하면 모든 행을 미확인으로 표시한다", async () => {
  const { share, list, create, id } = await setup();
  await share("POST");
  const other = await create("다른 메모");
  expect(await (await list()).json()).toMatchObject({ items: expect.arrayContaining([
    expect.objectContaining({ id, shared: true, share_state: "public" }),
    expect.objectContaining({ id: other, shared: false, share_state: "private" }),
  ]) });
  storage.fail = "SELECT memo_id, expires_at, suspended_at FROM public_shares";
  const res = await list();
  expect(res.status).toBe(200);
  const unknown = { shared: null, share_state: "unknown" };
  expect(await res.json()).toMatchObject({ items: [unknown, unknown] });
});

it("정상 응답은 boolean을 유지하고 반복 해제도 성공한다", async () => {
  const { id, share } = await setup();
  expect(await (await share()).json()).toEqual({
    ok: true, id, shared: false, share_state: "private", expires_at: null, expired: false,
    suspended: false, needs_reapproval: false, withheld: false,
    visibility: { link: "none", blog: "none", published_version: null, current_version: 1, modified: false },
  });
  for (const method of ["POST", "POST", "GET"]) {
    expect(await (await share(method)).json()).toMatchObject({ ok: true, id, shared: true, share_state: "public" });
  }
  for (const revoked of [1, 0]) {
    const res = await share("DELETE");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id, shared: false, share_state: "private", revoked });
  }
});
