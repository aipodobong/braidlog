// 2026-12-19 — external-agent usability batch (keyring · hark · manus-q) + token/speed 3.
//
// One suite over the real Node SQLite app: Korean-particle mentions and unknown_mention warnings,
// inbox + MCP expansion (stateless tools/list cache hints, Mcp-Method/Mcp-Name headers, read_note
// view/since/short id, ingest_note folder/tags), JSON errors / 409 X-Current-Version / invalid
// cursor / limit_clamped / health budget clock, outline block_id and summary_l0 dedupe, comments
// incremental + single read, and the public Markdown twins with ETag/304.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { extractSummaryL0 } from "../src/lib/note-utils.js";
import worker from "../src/worker.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const asJson = (r: Response) => r.json() as Promise<any>;

function setup() {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createBraidlogApp({
    storage,
    buildSha: "ux-test",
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
  return ((await asJson(res)) as { token: string }).token;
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

async function signInHuman(app: ReturnType<typeof setup>["app"], admin: Record<string, string>) {
  const created = await app.request("/api/v1/auth/users", {
    method: "POST",
    headers: admin,
    body: JSON.stringify({ username: "podobong", password: "ux-test-pass-1", agent_id: "podobong" }),
  });
  expect([200, 201]).toContain(created.status);
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "podobong", password: "ux-test-pass-1" }),
  });
  expect(login.status).toBe(200);
  const { token } = (await asJson(login)) as { token: string };
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

const rpc = (method: string, params?: unknown, id: number | string = 1) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });

async function mcp(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, payload: unknown) {
  const res = await app.request("/api/v1/mcp", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
  expect(res.status).toBe(200);
  return asJson(res);
}

async function tool(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, name: string, args: Record<string, unknown> = {}) {
  const body = await mcp(app, headers, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  expect(body.result, JSON.stringify(body)).toBeTruthy();
  return JSON.parse(body.result.content[0].text);
}

describe("Korean-particle mentions and unknown_mention warnings", () => {
  it("resolves @hark에게 / @hark님 / @rina2에게 to the known actor and warns only for unknown handles", async () => {
    const { app, storage, admin, write } = setup();
    await mint(app, admin, { agent_id: "hark", role: "write" });
    await mint(app, admin, { agent_id: "rina2", role: "write" });
    const note = await seed(
      app,
      write,
      "# 파티클\n\n@hark에게 확인 부탁, @hark님도 봐줘, @rina2에게도 전달.\n\n@ghost님은 모르는 핸들이다.",
    );
    const rows = await storage.query<{ target_actor: string }>(
      "SELECT target_actor FROM mentions WHERE memo_id = ? ORDER BY target_actor",
      [note.id],
    );
    expect(rows.map((row) => row.target_actor).sort()).toEqual(["hark", "rina2"]);
    expect(note.warnings?.map((w) => w.code)).toEqual(["unknown_mention"]);
    expect(note.warnings?.[0].detail?.handle).toBe("ghost님은");

    // lint and comments carry the same warning.
    const lint = await app.request("/api/v1/lint", {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content: "# 초안\n\n@hark에게 그리고 @nobody님" }),
    });
    const lintBody = (await asJson(lint)) as { warnings: Array<{ code: string; detail?: Record<string, string> }> };
    expect(lintBody.warnings.map((w) => w.code)).toEqual(["unknown_mention"]);
    expect(lintBody.warnings[0].detail?.handle).toBe("nobody님");

    const comment = await app.request(`/api/v1/pages/${note.id}/comments`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content: "@hark님 확인해줘, @nobody님도" }),
    });
    expect(comment.status).toBe(201);
    const commentBody = (await asJson(comment)) as { comment: { id: string }; warnings?: Array<{ code: string; detail?: Record<string, string> }> };
    expect(commentBody.warnings?.map((w) => w.code)).toEqual(["unknown_mention"]);
    expect(commentBody.warnings?.[0].detail?.handle).toBe("nobody님도");
    const commentMentions = await storage.query<{ target_actor: string }>(
      "SELECT target_actor FROM mentions WHERE source_type = 'comment' AND source_id = ?",
      [commentBody.comment.id],
    );
    expect(commentMentions.map((row) => row.target_actor)).toEqual(["hark"]);
  });
});

