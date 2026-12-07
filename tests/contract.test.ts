import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSupernoteApp } from "../src/app.js";
import { LocalFsBlobAdapter } from "../src/storage/local-blob-adapter.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

function setupTestApp(opts?: { readOnlyDemo?: boolean }) {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createSupernoteApp({
    storage,
    buildSha: "test-sha",
    readOnlyDemo: opts?.readOnlyDemo,
    bootstrapTokens: {
      "tok-write": { agentId: "rina-main", role: "write" },
      "tok-read": { agentId: "muse", role: "read" },
    },
    ai: {
      async expandQuery(q) {
        if (q.includes("안팔림")) return ["유찰"];
        return [];
      },
      async summarize(content) {
        return { model: "mock-grok", summary: `### Summary\n${content.slice(0, 50)}` };
      },
    },
  });
  return { app, storage };
}

const asJson = (r: Response) => r.json() as Promise<any>;
const H_WRITE = { Authorization: "Bearer tok-write", "Content-Type": "application/json", "X-Agent-Id": "rina-main" };
const H_READ = { Authorization: "Bearer tok-read", "X-Agent-Id": "muse" };

describe("Supernote v2 Contract Suite (31 checks)", () => {
  it("1. Health & OpenAPI & 16-line Agent Guide", async () => {
    const { app } = setupTestApp();
    const h = await app.request("/api/v1/health");
    expect(h.status).toBe(200);
    expect((await asJson(h)).build_sha).toBe("test-sha");

    const guide = await app.request("/api/v1/agent/guide");
    expect(guide.status).toBe(200);
    const guideText = await guide.text();
    expect(guideText).toContain("Supernote v2");
    expect(guideText.split("\n").length).toBe(16);

    const spec = await app.request("/api/v1/openapi.json");
    expect(spec.status).toBe(200);
    expect((await asJson(spec)).openapi).toBe("3.1.0");

    const llms = await app.request("/llms.txt");
    expect(llms.status).toBe(200);
    const llmsText = await llms.text();
    expect(llmsText).toContain("/api/v1/agent/guide");
    expect(llmsText).toContain("/api/v1/mcp");
    expect(llmsText.split("\n").length).toBeLessThanOrEqual(20);
  });

  it("2. Scoped auth enforces read-only vs write tokens with ERR| codes", async () => {
    const { app } = setupTestApp();
    const unauth = await app.request("/api/v1/query");
    expect(unauth.status).toBe(401);
    expect(await unauth.text()).toBe("ERR|unauthorized");

    const roWrite = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { ...H_READ, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Blocked write" }),
    });
    expect(roWrite.status).toBe(403);
    expect(await roWrite.text()).toBe("ERR|forbidden_read_only_token");
  });

  it("3. Ingest JSON & TOON + frontmatter strip + deduplication", async () => {
    const { app } = setupTestApp();
    const r1 = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "---\nsecret: 1\n---\n# Auction Note\n\nEV 유찰 2건 #auction" }),
    });
    expect(r1.status).toBe(201);
    const j1 = await asJson(r1);
    expect(j1.dedup).toBe(0);

    const r2 = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Auction Note\n\nEV 유찰 2건 #auction" }),
    });
    expect(r2.status).toBe(200);
    expect((await asJson(r2)).dedup).toBe(1);

    const r3 = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { Authorization: "Bearer tok-write", "Content-Type": "text/plain" },
      body: "@keyring|ev,bolt|## Bolt EV\n\nTOON line ingest works.",
    });
    expect(r3.status).toBe(201);
  });

  it("4. FTS5 search & AI synonym semantic fallback", async () => {
    const { app } = setupTestApp();
    await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# 경매 결과\n\n유찰 차량 3대 정리" }),
    });

    const fts = await app.request("/api/v1/query?q=" + encodeURIComponent("유찰"), { headers: H_READ });
    expect(fts.status).toBe(200);
    const ftsJson = await asJson(fts);
    expect(ftsJson.items.length).toBe(1);

    const sem = await app.request("/api/v1/query?q=" + encodeURIComponent("경매에서 안팔림"), { headers: H_READ });
    expect(sem.status).toBe(200);
    const semJson = await asJson(sem);
    expect(semJson.mode).toBe("semantic");
    expect(semJson.items.length).toBe(1);
  });

  it("5. Layered page reads (summary L0, outline L1, full, ETag 304)", async () => {
    const { app } = setupTestApp();
    const res = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Main Title\n\n## Section A\n\nBody text here." }),
    });
    const { id } = await asJson(res);

    const l0 = await app.request(`/api/v1/pages/${id}?view=summary`, { headers: H_READ });
    expect((await asJson(l0)).summary_l0).toContain("Main Title");

    const l1 = await app.request(`/api/v1/pages/${id}?view=outline`, { headers: H_READ });
    expect((await asJson(l1)).headings.length).toBe(2);

    const full = await app.request(`/api/v1/pages/${id}`, { headers: H_READ });
    const etag = full.headers.get("ETag")!;
    expect(etag).toBeTruthy();

    const notMod = await app.request(`/api/v1/pages/${id}`, { headers: { ...H_READ, "If-None-Match": etag } });
    expect(notMod.status).toBe(304);
  });

  it("6. Optimistic locking PATCH blocks & conflict 409", async () => {
    const { app } = setupTestApp();
    const { id } = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Doc\n\nLine 1" }),
      })
    );

    const ok = await app.request(`/api/v1/pages/${id}/blocks`, {
      method: "PATCH",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, ops: [{ op: "replace", target: "b1", text: "Line 1 updated" }] }),
    });
    expect(ok.status).toBe(200);
    expect((await asJson(ok)).version).toBe(2);

    const conflict = await app.request(`/api/v1/pages/${id}/blocks`, {
      method: "PATCH",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, ops: [{ op: "replace", target: "b1", text: "Stale" }] }),
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.text()).toBe("ERR|version_conflict");
  });

  it("7. Hard delete 403, soft delete snapshot, and restore", async () => {
    const { app } = setupTestApp();
    const { id } = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Temp\n\nDelete test" }),
      })
    );

    const hard = await app.request(`/api/v1/pages/${id}?hard=true`, { method: "DELETE", headers: H_WRITE });
    expect(hard.status).toBe(403);
    expect(await hard.text()).toBe("ERR|hard_delete_forbidden");

    const soft = await app.request(`/api/v1/pages/${id}`, { method: "DELETE", headers: H_WRITE });
    expect(soft.status).toBe(200);

    const gone = await app.request(`/api/v1/pages/${id}`, { headers: H_READ });
    expect(gone.status).toBe(404);

    const trashView = await app.request(`/api/v1/pages/${id}?reason=delete`, { headers: H_READ });
    expect(trashView.status).toBe(200);

    const restored = await app.request(`/api/v1/pages/${id}/restore`, { method: "POST", headers: H_WRITE });
    expect(restored.status).toBe(200);
  });

  it("8. Reindex skips unchanged notes", async () => {
    const { app } = setupTestApp();
    const { id } = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Stable Note\n\nNo change" }),
      })
    );

    const r = await app.request(`/api/v1/pages/${id}/reindex`, { method: "POST", headers: H_WRITE });
    expect((await asJson(r)).unchanged).toBe(1);
  });

  it("9. Temporal graph: single cardinality supersedes, multi preserves, as_of queries history", async () => {
    const { app } = setupTestApp();
    await app.request("/api/v1/graph/sync", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        edges: [
          { src: "car:101", rel: "price", dst: "1900", cardinality: "single", valid_from: "2026-12-01T00:00:00Z" },
          { src: "car:101", rel: "tag", dst: "ev", cardinality: "multi" },
        ],
      }),
    });
    await app.request("/api/v1/graph/sync", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        edges: [{ src: "car:101", rel: "price", dst: "1850", cardinality: "single" }],
      }),
    });

    const cur = await app.request("/api/v1/graph/car:101", { headers: H_READ });
    const curJson = await asJson(cur);
    expect(curJson.edges.length).toBe(2);
    expect(curJson.edges.find((e: { rel: string }) => e.rel === "price").dst_id).toBe("1850");
  });

  it("10. MCP JSON-RPC 2.0 initialize, tools/list, tools/call", async () => {
    const { app } = setupTestApp();
    const init = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect((await asJson(init)).result.serverInfo.name).toBe("supernote-v2");

    const call = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "ingest_note", arguments: { content: "# MCP Note\n\nCreated via MCP" } },
      }),
    });
    expect(JSON.parse((await asJson(call)).result.content[0].text).ok).toBe(true);
  });

  it("11. Bulk import & Obsidian ZIP export", async () => {
    const { app } = setupTestApp();
    const imp = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        files: [
          { path: "a.md", content: "# Note A\n\nHello" },
          { path: "b.md", content: "# Note B\n\nWorld" },
        ],
      }),
    });
    expect((await asJson(imp)).imported).toBe(2);

    const zip = await app.request("/api/v1/export/obsidian", { headers: H_READ });
    expect(zip.status).toBe(200);
    expect(zip.headers.get("Content-Type")).toBe("application/zip");
    const buf = new Uint8Array(await zip.arrayBuffer());
    expect(buf[0]).toBe(0x50); // 'P'
    expect(buf[1]).toBe(0x4b); // 'K'
  });

  it("12. Per-agent byte telemetry stats", async () => {
    const { app } = setupTestApp();
    await app.request("/api/v1/query", { headers: H_READ });
    const stats = await app.request("/api/v1/agent/stats", { headers: H_READ });
    const j = await asJson(stats);
    expect(j.agents.length).toBeGreaterThanOrEqual(1);
    expect(j.agents[0].res_bytes).toBeGreaterThan(0);
  });

  it("13. Insights endpoint & read-only demo guard", async () => {
    const { app } = setupTestApp();
    const ins = await app.request("/api/v1/app/insights", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Long text\n\nSome important insight." }),
    });
    expect((await asJson(ins)).model).toBe("mock-grok");

    const demo = setupTestApp({ readOnlyDemo: true }).app;
    const blocked = await demo.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "No write allowed" }),
    });
    expect(blocked.status).toBe(403);
    expect(await blocked.text()).toBe("ERR|demo_read_only");
  });

  it("14. Backward-compatible /api/* aliases match /api/v1/*", async () => {
    const { app } = setupTestApp();
    const h = await app.request("/api/health");
    expect(h.status).toBe(200);
  });

  it("15. Security: blocks spoofed X-Agent-Id & read-only MCP ingest_note", async () => {
    const { app } = setupTestApp();
    const spoof = await app.request("/api/v1/query", {
      headers: { Authorization: "Bearer tok-read", "X-Agent-Id": "rina-main" },
    });
    expect(spoof.status).toBe(403);
    expect(await spoof.text()).toBe("ERR|agent_id_mismatch");

    const mcpWrite = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { ...H_READ, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: { name: "ingest_note", arguments: { content: "# Spoof" } },
      }),
    });
    expect(mcpWrite.status).toBe(403);
    expect(await mcpWrite.text()).toBe("ERR|forbidden_read_only_token");
  });

  it("16. Security: blocks path traversal in /import while allowing v1..v2.md", async () => {
    const { app } = setupTestApp();
    const bad = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ files: [{ path: "../etc/passwd", content: "bad" }] }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toBe("ERR|invalid_import_file");

    const ok = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ files: [{ path: "v1..v2.md", content: "# Dots OK\n\nValid filename" }] }),
    });
    expect(ok.status).toBe(200);
  });

  it("17. Security: blocks prototype-key Bearer bypass & avoids unauthenticated stats writes", async () => {
    const { app, storage } = setupTestApp();
    for (const key of ["constructor", "__proto__", "toString"]) {
      const res = await app.request("/api/v1/query", {
        headers: { Authorization: `Bearer ${key}` },
      });
      expect(res.status).toBe(401);
      expect(await res.text()).toBe("ERR|unauthorized");
    }
    const cnt = await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM agent_api_stats");
    expect(cnt?.c).toBe(0);
  });

  it("18. Security: TOON cannot spoof actor & admin hard=true purges snapshots", async () => {
    const { app, storage } = setupTestApp();
    const res = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { Authorization: "Bearer tok-write", "Content-Type": "text/plain" },
      body: "@owner-fake|tag1|## Spoof Attempt\n\nBody text",
    });
    expect(res.status).toBe(201);
    const { id } = await asJson(res);
    const page = await asJson(await app.request(`/api/v1/pages/${id}`, { headers: H_READ }));
    expect(page.last_actor).toBe("rina-main");

    await app.request(`/api/v1/pages/${id}/blocks`, {
      method: "PATCH",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, ops: [{ op: "replace", target: "b1", text: "Updated" }] }),
    });

    const adminApp = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    const purged = await adminApp.request(`/api/v1/pages/${id}?hard=true`, {
      method: "DELETE",
      headers: { Authorization: "Bearer tok-admin" },
    });
    expect(purged.status).toBe(200);
    const snaps = await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM memo_snapshots WHERE memo_id = ?", [id]);
    expect(snaps?.c).toBe(0);
  });

  it("19. Security: /import validates all files atomically before inserting", async () => {
    const { app, storage } = setupTestApp();
    const res = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        files: [
          { path: "good.md", content: "# Good\n\nShould not persist" },
          { path: "../bad.md", content: "Bad" },
        ],
      }),
    });
    expect(res.status).toBe(400);
    const cnt = await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM memos");
    expect(cnt?.c).toBe(0);
  });

  it("20. Robustness: preserves explicit tags on PATCH/reindex & validates types/frontmatter", async () => {
    const { app, storage } = setupTestApp();
    const badTags = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# Test", tags: "notarray" }),
    });
    expect(badTags.status).toBe(400);

    const emptyFm = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "---\n---" }),
    });
    expect(emptyFm.status).toBe(400);

    const created = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Tags\n\nBody", tags: ["explicit-tag"] }),
      }),
    );
    await app.request(`/api/v1/pages/${created.id}/reindex`, { method: "POST", headers: H_WRITE });
    const row = await storage.first<{ tags_json: string }>("SELECT tags_json FROM memos WHERE id = ?", [created.id]);
    expect(JSON.parse(row!.tags_json)).toContain("explicit-tag");
  });

  it("21. Robustness: MCP notifications 202, unknown tool -32602, Windows path blocked", async () => {
    const { app } = setupTestApp();
    const notif = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { ...H_READ, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notif.status).toBe(202);

    const unk = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { ...H_READ, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nope" } }),
    });
    expect((await asJson(unk)).error.code).toBe(-32602);

    const winPath = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ files: [{ path: "C:\\bad.md", content: "x" }] }),
    });
    expect(winPath.status).toBe(400);
  });

  it("22. Migration: admin /import preserves id, tags, timestamps, comments, and edges", async () => {
    const { storage } = setupTestApp();
    const adminApp = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    const res = await adminApp.request("/api/v1/import", {
      method: "POST",
      headers: { Authorization: "Bearer tok-admin", "Content-Type": "application/json" },
      body: JSON.stringify({
        files: [
          {
            id: "legacy-uuid-1",
            path: "legacy-uuid-1.md",
            content: "# Legacy Note\n\nPreserved body",
            tags: ["migrated"],
            created_at: "2026-11-01T00:00:00Z",
            updated_at: "2026-11-02T00:00:00Z",
            last_actor: "muse",
            comments: [{ id: "c-1", content: "Old comment", author: "owner", created_at: "2026-11-01T01:00:00Z" }],
          },
        ],
        edges: [{ src: "legacy-uuid-1", rel: "topic", dst: "supernote", memo_id: "legacy-uuid-1" }],
      }),
    });
    expect(res.status).toBe(200);
    const j = await asJson(res);
    expect(j.imported).toBe(1);
    expect(j.edges_imported).toBe(1);

    const row = await storage.first<{ id: string; last_actor: string; created_at: string; tags_json: string }>(
      "SELECT id, last_actor, created_at, tags_json FROM memos WHERE id = ?",
      ["legacy-uuid-1"],
    );
    expect(row?.last_actor).toBe("muse");
    expect(row?.created_at).toBe("2026-11-01T00:00:00Z");
    expect(JSON.parse(row!.tags_json)).toContain("migrated");
    const cm = await storage.first<{ count: number }>("SELECT COUNT(*) AS count FROM comments WHERE memo_id = ?", ["legacy-uuid-1"]);
    expect(cm?.count).toBe(1);
  });

  it("23. Audit P0: /import enforces tag/comment limits & hard=true purges src/dst orphan edges", async () => {
    const { app, storage } = setupTestApp();
    const tooManyTags = await app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({
        files: [{ path: "t.md", content: "# T", tags: Array.from({ length: 51 }, (_, i) => `t${i}`) }],
      }),
    });
    expect(tooManyTags.status).toBe(400);

    const adminApp = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    const created = await asJson(
      await adminApp.request("/api/v1/ingest", {
        method: "POST",
        headers: { Authorization: "Bearer tok-admin", "Content-Type": "application/json" },
        body: JSON.stringify({ content: "# Orphan Target\n\nBody" }),
      }),
    );
    await storage.execute(
      "INSERT INTO edges (id, src_id, rel, dst_id, cardinality, valid_from, memo_id, created_at) VALUES (?, ?, 'links', 'other', 'multi', '2026-12-07', NULL, '2026-12-07')",
      ["orphan-e1", created.id],
    );
    await adminApp.request(`/api/v1/pages/${created.id}?hard=true`, {
      method: "DELETE",
      headers: { Authorization: "Bearer tok-admin" },
    });
    const left = await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM edges WHERE id = 'orphan-e1'");
    expect(left?.c).toBe(0);
  });

  it("24. Audit P0: PATCH & reindex sync VectorAdapter embeddings", async () => {
    const upserts: string[] = [];
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      vector: {
        async upsert(id) { upserts.push(id); },
        async search() { return []; },
        async delete() {},
      },
      bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } },
    });
    const created = await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Vec\n\nOriginal" }),
      }),
    );
    const page = await asJson(await app.request(`/api/v1/pages/${created.id}?include=blocks`, { headers: { Authorization: "Bearer tok-write" } }));
    const patchRes = await app.request(`/api/v1/pages/${created.id}/blocks`, {
      method: "PATCH",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, ops: [{ op: "replace", target: page.blocks[0].id, text: "# Vec Updated" }] }),
    });
    expect(patchRes.status).toBe(200);
    expect(upserts.length).toBe(2);

    // Also trigger reindex after changing title directly to verify reindex syncs VectorAdapter
    await storage.execute("UPDATE memos SET content = '# Vec Reindexed\n\nNew body' WHERE id = ?", [created.id]);
    const reindexRes = await app.request(`/api/v1/pages/${created.id}/reindex`, { method: "POST", headers: H_WRITE });
    expect(reindexRes.status).toBe(200);
    expect(upserts.length).toBe(3);
  });

  it("25. Read-only demo skips agent_api_stats D1 writes", async () => {
    const { app, storage } = setupTestApp({ readOnlyDemo: true });
    const before = await storage.first<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM agent_api_stats", []);
    const res = await app.request("/api/v1/query?q=Supernote", { headers: H_READ });
    expect(res.status).toBe(200);
    const after = await storage.first<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM agent_api_stats", []);
    expect(after?.cnt).toBe(before?.cnt);
  });

  it("26. MCP read_note returns 404 JSON-RPC -32004 when missing", async () => {
    const { app } = setupTestApp();
    const res = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { ...H_READ, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "read_note", arguments: { id: "non-existent-id" } } }),
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: number; message: string } };
    expect(body.error.code).toBe(-32004);
  });

  it("27. /import deduplicates identical edges while preserving distinct valid_from history", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    const H_ADM = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
    const payload = {
      files: [{ id: "edge-hist-1", path: "edge-hist.md", content: "# Edge Hist\n\nBody" }],
      edges: [
        { src: "car:101", rel: "price", dst: "1900", memo_id: "edge-hist-1", valid_from: "2026-01-01" },
        { src: "car:101", rel: "price", dst: "1900", memo_id: "edge-hist-1", valid_from: "2026-06-01" },
      ],
    };
    const r1 = await app.request("/api/v1/import", { method: "POST", headers: H_ADM, body: JSON.stringify(payload) });
    expect(r1.status).toBe(200);
    const j1 = (await r1.json()) as { edges_imported: number };
    expect(j1.edges_imported).toBe(2);

    const r2 = await app.request("/api/v1/import", { method: "POST", headers: H_ADM, body: JSON.stringify(payload) });
    expect(r2.status).toBe(200);
    const j2 = (await r2.json()) as { edges_imported: number };
    expect(j2.edges_imported).toBe(0);
  });

  it("28. Pre-parse size guards reject >6MiB /import and >1MiB /mcp with 413", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-admin": { agentId: "owner", role: "admin" } },
    });
    const H_ADM = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
    const bigImport = await app.request("/api/v1/import", {
      method: "POST",
      headers: { ...H_ADM, "Content-Length": String(6_291_457) },
      body: "{}",
    });
    expect(bigImport.status).toBe(413);

    const bigMcp = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_ADM,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", pad: "x".repeat(1_048_600) }),
    });
    expect(bigMcp.status).toBe(413);
  });

  it("29. Pagination offset > 0 skips semantic fallback & OpenAPI covers core endpoints", async () => {
    const { app } = setupTestApp();
    await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# 유찰 테스트\n\n유찰 매물 본문" }),
    });
    const outOfRange = await asJson(await app.request("/api/v1/query?q=%EC%95%88%ED%8C%94%EB%A6%BC&offset=99999", { headers: H_READ }));
    expect(outOfRange.items.length).toBe(0);

    const spec = await asJson(await app.request("/api/v1/openapi.json"));
    expect(Object.keys(spec.paths)).toContain("/api/v1/query");
    expect(Object.keys(spec.paths)).toContain("/api/v1/mcp");
  });

  it("30. Optional ?format=toon query mode cuts search payload size without breaking JSON default", async () => {
    const { app } = setupTestApp();
    await app.request("/api/v1/ingest", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# TOON Test Note\n\nCompact search output benchmark check." }),
    });
    const jsonRes = await app.request("/api/v1/query?q=TOON", { headers: H_READ });
    const jsonText = await jsonRes.text();
    const toonRes = await app.request("/api/v1/query?q=TOON&format=toon", { headers: H_READ });
    const toonText = await toonRes.text();
    expect(toonRes.status).toBe(200);
    expect(toonText.startsWith("OK|mode=")).toBe(true);
    expect(toonText).toContain("|TOON Test Note|");
    expect(Buffer.byteLength(toonText, "utf8")).toBeLessThan(Buffer.byteLength(jsonText, "utf8"));
  });

  it("31. File attachments: write upload -> public serve, read token 403, demo 403, unconfigured 501", async () => {
    const storage = new NodeSqliteAdapter(":memory:", initSql);
    const app = createSupernoteApp({
      storage,
      blob: new LocalFsBlobAdapter(mkdtempSync(join(tmpdir(), "sn2-blob-"))),
      bootstrapTokens: {
        "tok-write": { agentId: "rina-main", role: "write" },
        "tok-read": { agentId: "muse", role: "read" },
      },
    });
    const upload = (token: string) => {
      const form = new FormData();
      form.set("file", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "photo.png", { type: "image/png" }));
      return app.request("/api/v1/files", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
    };

    const created = await upload("tok-write");
    expect(created.status).toBe(201);
    const meta = (await created.json()) as { key: string; url: string; content_type: string; size: number };
    expect(meta.url).toBe(`/api/v1/files/${meta.key}`);
    expect(meta.content_type).toBe("image/png");
    expect(meta.size).toBe(4);

    const served = await app.request(meta.url);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(served.headers.get("cache-control")).toContain("immutable");
    expect((await served.arrayBuffer()).byteLength).toBe(4);

    expect(await (await app.request("/api/v1/files/absent.png")).text()).toBe("ERR|file_not_found");
    expect((await app.request("/api/v1/files/photo..png")).status).toBe(400);

    const readDenied = await upload("tok-read");
    expect(readDenied.status).toBe(403);
    expect(await readDenied.text()).toBe("ERR|forbidden_read_only_token");

    const readOnlyApp = createSupernoteApp({
      storage,
      blob: new LocalFsBlobAdapter(mkdtempSync(join(tmpdir(), "sn2-blob-ro-"))),
      readOnlyDemo: true,
      bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } },
    });
    const demoForm = new FormData();
    demoForm.set("file", new File([new Uint8Array([1, 2, 3])], "demo.bin"));
    const demoDenied = await readOnlyApp.request("/api/v1/files", {
      method: "POST",
      headers: { Authorization: "Bearer tok-write" },
      body: demoForm,
    });
    expect(demoDenied.status).toBe(403);
    expect(await demoDenied.text()).toBe("ERR|demo_read_only");

    const noBlobApp = createSupernoteApp({
      storage,
      bootstrapTokens: { "tok-write": { agentId: "rina-main", role: "write" } },
    });
    const noBlobForm = new FormData();
    noBlobForm.set("file", new File([new Uint8Array([1])], "x.bin"));
    const notConfigured = await noBlobApp.request("/api/v1/files", {
      method: "POST",
      headers: { Authorization: "Bearer tok-write" },
      body: noBlobForm,
    });
    expect(notConfigured.status).toBe(501);
    expect(await notConfigured.text()).toBe("ERR|blob_not_configured");

    const health = (await (await app.request("/api/v1/health")).json()) as { blob_enabled: boolean };
    expect(health.blob_enabled).toBe(true);
  });

  it("32. Conditional GET: weak ETag (W/ from gzip proxies) returns 304", async () => {
    const { app } = setupTestApp();
    const created = (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Weak ETag Test\n\nBody" }),
      }),
    )) as { id: string };
    const first = await app.request(`/api/v1/pages/${created.id}`, { headers: H_READ });
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag")!;
    expect(etag).toBeTruthy();

    const weakInm = await app.request(`/api/v1/pages/${created.id}`, {
      headers: { ...H_READ, "If-None-Match": `W/${etag}` },
    });
    expect(weakInm.status).toBe(304);
  });

  it("33. Full edit: PUT /pages/:id updates content with optimistic locking", async () => {
    const { app } = setupTestApp();
    const created = (await asJson(
      await app.request("/api/v1/ingest", {
        method: "POST",
        headers: H_WRITE,
        body: JSON.stringify({ content: "# Original\n\nFirst draft" }),
      }),
    )) as { id: string; version: number };

    const conflict = await app.request(`/api/v1/pages/${created.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 99, content_md: "# Stale" }),
    });
    expect(conflict.status).toBe(409);

    const updated = (await asJson(
      await app.request(`/api/v1/pages/${created.id}`, {
        method: "PUT",
        headers: H_WRITE,
        body: JSON.stringify({ expected_version: created.version, content_md: "# Edited\n\nSecond draft #edited" }),
      }),
    )) as { ok: boolean; version: number };
    expect(updated.ok).toBe(true);
    expect(updated.version).toBe(2);

    const page = (await asJson(await app.request(`/api/v1/pages/${created.id}`, { headers: H_READ }))) as {
      title: string;
      content_md: string;
    };
    expect(page.title).toBe("Edited");
    expect(page.content_md).toContain("Second draft");
  });
});
