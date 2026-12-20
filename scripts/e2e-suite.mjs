#!/usr/bin/env node
/**
 * The E2E set, as a CI gate (`npm run e2e`).
 *
 * Ten features, each driven over HTTP against a freshly booted `dist/node.js` — the same build the
 * worker runs, on Node's SQLite. It is deliberately not a unit test: every check goes through
 * authentication, the storage layer and the response shape a browser would consume, which is what
 * "it works on the deployed worker" is supposed to mean.
 *
 * Exit code 0 means all ten passed. Any failure prints its own line and the process exits 1, so a
 * pull request cannot merge on a green test suite and a broken feature.
 */
import { startServer } from "./gate-lib.mjs";

const checks = [];
function record(name, ok, detail) {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} — ${detail}`);
}

async function json(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

const server = await startServer({ seed: 24 });
try {
  const { api, base } = server;

  // 1 — health carries the Phase 3 breaker and the build identity.
  {
    const res = await fetch(`${base}/api/v1/health`);
    const body = await json(res);
    record(
      "health · build + write budget",
      res.ok && typeof body.build_sha === "string" && body.write_budget?.state === "ok",
      `build ${body.build_sha} · budget ${body.write_budget?.used}/${body.write_budget?.budget}`,
    );
  }

  // 2 — the list, its totals and the tag filter agree with each other.
  {
    const query = await json(await api("/api/v1/query?limit=10"));
    const summary = await json(await api("/api/v1/summary"));
    const tag = await json(await api("/api/v1/query?tag=tag3&limit=50"));
    record(
      "list · query + summary + tag filter",
      query.ok && summary.ok && query.total >= 24 && tag.items.every((row) => JSON.stringify(row.tags_json ?? row.tags ?? []).includes("tag3")),
      `total ${query.total} · summary ${summary.notes} · tag3 ${tag.total}`,
    );
  }

  // 3 — a note round trip with the optimistic lock.
  {
    const created = await json(
      await api("/api/v1/ingest", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "# E2E 노트\n\n처음 본문" }),
    );
    const read = await json(await api(`/api/v1/pages/${created.id}`));
    const stale = await api(`/api/v1/pages/${created.id}`, {
      method: "PUT",
      body: JSON.stringify({ expected_version: 99, content: "# 덮어쓰기\n\n본문" }),
    });
    const okWrite = await api(`/api/v1/pages/${created.id}`, {
      method: "PUT",
      body: JSON.stringify({ expected_version: read.version, content: "# E2E 노트\n\n바뀐 본문" }),
    });
    const after = await json(await api(`/api/v1/pages/${created.id}`));
    record(
      "note · create, read, stale-write 409, fresh-write 200",
      read.id === created.id && stale.status === 409 && okWrite.status === 200 && after.version === read.version + 1,
      `v${read.version} → v${after.version}, stale ${stale.status}`,
    );
  }

  // 4 — comments are written and read back.
  {
    const list = await json(await api("/api/v1/query?limit=1"));
    const id = list.items[0].id;
    const posted = await api(`/api/v1/pages/${id}/comments`, {
      method: "POST",
      body: JSON.stringify({ content: "E2E 댓글" }),
    });
    const comments = await json(await api(`/api/v1/pages/${id}/comments`));
    record(
      "comments · post + list",
      posted.ok && comments.items.some((row) => row.content === "E2E 댓글"),
      `${comments.items.length} comments`,
    );
  }

  // 5 — trash then restore.
  {
    const created = await json(
      await api("/api/v1/ingest", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "# 휴지통 대상\n\n본문" }),
    );
    const deleted = await api(`/api/v1/pages/${created.id}`, { method: "DELETE" });
    const trashed = await api(`/api/v1/pages/${created.id}`);
    const restored = await api(`/api/v1/pages/${created.id}/restore`, { method: "POST" });
    const back = await api(`/api/v1/pages/${created.id}`);
    record(
      "trash · delete → 404 page_trashed → restore → 200",
      deleted.ok && trashed.status === 404 && restored.ok && back.status === 200,
      `delete ${deleted.status}, trashed ${trashed.status}, restore ${restored.status}`,
    );
  }

  // 6 — the change feed, with its weak ETag.
  {
    const first = await api("/api/v1/changes?limit=5");
    const body = await json(first);
    const etag = first.headers.get("etag");
    const second = await api("/api/v1/changes?limit=5", { headers: { "If-None-Match": etag } });
    record(
      "changes · page + weak ETag 304",
      first.ok && body.items.length > 0 && /^W\//.test(etag ?? "") && second.status === 304,
      `${body.items.length} items · etag ${etag?.slice(0, 18)}… · revalidate ${second.status}`,
    );
  }

  // 7 — the 1-second cursor poll.
  {
    const head = await json(await api("/api/v1/sync"));
    const created = await json(
      await api("/api/v1/ingest", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "# 동기화 노트\n\n본문" }),
    );
    const poll = await api(`/api/v1/sync?cursor=${encodeURIComponent(head.cursor)}`);
    const page = await json(poll);
    const again = await api(`/api/v1/sync?cursor=${encodeURIComponent(head.cursor)}`, {
      headers: { "If-None-Match": poll.headers.get("etag") },
    });
    record(
      "sync · cursor poll + 304",
      page.items.some((row) => row.id === created.id) && again.status === 304,
      `${page.items.length} items · revalidate ${again.status}`,
    );
  }

  // 8 — MCP: the note tools plus the agent inbox pair (added 2026-12-19), a summary call and a
  // comment call. The count check went stale when get_inbox/ack_inbox joined the tool list.
  {
    const list = await json(
      await api("/api/v1/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }),
    );
    const notes = await json(await api("/api/v1/query?limit=1"));
    const comment = await json(
      await api("/api/v1/mcp", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "add_comment", arguments: { id: notes.items[0].id, content: "MCP 댓글" } },
        }),
      }),
    );
    const summary = await json(
      await api("/api/v1/mcp", {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_summary", arguments: {} } }),
      }),
    );
    const tools = list.result?.tools ?? [];
    const names = tools.map((tool) => tool.name);
    const required = [
      "get_inbox",
      "ack_inbox",
      "query_notes",
      "read_note",
      "list_comments",
      "ingest_note",
      "get_summary",
      "update_note",
      "add_comment",
    ];
    record(
      "mcp · tools + get_summary + add_comment",
      required.every((name) => names.includes(name)) && comment.result && summary.result,
      names.join(", "),
    );
  }

  // 9 — the public blog: publish, serve, and the sanitised bake.
  {
    const user = await api("/api/v1/auth/users", {
      method: "POST",
      body: JSON.stringify({ username: "e2eowner", password: "gate-password-123", agent_id: "e2eowner" }),
    });
    const login = await json(
      await fetch(`${base}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "e2eowner", password: "gate-password-123" }),
      }),
    );
    const human = { Authorization: `Bearer ${login.token}`, "Content-Type": "application/json" };
    const note = await json(
      await api("/api/v1/ingest", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "# 공개 글\n\n공개 본문입니다." }),
    );
    const published = await json(
      await fetch(`${base}/api/v1/public-posts/publish`, {
        method: "POST",
        headers: human,
        body: JSON.stringify({ memo_id: note.id, html: "<h2>구운 본문</h2><script>alert(1)</script>" }),
      }),
    );
    const page = await fetch(`${base}/p/${published.slug}`);
    const html = await page.text();
    record(
      "blog · publish with a bake → /p/:slug",
      user.ok && page.ok && html.includes("구운 본문") && !html.includes("<script>alert(1)</script>"),
      `publish ${published.ok ? 201 : "?"} · page ${page.status} · sanitised ${published.baked_removed} tags`,
    );
  }

  // 10 — the restore drill and the push surface.
  {
    const verify = await json(await api("/api/v1/export/verify", { method: "POST" }));
    const push = await json(await api("/api/v1/push/settings"));
    const exportRes = await api("/api/v1/export");
    const exported = await json(exportRes);
    record(
      "export · verify drill + JSON export + push settings",
      verify.ok && exported.counts?.notes > 0 && push.ok && push.configured === false,
      `notes ${exported.counts?.notes} · comments ${exported.counts?.comments} · push configured ${push.configured}`,
    );
  }
} finally {
  await server.stop();
}

const failed = checks.filter((check) => !check.ok);
console.log(`\nE2E: ${checks.length - failed.length}/${checks.length} PASS`);
if (failed.length > 0) {
  console.error(`Failed: ${failed.map((check) => check.name).join(" · ")}`);
  process.exit(1);
}