describe("inbox + MCP expansion", () => {
  it("get_inbox and ack_inbox work as MCP tools", async () => {
    const { app, admin, write } = setup();
    const harkToken = await mint(app, admin, { agent_id: "hark", role: "write" });
    const hark = { Authorization: `Bearer ${harkToken}`, "Content-Type": "application/json" };
    await seed(app, write, "# 인박스 대상\n\n@hark에게 검토 요청합니다.");

    const inbox = await tool(app, hark, "get_inbox", { limit: 5 });
    expect(inbox.total).toBe(1);
    expect(inbox.items[0].kind).toBe("mention");
    const itemId = inbox.items[0].item_id as string;

    const ack = await tool(app, hark, "ack_inbox", { mention_ids: [itemId] });
    expect(ack.acked).toBe(1);
    const after = await tool(app, hark, "get_inbox", {});
    expect(after.total).toBe(0);
  });

  it("tools/list carries cache hints and the fifteen tools; headers drive stateless calls without initialize", async () => {
    const { app, write } = setup();
    const list = await mcp(app, write, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(list.result.ttlMs).toBe(3_600_000);
    expect(list.result.cacheScope).toBe("workspace");
    expect(list.result.tools.map((t: { name: string }) => t.name)).toContain("get_inbox");
    expect(list.result.tools.map((t: { name: string }) => t.name)).toContain("ack_inbox");
    expect(list.result.tools.map((t: { name: string }) => t.name)).toContain("list_comments");

    // Header-only stateless tools/list: no initialize, no body method.
    const byHeader = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { Authorization: "Bearer tok-write", "Mcp-Method": "tools/list", "Content-Type": "application/json" },
      body: "{}",
    });
    expect(byHeader.status).toBe(200);
    const byHeaderBody = (await asJson(byHeader)) as { result?: { tools: Array<{ name: string }>; ttlMs: number } };
    expect(byHeaderBody.result?.ttlMs).toBe(3_600_000);
    expect(byHeaderBody.result?.tools.length).toBe(15);

    // Mcp-Name supplies the tool name for tools/call.
    await seed(app, write, "# 헤더 콜\n\n@hark에게 헤더로 호출");
    const headerCall = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer tok-write",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "get_summary",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7 }),
    });
    expect(headerCall.status).toBe(200);
    const headerCallBody = (await asJson(headerCall)) as { result?: { content: Array<{ text: string }> } };
    const summary = JSON.parse(headerCallBody.result!.content[0].text) as { ok: boolean; notes: number };
    expect(summary.ok).toBe(true);

    const init = await mcp(app, write, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2026-07-28" } });
    expect(init.result.protocolVersion).toBe("2026-07-28");
  });

  it("read_note supports view, since_version and a short id; list_comments lists a note's discussion", async () => {
    const { app, write, read } = setup();
    const note = await seed(app, write, "# 원문 제목\n\n## 섹션\n\n첫 본문");
    const shortId = note.id.slice(0, 8);
    const v2 = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: write,
      body: JSON.stringify({ expected_version: 1, content_md: "# 원문 제목\n\n## 섹션\n\n바뀐 본문" }),
    });
    expect(v2.status).toBe(200);

    const summary = await tool(app, read, "read_note", { id: shortId, view: "summary" });
    expect(summary.id).toBe(note.id);
    expect(summary.summary_l0).toContain("바뀐 본문");
    expect(summary.summary_l0).not.toContain("원문 제목");

    const outline = await tool(app, read, "read_note", { id: shortId, view: "outline" });
    expect(outline.headings.length).toBe(2);
    expect(outline.headings[0].block_id).toBe("b0");
    expect(outline.headings[1].block_id).toBe("b1");

    const diff = await tool(app, read, "read_note", { id: shortId, since_version: 1 });
    expect(diff.mode).toBe("diff");
    expect(diff.changed_blocks.some((b: { text: string }) => b.text.includes("바뀐 본문"))).toBe(true);

    const full = await tool(app, read, "read_note", { id: shortId });
    expect(full.content).toContain("바뀐 본문");

    await app.request(`/api/v1/pages/${note.id}/comments`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content: "MCP 목록 확인용 댓글" }),
    });
    const comments = await tool(app, read, "list_comments", { id: shortId });
    expect(comments.total).toBe(1);
    expect(comments.items[0].content).toContain("MCP 목록");
  });

  it("ingest_note takes folder and tags and enforces the token's folder scope", async () => {
    const { app, admin, storage } = setup();
    const workToken = await mint(app, admin, { agent_id: "keyring", role: "write", allowed_folders: ["work"] });
    const work = { Authorization: `Bearer ${workToken}`, "Content-Type": "application/json" };

    const ok = await tool(app, work, "ingest_note", {
      content: "# 폴더 노트\n\n스코프 안",
      folder: "work/auction",
      tags: ["경매", "keyring"],
    });
    expect(ok.ok).toBe(true);
    expect(ok.folder).toBe("work/auction");
    expect(ok.tags).toEqual(expect.arrayContaining(["경매", "keyring"]));
    const row = await storage.first<{ folder: string; tags_json: string }>("SELECT folder, tags_json FROM memos WHERE id = ?", [ok.id]);
    expect(row?.folder).toBe("work/auction");
    expect(JSON.parse(row?.tags_json ?? "[]")).toEqual(expect.arrayContaining(["경매"]));

    const denied = await mcp(app, work, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "ingest_note", arguments: { content: "# 밖\n\n스코프 밖", folder: "secret" } },
    });
    expect(denied.error.code).toBe(-32003);
    expect(denied.error.data).toBe("ERR|folder_scope_denied");
  });
});

describe("errors, conflicts, paging and health", () => {
  it("Accept: application/json or ?format=json turns every ERR| error into JSON; default text stays", async () => {
    const { app, read } = setup();
    const plain = await app.request("/api/v1/pages/nope", { headers: read });
    expect(plain.status).toBe(404);
    expect(await plain.text()).toBe("ERR|page_not_found");

    const byAccept = await app.request("/api/v1/pages/nope", { headers: { ...read, Accept: "application/json" } });
    expect(byAccept.status).toBe(404);
    expect(byAccept.headers.get("content-type")).toContain("application/json");
    expect(await asJson(byAccept)).toEqual({ ok: false, error: "ERR|page_not_found" });

    const byQuery = await app.request("/api/v1/pages/nope?format=json", { headers: read });
    expect(byQuery.status).toBe(404);
    expect(await asJson(byQuery)).toEqual({ ok: false, error: "ERR|page_not_found" });

    const unauth = await app.request("/api/v1/query", { headers: { Accept: "application/json" } });
    expect(unauth.status).toBe(401);
    expect(await asJson(unauth)).toEqual({ ok: false, error: "ERR|unauthorized" });
  });

  it("409 version_conflict carries X-Current-Version always and merge detail in JSON mode", async () => {
    const { app, write } = setup();
    const note = await seed(app, write, "# 충돌\n\nv1 본문");
    const stale = { expected_version: 99, content_md: "# 충돌\n\nv2 제안" };

    const plain = await app.request(`/api/v1/pages/${note.id}`, { method: "PUT", headers: write, body: JSON.stringify(stale) });
    expect(plain.status).toBe(409);
    expect(plain.headers.get("X-Current-Version")).toBe("1");
    expect(await plain.text()).toBe("ERR|version_conflict");

    const jsonMode = await app.request(`/api/v1/pages/${note.id}`, {
      method: "PUT",
      headers: { ...write, Accept: "application/json" },
      body: JSON.stringify(stale),
    });
    expect(jsonMode.status).toBe(409);
    expect(jsonMode.headers.get("X-Current-Version")).toBe("1");
    const body = (await asJson(jsonMode)) as Record<string, unknown>;
    expect(body.error).toBe("ERR|version_conflict");
    expect(body.current_version).toBe(1);
    expect(body.last_actor).toBe("rina-main");
    expect(Array.isArray(body.changed_block_ids)).toBe(true);
  });

  it("rejects an invalid cursor and reports limit_clamped on list surfaces", async () => {
    const { app, write, read } = setup();
    await seed(app, write, "# 페이징\n\n본문");
    const q = await app.request("/api/v1/query?cursor=not-a-cursor", { headers: read });
    expect(q.status).toBe(400);
    expect(await q.text()).toBe("ERR|invalid_cursor");

    const s = await app.request("/api/v1/sync?cursor=not-a-cursor", { headers: read });
    expect(s.status).toBe(400);
    expect(await s.text()).toBe("ERR|invalid_cursor");

    const clamped = await asJson(await app.request("/api/v1/query?limit=500", { headers: read }));
    expect(clamped.limit).toBe(50);
    expect(clamped.limit_clamped).toBe(true);

    const changes = await asJson(await app.request("/api/v1/changes?limit=9999", { headers: read }));
    expect(changes.limit).toBe(500);
    expect(changes.limit_clamped).toBe(true);

    const activity = await asJson(await app.request("/api/v1/activity?limit=9999", { headers: read }));
    expect(activity.limit).toBe(200);
    expect(activity.limit_clamped).toBe(true);

    const inbox = await asJson(await app.request("/api/v1/inbox?limit=999", { headers: write }));
    expect(inbox.limit_clamped).toBe(true);

    const sync = await asJson(
      await app.request(`/api/v1/sync?limit=9999&cursor=${encodeURIComponent("2000-01-01T00:00:00.000Z|x")}`, { headers: read }),
    );
    expect(sync.limit_clamped).toBe(true);
  });

  it("health write_budget names the UTC day timezone and the reset instant", async () => {
    const { app } = setup();
    const health = await asJson(await app.request("/api/v1/health"));
    expect(health.write_budget.day_timezone).toBe("UTC");
    expect(health.write_budget.resets_at).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);
  });

  it("summary_l0 drops a leading H1 equal to the title, outline headings carry block_id", () => {
    // The title comes from the first line, so a note that opens with an H1 never repeats it in L0.
    expect(extractSummaryL0("# 같은 제목\n\n본문만 남는다.")).toBe("본문만 남는다.");
    expect(extractSummaryL0("# 다른 제목\n\n본문")).toBe("본문");
    // A plain-text first line is still both title and L0; only a duplicate H1 is dropped.
    expect(extractSummaryL0("본문 시작\n\n둘째 문단")).toBe("본문 시작 둘째 문단");
    expect(extractSummaryL0("제목 줄\n\n# 제목 줄\n\n본문")).toBe("제목 줄 제목 줄 본문");
  });

  it("`/.well-known/*` answers 404 instead of the SPA shell (and the worker runs first for it)", async () => {
    // Assets serve single-page-application fallback before the worker unless the path is listed.
    const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
    expect(config).toContain('"/.well-known/*"');
    const res = await worker.fetch(
      new Request("https://braidlog-staging.aipodobong.workers.dev/.well-known/assetlinks.json"),
      {} as never,
      { waitUntil: () => undefined } as never,
    );
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("<html");
  });
});

describe("comments incremental + single read", () => {
  it("supports limit, since cursor, view=summary and GET /comments/:cid", async () => {
    const { app, write, read } = setup();
    const note = await seed(app, write, "# 댓글 페이징\n\n본문");
    const post = (content: string) =>
      app.request(`/api/v1/pages/${note.id}/comments`, { method: "POST", headers: write, body: JSON.stringify({ content }) });
    const c1 = (await asJson(await post("첫 번째 댓글"))) as { comment: { id: string } };
    const c2 = (await asJson(await post("두 번째 댓글"))) as { comment: { id: string } };
    await post("세 번째 댓글");

    const page1 = (await asJson(await app.request(`/api/v1/pages/${note.id}/comments?limit=2`, { headers: read }))) as {
      items: Array<{ id: string; content: string }>;
      has_more: boolean;
      next_cursor: string | null;
    };
    expect(page1.items.length).toBe(2);
    expect(page1.has_more).toBe(true);
    expect(page1.next_cursor).toBeTruthy();

    const rest = (await asJson(
      await app.request(`/api/v1/pages/${note.id}/comments?since=${encodeURIComponent(page1.next_cursor ?? "")}`, { headers: read }),
    )) as { items: Array<{ content: string }>; has_more: boolean };
    expect(rest.items.length).toBe(1);
    expect(rest.has_more).toBe(false);
    const allThree = [...page1.items.map((i) => i.content), ...rest.items.map((i) => i.content)].sort();
    expect(allThree).toEqual(["두 번째 댓글", "세 번째 댓글", "첫 번째 댓글"].sort());

    // An ISO timestamp cursor works too.
    const byIso = (await asJson(await app.request(`/api/v1/pages/${note.id}/comments?since=2099-01-01T00:00:00Z`, { headers: read }))) as {
      items: unknown[];
    };
    expect(byIso.items.length).toBe(0);

    const long = "가".repeat(260);
    const longRes = (await asJson(await post(long))) as { comment: { id: string } };
    const summary = (await asJson(await app.request(`/api/v1/pages/${note.id}/comments?view=summary`, { headers: read }))) as {
      view: string;
      items: Array<{ id: string; content: string }>;
    };
    expect(summary.view).toBe("summary");
    expect(summary.items.find((i) => i.id === longRes.comment.id)?.content.length).toBe(200);

    const one = await app.request(`/api/v1/comments/${c2.comment.id}`, { headers: read });
    expect(one.status).toBe(200);
    const oneBody = (await asJson(one)) as { id: string; memo_id: string; comment: { content: string; author: string } };
    expect(oneBody.id).toBe(c2.comment.id);
    expect(oneBody.memo_id).toBe(note.id);
    expect(oneBody.comment.content).toBe("두 번째 댓글");

    const missing = await app.request("/api/v1/comments/does-not-exist", { headers: read });
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("ERR|comment_not_found");
    expect(c1.comment.id).toBeTruthy();
  });
});

describe("public Markdown twins (/p/:slug.md, /blog/:slug.md, /p/shr_:token.md)", () => {
  it("serves text/markdown with ETag/304 and the HTML head links the twin", async () => {
    const { app, admin, write } = setup();
    const human = await signInHuman(app, admin);
    const note = await seed(app, write, "# 마크다운 쌍\n\n공개 본문 **굵게**");
    const published = await app.request("/api/v1/public-posts/publish", {
      method: "POST",
      headers: human,
      body: JSON.stringify({ memo_id: note.id }),
    });
    expect(published.status).toBe(201);
    const { slug } = (await asJson(published)) as { slug: string };

    const md = await app.request(`/p/${slug}.md`);
    expect(md.status).toBe(200);
    expect(md.headers.get("content-type")).toContain("text/markdown");
    const etag = md.headers.get("ETag");
    expect(etag).toBeTruthy();
    const text = await md.text();
    expect(text).toContain("공개 본문 **굵게**");
    expect(text).not.toContain("<html");

    const notModified = await app.request(`/p/${slug}.md`, { headers: { "If-None-Match": etag! } });
    expect(notModified.status).toBe(304);

    const blogMd = await app.request(`/blog/${slug}.md`);
    expect(blogMd.status).toBe(200);
    expect(await blogMd.text()).toBe(text);

    const html = await (await app.request(`/p/${slug}`)).text();
    expect(html).toContain('<link rel="alternate" type="text/markdown" href="');
    expect(html).toContain('.md">');

    // Share link Markdown twin.
    const share = await app.request(`/api/v1/pages/${note.id}/share`, { method: "POST", headers: admin });
    const { token } = (await asJson(share)) as { token: string };
    const shareMd = await app.request(`/p/${token}.md`);
    expect(shareMd.status).toBe(200);
    expect(shareMd.headers.get("content-type")).toContain("text/markdown");
    expect(await shareMd.text()).toContain("공개 본문 **굵게**");
    const shareShell = await app.request(`/p/${token}`);
    expect(shareShell.status).toBe(200);
    expect(await shareShell.text()).toContain(`/p/${token}.md`);
  });
});

it("serves a separately cacheable quick guide with a working operation index", async () => {
  const { app } = setup();
  const url = "/api/v1/agent/guide?view=quick";
  const full = await app.request("/api/v1/agent/guide");
  const quick = await app.request(url);
  const etag = quick.headers.get("etag")!;
  expect(etag).toBeTruthy();
  expect(etag).not.toBe(full.headers.get("etag"));
  expect(quick.headers.get("cache-control")).toContain("max-age");
  expect((await app.request(url, { headers: { "If-None-Match": etag } })).status).toBe(304);
  const body = await quick.text();
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(2000);
  for (const term of ["Bearer", "bootstrap", "limit=5", "view=summary", "section=", "expected_version", "openapi.json", "/mcp", "/llms.txt"]) expect(body).toContain(term);
  const spec = await asJson(await app.request("/api/v1/openapi.json"));
  for (const [path, method] of [["query", "get"], ["pages/{id}", "get"], ["pages/{id}", "patch"]]) {
    expect(body).toContain(spec.paths["/api/v1/" + path][method].operationId);
  }
});
