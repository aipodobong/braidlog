// 2026-12-23 API 전수 대조 갭 15건 — P1 4 · P2 6 · P3 5 통합 검증.
// 1) append/prepend  2) ?section=  3) replace_text  4) heading-target ops
// 5) query?snippet=1  6) MCP parity  7) todo toggle  8) table/list partial edit
// 9) view=meta · fields · include=none · HEAD  10) history meta/version/diff
// 11) ingest?mode=upsert  12) batch  13) short id everywhere  14) OpenAPI coverage
// 15) meta/:key · frontmatter/:key
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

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
    buildSha: "api-gap-15-test",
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

async function create(app: ReturnType<typeof setup>["app"], headers: Record<string, string>, content: string, extra: Record<string, unknown> = {}) {
  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers,
    body: JSON.stringify({ content, ...extra }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; version: number };
}

const BLOCKS = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };

function patchBlocks(app: ReturnType<typeof setup>["app"], id: string, body: Record<string, unknown>, headers: Record<string, string> = BLOCKS) {
  return app.request(`/api/v1/pages/${id}/blocks`, { method: "PATCH", headers, body: JSON.stringify(body) });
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

describe("P1 #1 — one-call append / prepend", () => {
  it("appends at the end preserving a blank line, refuses a stale expected_version with X-Current-Version", async () => {
    const { app, write } = setup();
    const note = await create(app, write, "# Log\n\nfirst\n\nsecond");
    const res = await app.request(`/api/v1/pages/${note.id}/append`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content_md: "- third", expected_version: 1, edit_reason: "daily log" }),
    });
    expect(res.status).toBe(200);
    const body = await asJson(res);
    expect(body).toMatchObject({ ok: true, id: note.id, version: 2, title: "Log" });
    expect(body.appended_blocks.length).toBeGreaterThan(0);
    expect(body.url).toBe(`/?note=${note.id}`);
    const page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toBe("# Log\n\nfirst\n\nsecond\n\n- third");
    expect(page.version).toBe(2);

    const stale = await app.request(`/api/v1/pages/${note.id}/append`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content_md: "x", expected_version: 1 }),
    });
    expect(stale.status).toBe(409);
    expect(stale.headers.get("x-current-version")).toBe("2");
    expect(await stale.text()).toBe("ERR|version_conflict");

    // Both aliases are accepted, and a missing field is a 400 with the field named in JSON mode.
    const bad = await app.request(`/api/v1/pages/${note.id}/append?format=json`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content_md: "x" }),
    });
    expect(bad.status).toBe(400);
    const badBody = await asJson(bad);
    expect(badBody.error).toBe("ERR|invalid_patch_payload");
    expect(badBody.missing).toContain("expected_version");
  });

  it("prepends at the document start / section top; heading append lands at the end of that section", async () => {
    const { app, write } = setup();
    const note = await create(app, write, "## A\n\na body\n\n## B\n\nb body");
    const prep = await app.request(`/api/v1/pages/${note.id}/prepend`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content_md: "# Top\n\nintro", expected_version: 1 }),
    });
    expect(prep.status).toBe(200);
    let page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toBe("# Top\n\nintro\n\n## A\n\na body\n\n## B\n\nb body");
    expect(page.title).toBe("Top");

    const toSection = await app.request(`/api/v1/pages/${note.id}/append`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content_md: "- added to A", expected_version: 2, heading: "A" }),
    });
    expect(toSection.status).toBe(200);
    const sectionBody = await asJson(toSection);
    expect(sectionBody.section).toMatchObject({ level: 2, text: "A" });
    page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toBe("# Top\n\nintro\n\n## A\n\na body\n\n- added to A\n\n## B\n\nb body");

    const headingPrep = await app.request(`/api/v1/pages/${note.id}/prepend`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content_md: "- first in A", expected_version: 3, heading: "A" }),
    });
    expect(headingPrep.status).toBe(200);
    page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toBe("# Top\n\nintro\n\n## A\n\n- first in A\n\na body\n\n- added to A\n\n## B\n\nb body");

    // A heading that does not exist is a 400 whose JSON carries the available headings.
    const missing = await app.request(`/api/v1/pages/${note.id}/append?format=json`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content_md: "x", expected_version: 4, heading: "Nope" }),
    });
    expect(missing.status).toBe(400);
    const missingBody = await asJson(missing);
    expect(missingBody.error).toBe("ERR|section_not_found");
    expect(missingBody.available_headings.map((h: any) => h.text)).toEqual(["Top", "A", "B"]);

    // create_if_missing adds the heading at the end.
    const created = await app.request(`/api/v1/pages/${note.id}/append`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content_md: "- new section line", expected_version: 4, heading: "C", create_if_missing: true }),
    });
    expect(created.status).toBe(200);
    page = await asJson(await app.request(`/api/v1/pages/${note.id}?include=content_md`, { headers: write }));
    expect(page.content_md.endsWith("## C\n\n- new section line")).toBe(true);
  });

  it("an empty (heading-only) note takes the snippet as its whole body, and short ids resolve", async () => {
    const { app, write } = setup();
    const note = await create(app, write, "# Only");
    const res = await app.request(`/api/v1/pages/${note.id.slice(0, 8)}/append`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content_md: "body text", expected_version: 1 }),
    });
    expect(res.status).toBe(200);
    const page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toBe("# Only\n\nbody text");
  });
});

describe("P1 #2 — section (heading) and block-window reads", () => {
  const DOC = [
    "# Doc",
    "",
    "## Alpha",
    "",
    "alpha body",
    "",
    "### Alpha one",
    "",
    "alpha one body",
    "",
    "#### deep",
    "",
    "deep body",
    "",
    "## Beta",
    "",
    "beta body",
    "",
    "## Notes",
    "",
    "first notes",
    "",
    "## Notes",
    "",
    "second notes",
  ].join("\n");

  it("reads a heading subtree (h1–h6), honours depth / occurrence, ETag per section, toon, 404 + available", async () => {
    const { app, write } = setup();
    const note = await create(app, write, DOC);

    const alpha = await app.request(`/api/v1/pages/${note.id}?section=Alpha`, { headers: write });
    expect(alpha.status).toBe(200);
    const alphaBody = await asJson(alpha);
    expect(alphaBody.mode).toBe("section");
    expect(alphaBody.section).toMatchObject({ level: 2, text: "Alpha", block_id: "b1" });
    expect(alphaBody.content_md).toContain("### Alpha one");
    expect(alphaBody.content_md).toContain("deep body");
    expect(alphaBody.content_md).not.toContain("beta body");

    const shallow = await asJson(await app.request(`/api/v1/pages/${note.id}?section=Alpha&depth=1`, { headers: write }));
    expect(shallow.content_md).toContain("alpha body");
    expect(shallow.content_md).not.toContain("### Alpha one");

    // h4 headings are not block units but sections still work.
    const deep = await asJson(await app.request(`/api/v1/pages/${note.id}?section=deep`, { headers: write }));
    expect(deep.section).toMatchObject({ level: 4, text: "deep" });
    expect(deep.section.block_id).toBeNull();
    expect(deep.content_md).toBe("#### deep\n\ndeep body");

    const second = await asJson(await app.request(`/api/v1/pages/${note.id}?section=Notes&occurrence=2`, { headers: write }));
    expect(second.content_md).toBe("## Notes\n\nsecond notes");

    // Section ETag differs from the full-read ETag and answers 304 to itself.
    const fullRes = await app.request(`/api/v1/pages/${note.id}`, { headers: write });
    const fullEtag = fullRes.headers.get("etag");
    expect(alpha.headers.get("etag")).not.toBe(fullEtag);
    const again = await app.request(`/api/v1/pages/${note.id}?section=Alpha`, {
      headers: { ...write, "If-None-Match": alpha.headers.get("etag") ?? "" },
    });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");

    // toon
    const toon = await app.request(`/api/v1/pages/${note.id}?section=Beta&format=toon`, { headers: write });
    const toonText = await toon.text();
    expect(toonText.startsWith("OK|mode=section|")).toBe(true);
    expect(toonText).toContain("beta body");

    // Unknown heading: 404 with the available headings (JSON mode).
    const missing = await app.request(`/api/v1/pages/${note.id}?section=Nope&format=json`, { headers: write });
    expect(missing.status).toBe(404);
    const missingBody = await asJson(missing);
    expect(missingBody.error).toBe("ERR|section_not_found");
    expect(missingBody.available_headings.map((h: any) => h.text)).toContain("Alpha");
  });

  it("block window ?from=bN&count=M and ignored_params for unknown query parameters", async () => {
    const { app, write } = setup();
    const note = await create(app, write, "# Top\n\npara one\n\npara two\n\npara three");
    const win = await asJson(await app.request(`/api/v1/pages/${note.id}?from=b1&count=2`, { headers: write }));
    expect(win.mode).toBe("blocks");
    expect(win.blocks.map((b: any) => b.id)).toEqual(["b1", "b2"]);
    expect(win.next_block_id).toBe("b3");
    expect(win.content_md).toBe("para one\n\npara two");
    expect(win.total_blocks).toBe(4);

    const badWindow = await app.request(`/api/v1/pages/${note.id}?from=b99`, { headers: write });
    expect(badWindow.status).toBe(400);
    expect((await badWindow.text()).split("\n")[0]).toBe("ERR|invalid_target");

    const ignored = await asJson(await app.request(`/api/v1/pages/${note.id}?view=summary&foo=bar&baz=1`, { headers: write }));
    expect(ignored.ignored_params).toEqual(["foo", "baz"]);
    const ignoredToon = await (await app.request(`/api/v1/pages/${note.id}?view=summary&format=toon&foo=bar`, { headers: write })).text();
    expect(ignoredToon).toContain("|ignored=foo");
  });
});

describe("P1 #3/#4/#8 — replace_text, heading targets, table/list partial edits", () => {
  it("replace_text: unique hit replaces, miss → text_not_found, ambiguous → text_ambiguous with candidates, all/first", async () => {
    const { app, write } = setup();
    const note = await create(app, write, "# Edit\n\nalpha old beta\n\nold again\n\nold twice\n\ndup dup");
    const ok = await patchBlocks(app, note.id, {
      expected_version: 1,
      ops: [{ op: "replace_text", find: "alpha old beta", replace: "alpha new beta" }],
    });
    expect(ok.status).toBe(200);
    const okBody = await asJson(ok);
    expect(okBody.replaced).toBe(1);
    expect(okBody.blocks).toEqual(["b1"]);
    expect(okBody.version).toBe(2);

    const miss = await patchBlocks(app, note.id, { expected_version: 2, ops: [{ op: "replace_text", find: "zzz-nope", replace: "x" }] });
    expect(miss.status).toBe(400);
    expect(await miss.text()).toBe("ERR|text_not_found");

    const ambiguous = await patchBlocks(app, note.id, {
      expected_version: 2,
      ops: [{ op: "replace_text", find: "old", replace: "new" }],
    });
    expect(ambiguous.status).toBe(400);
    expect(await ambiguous.text()).toBe("ERR|text_ambiguous");
    const ambJson = await app.request(`/api/v1/pages/${note.id}/blocks?format=json`, {
      method: "PATCH",
      headers: write,
      body: JSON.stringify({ expected_version: 2, ops: [{ op: "replace_text", find: "old", replace: "new" }] }),
    });
    const ambBody = await asJson(ambJson);
    expect(ambBody.error).toBe("ERR|text_ambiguous");
    expect(ambBody.candidates.map((c: any) => c.block_id)).toEqual(["b2", "b3"]);

    // "dup dup" twice in one block: match:first replaces one, match:all replaces both.
    const first = await asJson(
      await patchBlocks(app, note.id, { expected_version: 2, ops: [{ op: "replace_text", find: "dup", replace: "dab", match: "first" }] }),
    );
    expect(first.replaced).toBe(1);
    let page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md.endsWith("dab dup")).toBe(true);

    const all = await asJson(
      await patchBlocks(app, note.id, { expected_version: 3, ops: [{ op: "replace_text", find: "old", replace: "new", all: true }] }),
    );
    expect(all.replaced).toBe(2);
    page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toContain("new again");
    expect(page.content_md).not.toContain("old");
  });

  it("heading targets: append / prepend / replace / create_if_missing on PATCH blocks", async () => {
    const { app, write } = setup();
    const note = await create(app, write, "## Sec\n\none\n\n## Next\n\ntwo");
    const app1 = await asJson(
      await patchBlocks(app, note.id, {
        expected_version: 1,
        ops: [{ op: "append", target_type: "heading", target: "Sec", text: "- appended" }],
      }),
    );
    expect(app1.section).toMatchObject({ level: 2, text: "Sec" });
    let page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toBe("## Sec\n\none\n\n- appended\n\n## Next\n\ntwo");

    await patchBlocks(app, note.id, {
      expected_version: 2,
      ops: [{ op: "prepend", target_type: "heading", target: "Sec", text: "- prepended" }],
    });
    page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toBe("## Sec\n\n- prepended\n\none\n\n- appended\n\n## Next\n\ntwo");

    await patchBlocks(app, note.id, {
      expected_version: 3,
      ops: [{ op: "replace", target_type: "heading", target: "Sec", text: "replaced body" }],
    });
    page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toBe("## Sec\n\nreplaced body\n\n## Next\n\ntwo");

    const created = await asJson(
      await patchBlocks(app, note.id, {
        expected_version: 4,
        ops: [{ op: "append", target_type: "heading", target: "Fresh", create_if_missing: true, text: "fresh body" }],
      }),
    );
    expect(created.section.created).toBe(true);
    page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toBe("## Sec\n\nreplaced body\n\n## Next\n\ntwo\n\n## Fresh\n\nfresh body");

    const missing = await patchBlocks(app, note.id, {
      expected_version: 5,
      ops: [{ op: "append", target_type: "heading", target: "Missing", text: "x" }],
    });
    expect(missing.status).toBe(400);
    expect(await missing.text()).toBe("ERR|section_not_found");
  });

  it("table cells and list items are editable in place; whole-block replace of table/list stays unsupported", async () => {
    const { app, write } = setup();
    const content = [
      "# Table",
      "",
      "| Item | Price |",
      "| --- | --- |",
      "| 사과 | 1,000 |",
      "| 배 | 2,000 |",
      "",
      "- one",
      "- two",
      "  - nested",
      "- three",
    ].join("\n");
    const note = await create(app, write, content);

    // whole-block replace is still refused (backwards compatible)
    const refused = await patchBlocks(app, note.id, { expected_version: 1, ops: [{ op: "replace", target: "b1", text: "x" }] });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toBe("ERR|unsupported_block_edit");

    const cell = await asJson(
      await patchBlocks(app, note.id, { expected_version: 1, ops: [{ op: "replace_table_cell", target: "b1", row: 2, col: 1, text: "1,500" }] }),
    );
    expect(cell.replaced).toBe(1);
    let page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toContain("| 사과 | 1,500 |");
    expect(page.content_md).toContain("| 배 | 2,000 |");

    // replace_text inside a table cell through the raw table text
    await patchBlocks(app, note.id, { expected_version: 2, ops: [{ op: "replace_text", find: "2,000", replace: "2,500" }] });
    page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toContain("| 배 | 2,500 |");

    // list item 1 = "- two", nested stays; checkbox prefix preserved
    await patchBlocks(app, note.id, { expected_version: 3, ops: [{ op: "replace_list_item", target: "b2", item_index: 1, text: "TWO" }] });
    page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toContain("- one\n- TWO\n  - nested\n- three");

    const badItem = await patchBlocks(app, note.id, { expected_version: 4, ops: [{ op: "replace_list_item", target: "b2", item_index: 9, text: "x" }] });
    expect(badItem.status).toBe(400);
    expect(await badItem.text()).toBe("ERR|invalid_target");
  });
});

describe("P2 #5 — query match snippet / location", () => {
  it("snippet=1 returns snippet, matched_block_id and match_count (JSON + toon)", async () => {
    const { app, write } = setup();
    const content = "# Search\n\nintro line\n\n## Deep\n\nthe needle sits here and another needle too\n\nmore text";
    const note = await create(app, write, content);
    const res = await app.request("/api/v1/query?q=needle&snippet=1", { headers: write });
    expect(res.status).toBe(200);
    const body = await asJson(res);
    expect(body.total).toBeGreaterThan(0);
    const hit = body.items.find((it: any) => it.id === note.id);
    expect(hit.snippet).toContain("needle");
    expect(hit.match_count).toBe(2);
    // b4 = "the needle sits here..." (h1 b0, p b1, h2 b2, p b3? -> assert it names a real block)
    const full = await asJson(await app.request(`/api/v1/pages/${note.id}?include=blocks`, { headers: write }));
    const block = full.blocks.find((b: any) => b.id === hit.matched_block_id);
    expect(block.type).toBe("p");
    expect(block.text).toContain("needle");

    const toon = await (await app.request("/api/v1/query?q=needle&snippet=1&format=toon", { headers: write })).text();
    expect(toon.split("\n")[0]).toContain("|snippet=1");
    expect(toon).toContain("needle");
  });
});

describe("P2 #6 — MCP parity (append_note, patch_note, organize_note, toggle_todo, read_note section)", () => {
  it("exposes 15 tools and runs the new writers end-to-end", async () => {
    const { app, write } = setup();
    const list = await mcp(app, write, "tools/list");
    const names = list.result.tools.map((t: any) => t.name);
    for (const tool of ["append_note", "patch_note", "organize_note", "toggle_todo", "context_pack", "set_work_status"]) expect(names).toContain(tool);
    expect(names.length).toBe(15);

    const note = await create(app, write, "# MCP\n\n## Tasks\n\n- [ ] first\n- [ ] second\n\n## Notes\n\nold value");
    const appended = await callTool(app, write, "append_note", { id: note.id, content: "- minted", expected_version: 1, heading: "Tasks" });
    expect(appended.ok).toBe(true);
    expect(appended.version).toBe(2);
    expect(appended.section.text).toBe("Tasks");

    const patched = await callTool(app, write, "patch_note", { id: note.id, expected_version: 2, ops: [{ op: "replace_text", find: "old value", replace: "new value" }] });
    expect(patched.ok).toBe(true);
    expect(patched.version).toBe(3);

    const organized = await callTool(app, write, "organize_note", { id: note.id, folder: "mcp", pinned: true, tags: ["mcp"] });
    expect(organized).toMatchObject({ ok: true, version: 4, folder: "mcp", pinned: true });
    expect(organized.tags).toContain("mcp");

    const toggled = await callTool(app, write, "toggle_todo", { id: note.id, block_id: "b2", index: 0, expected_version: 4 });
    expect(toggled).toMatchObject({ ok: true, done: true, version: 5, block_id: "b2", index: 0 });

    const section = await callTool(app, write, "read_note", { id: note.id, section: "Notes" });
    expect(section.mode).toBe("section");
    expect(section.content_md).toContain("new value");

    const todos = await callTool(app, write, "read_note", { id: note.id, todos: "open" });
    expect(todos.open).toBe(1);

    // A stale expected_version is a JSON-RPC -32009 with the current version in data.
    const stale = await callTool(app, write, "append_note", { id: note.id, content: "x", expected_version: 1 });
    expect(stale.error.code).toBe(-32009);
    expect(stale.error.data).toContain("current_version=5");

    // query_notes passes snippet through
    const q = await callTool(app, write, "query_notes", { q: "new value", snippet: true });
    expect(q.ok).toBe(true);
    const hit = q.items.find((it: any) => it.id === note.id);
    expect(hit.snippet).toContain("new value");
    expect(hit.match_count).toBe(1);
  });
});

describe("P2 #7 — checkbox list and one-box toggle", () => {
  it("?todos=open lists open boxes; POST /todos/:block/toggle flips one (and PATCH toggle_todo works)", async () => {
    const { app, write } = setup();
    const note = await create(app, write, "# T\n\n- [ ] one\n- [x] two\n- [ ] three");
    const open = await asJson(await app.request(`/api/v1/pages/${note.id}?todos=open`, { headers: write }));
    expect(open.mode).toBe("todos");
    expect(open.open).toBe(2);
    expect(open.done).toBe(1);
    expect(open.todos.map((t: any) => t.text)).toEqual(["one", "three"]);
    expect(open.todos[0]).toMatchObject({ block_id: "b1", index: 0, line: 3, done: false });

    const toggle = await app.request(`/api/v1/pages/${note.id}/todos/b1/toggle`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ expected_version: 1, index: 2 }),
    });
    expect(toggle.status).toBe(200);
    const toggleBody = await asJson(toggle);
    expect(toggleBody).toMatchObject({ ok: true, version: 2, block_id: "b1", index: 2, done: true, previous_done: false });

    let page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toBe("# T\n\n- [ ] one\n- [x] two\n- [x] three");

    const stale = await app.request(`/api/v1/pages/${note.id}/todos/b1/toggle`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ expected_version: 1 }),
    });
    expect(stale.status).toBe(409);

    const missing = await app.request(`/api/v1/pages/${note.id}/todos/b1/toggle`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ expected_version: 2, index: 9 }),
    });
    expect(missing.status).toBe(400);
    expect(await missing.text()).toBe("ERR|todo_not_found");

    // PATCH blocks toggle_todo flips index 0 back to open.
    const patched = await asJson(
      await patchBlocks(app, note.id, { expected_version: 2, ops: [{ op: "toggle_todo", target: "b1", index: 0 }] }),
    );
    expect(patched.toggled[0]).toMatchObject({ block_id: "b1", index: 0, done: true });
    page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toBe("# T\n\n- [x] one\n- [x] two\n- [x] three");

    const toon = await (await app.request(`/api/v1/pages/${note.id}?todos=open&format=toon`, { headers: write })).text();
    expect(toon.startsWith("OK|mode=todos|")).toBe(true);
  });
});

describe("P2 #9 — meta view, fields projection, include=none, HEAD", () => {
  it("view=meta returns metadata + counts only; fields projects; include=none drops body and insight; HEAD gives ETag + version", async () => {
    const { app, write, storage } = setup();
    const note = await create(app, write, "# Meta\n\nbody here\n\n- [ ] todo");
    await app.request(`/api/v1/pages/${note.id}`, {
      method: "PATCH",
      headers: write,
      body: JSON.stringify({ folder: "work", tags: ["alpha"], pinned: true }),
    });
    // Put an insight on the row directly (insight columns are lazily added by the AI route).
    await (await app.request("/api/v1/app/insights", { method: "POST", headers: write, body: JSON.stringify({ memo_id: note.id }) })).text();

    const meta = await asJson(await app.request(`/api/v1/pages/${note.id}?view=meta`, { headers: write }));
    expect(meta).toMatchObject({ ok: true, id: note.id, title: "Meta", status: "normal", folder: "work", pinned: true, locked: false });
    expect(meta.tags).toContain("alpha");
    expect(meta.content_md).toBeUndefined();
    expect(meta.counts.blocks).toBeGreaterThan(0);
    expect(meta.counts.todos_open).toBe(1);
    expect(meta.content_bytes).toBeGreaterThan(0);
    expect(meta).toHaveProperty("updated_at");
    expect(meta).toHaveProperty("locked_at");

    const projected = await asJson(await app.request(`/api/v1/pages/${note.id}?fields=title,tags,folder`, { headers: write }));
    expect(Object.keys(projected).sort()).toEqual(["folder", "id", "tags", "title"]);
    expect(projected.title).toBe("Meta");

    const noBody = await asJson(await app.request(`/api/v1/pages/${note.id}?include=none`, { headers: write }));
    expect(noBody.content_md).toBeUndefined();
    expect(noBody.blocks).toBeUndefined();
    expect(noBody.insight_md).toBeUndefined();
    expect(noBody.include).toBe("none");
    expect(noBody.title).toBe("Meta");

    const full = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(full.content_md).toContain("body here");
    expect(full).toHaveProperty("insight_md");

    const head = await app.request(`/api/v1/pages/${note.id}`, { method: "HEAD", headers: write });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect(head.headers.get("etag")).toBeTruthy();
    expect(head.headers.get("x-current-version")).toBe("2");
    const head304 = await app.request(`/api/v1/pages/${note.id}`, {
      method: "HEAD",
      headers: { ...write, "If-None-Match": head.headers.get("etag") ?? "" },
    });
    expect(head304.status).toBe(304);
    expect((await app.request(`/api/v1/pages/nope`, { method: "HEAD", headers: write })).status).toBe(404);

    // untouched storage sanity
    expect(typeof storage).toBe("object");
  });
});

describe("P2 #10 — lightweight history + arbitrary version diff", () => {
  it("default fields=meta (no body, content_bytes), fields=full, version=N and diff=from..to", async () => {
    const { app, write } = setup();
    const note = await create(app, write, "# Hist\n\nversion one");
    for (const next of ["version two", "version three"]) {
      const fresh = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
      const put = await app.request(`/api/v1/pages/${note.id}`, {
        method: "PUT",
        headers: write,
        body: JSON.stringify({ expected_version: fresh.version, content_md: `# Hist\n\n${next}` }),
      });
      expect(put.status).toBe(200);
    }
    const meta = await asJson(await app.request(`/api/v1/pages/${note.id}/history`, { headers: write }));
    expect(meta.fields).toBe("meta");
    expect(meta.items.map((it: any) => it.version)).toEqual([2, 1]);
    expect(meta.items[0].content).toBeUndefined();
    expect(meta.items[0].content_bytes).toBe(Buffer.byteLength("# Hist\n\nversion two", "utf8"));
    expect(meta.items[0].title).toBe("Hist");

    const full = await asJson(await app.request(`/api/v1/pages/${note.id}/history?fields=full`, { headers: write }));
    expect(full.items[0].content).toContain("version two");

    const one = await asJson(await app.request(`/api/v1/pages/${note.id}/history?version=1`, { headers: write }));
    expect(one.item).toMatchObject({ version: 1 });
    expect(one.item.content).toContain("version one");
    const noVer = await app.request(`/api/v1/pages/${note.id}/history?version=99`, { headers: write });
    expect(noVer.status).toBe(404);
    expect((await asJson(noVer)).error).toBe("ERR|version_not_found");

    const diff = await asJson(await app.request(`/api/v1/pages/${note.id}/history?diff=1..2`, { headers: write }));
    expect(diff.mode).toBe("diff");
    expect(diff.from_version).toBe(1);
    expect(diff.to_version).toBe(2);
    const changedTexts = diff.changed_blocks.map((b: any) => b.text).join(" ");
    expect(changedTexts).toContain("version two");
    expect(diff.removed_block_ids).toEqual(["b1"]);

    const toCurrent = await asJson(await app.request(`/api/v1/pages/${note.id}/history?diff=1..current`, { headers: write }));
    expect(toCurrent.to_version).toBe(3);
    expect(toCurrent.changed_blocks.map((b: any) => b.text).join(" ")).toContain("version three");

    const bad = await app.request(`/api/v1/pages/${note.id}/history?diff=oops`, { headers: write });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toBe("ERR|invalid_diff");
  });
});

describe("P3 #11/#12 — ingest upsert and batch API", () => {
  it("?mode=upsert appends to the live note with the same folder+title, otherwise creates", async () => {
    const { app, write } = setup();
    const first = await app.request("/api/v1/ingest?mode=upsert", {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content: "# Daily log\n\nentry one" }),
    });
    expect(first.status).toBe(201);
    const a = await asJson(first);
    expect(a).toMatchObject({ upserted: 0, created: 1, version: 1 });

    const second = await app.request("/api/v1/ingest?mode=upsert", {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content: "# Daily log\n\nentry two" }),
    });
    expect(second.status).toBe(200);
    const b = await asJson(second);
    expect(b).toMatchObject({ id: a.id, upserted: 1, appended: 1, version: 2 });
    const page = await asJson(await app.request(`/api/v1/pages/${a.id}`, { headers: write }));
    expect(page.content_md).toBe("# Daily log\n\nentry one\n\n# Daily log\n\nentry two");

    // A different folder is a different key → created separately.
    const other = await app.request("/api/v1/ingest?mode=upsert", {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content: "# Daily log\n\nother folder entry", folder: "archive" }),
    });
    expect(other.status).toBe(201);
    expect((await asJson(other)).id).not.toBe(a.id);

    // body mode:'upsert' works too
    const viaBody = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content: "# Daily log\n\nentry three", mode: "upsert" }),
    });
    expect(viaBody.status).toBe(200);
    expect((await asJson(viaBody)).id).toBe(a.id);
  });

  it("POST /batch runs reads/writes independently with per-item results and guard rails", async () => {
    const { app, write } = setup();
    const note = await create(app, write, "# Batch\n\nstart");
    const res = await app.request("/api/v1/batch", {
      method: "POST",
      headers: write,
      body: JSON.stringify({
        requests: [
          { id: "r1", method: "GET", path: `/pages/${note.id}?view=meta` },
          { id: "w1", method: "POST", path: `/pages/${note.id}/append`, body: { content_md: "- via batch", expected_version: 1 } },
          { id: "bad", method: "GET", path: "/pages/does-not-exist-0000" },
          { id: "q1", method: "GET", path: "/query?q=Batch&snippet=1" },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const body = await asJson(res);
    expect(body).toMatchObject({ ok: true, total: 4, succeeded: 3, failed: 1, limit: 20 });
    expect(body.results.map((r: any) => r.id)).toEqual(["r1", "w1", "bad", "q1"]);
    expect(body.results[0].body.title).toBe("Batch");
    expect(body.results[1].body).toMatchObject({ ok: true, version: 2 });
    expect(body.results[2]).toMatchObject({ status: 404, ok: false });
    expect(["fts", "keyword"]).toContain(body.results[3].body.mode);
    expect(body.results[3].body.items[0].snippet).toContain("Batch");

    const page = await asJson(await app.request(`/api/v1/pages/${note.id}`, { headers: write }));
    expect(page.content_md).toBe("# Batch\n\nstart\n\n- via batch");

    // Guards: absolute URL, traversal and nested batch are refused per item.
    const unsafe = await asJson(
      await app.request("/api/v1/batch", {
        method: "POST",
        headers: write,
        body: JSON.stringify({
          requests: [
            { method: "GET", path: "https://evil.example/api/v1/query?q=x" },
            { method: "GET", path: "/pages/../query" },
            { method: "POST", path: "/batch", body: { requests: [] } },
          ],
        }),
      }),
    );
    expect(unsafe.failed).toBe(3);
    expect(unsafe.results.every((r: any) => r.error === "ERR|invalid_batch_item")).toBe(true);

    const tooMany = await app.request("/api/v1/batch", {
      method: "POST",
      headers: write,
      body: JSON.stringify({ requests: Array.from({ length: 21 }, () => ({ method: "GET", path: "/summary" })) }),
    });
    expect(tooMany.status).toBe(400);
    expect((await tooMany.text()).split("\n")[0]).toBe("ERR|batch_too_large");
    const empty = await app.request("/api/v1/batch", { method: "POST", headers: write, body: JSON.stringify({ requests: [] }) });
    expect(empty.status).toBe(400);
  });
});

describe("P3 #13/#14/#15 — short ids, OpenAPI coverage, meta field read", () => {
  it("short id prefixes work on history/comments/PUT/PATCH/DELETE/blocks/append/todos/meta/lock", async () => {
    const { app, write } = setup();
    const note = await create(app, write, "# Short\n\n- [ ] box\n\n## S\n\nbody");
    const short = note.id.slice(0, 8);

    expect((await app.request(`/api/v1/pages/${short}`, { headers: write })).status).toBe(200);
    expect((await app.request(`/api/v1/pages/${short}/history`, { headers: write })).status).toBe(200);
    expect((await app.request(`/api/v1/pages/${short}/comments`, { headers: write })).status).toBe(200);
    expect((await app.request(`/api/v1/pages/${short}/meta/tags`, { headers: write })).status).toBe(200);
    const append = await app.request(`/api/v1/pages/${short}/append`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content_md: "more", expected_version: 1 }),
    });
    expect(append.status).toBe(200);
    const blocks = await patchBlocks(app, short, { expected_version: 2, ops: [{ op: "replace_text", find: "more", replace: "MORE" }] });
    expect(blocks.status).toBe(200);
    const toggle = await app.request(`/api/v1/pages/${short}/todos/b1/toggle`, {
      method: "POST",
      headers: write,
      body: JSON.stringify({ expected_version: 3 }),
    });
    expect(toggle.status).toBe(200);
    const organize = await app.request(`/api/v1/pages/${short}`, {
      method: "PATCH",
      headers: write,
      body: JSON.stringify({ pinned: true }),
    });
    expect(organize.status).toBe(200);
    const put = await app.request(`/api/v1/pages/${short}`, {
      method: "PUT",
      headers: write,
      body: JSON.stringify({ content_md: "# Short\n\nfinal", expected_version: 5 }),
    });
    expect(put.status).toBe(200);
    const del = await app.request(`/api/v1/pages/${short}`, { method: "DELETE", headers: write });
    expect(del.status).toBe(200);
    const restore = await app.request(`/api/v1/pages/${short}/restore`, { method: "POST", headers: write });
    expect(restore.status).toBe(200);

    // An ambiguous prefix is still not found (never guesses).
    await create(app, write, "# Other\n\nbody");
    expect((await app.request(`/api/v1/pages/${note.id.slice(0, 2)}/history`, { headers: write })).status).toBe(404);
  });

  it("OpenAPI covers the new routes and the previously missing code routes; HEAD op is documented", async () => {
    const { app } = setup();
    const doc = await asJson(await app.request("/api/v1/openapi.json"));
    const required: Array<[string, string[]]> = [
      ["/api/v1/pages/{id}/append", ["post"]],
      ["/api/v1/pages/{id}/prepend", ["post"]],
      ["/api/v1/pages/{id}/todos/{block}/toggle", ["post"]],
      ["/api/v1/pages/{id}/meta/{key}", ["get"]],
      ["/api/v1/pages/{id}/frontmatter/{key}", ["get"]],
      ["/api/v1/batch", ["post"]],
      ["/api/v1/pages/{id}", ["get", "put", "patch", "delete", "head"]],
      ["/api/v1/pages/{id}/blocks", ["patch"]],
      ["/api/v1/pages/{id}/history", ["get"]],
      ["/api/v1/pages/{id}/lock", ["post"]],
      ["/api/v1/pages/{id}/unlock", ["post"]],
      ["/api/v1/pages/{id}/insight", ["delete"]],
      ["/api/v1/avatars", ["get"]],
      ["/api/v1/avatars/{actor}", ["put", "delete"]],
      ["/api/v1/auth/users", ["get", "post"]],
      ["/api/v1/blog/settings", ["get", "put"]],
      ["/api/v1/blog/publish-prompt/reset", ["post"]],
      ["/api/v1/blog/split-series", ["post"]],
      ["/api/v1/blog/subscribe", ["post"]],
      ["/api/v1/blog/og", ["get"]],
      ["/api/v1/blog/analytics", ["get"]],
      ["/api/v1/public-posts/unpublish", ["post"]],
      ["/api/v1/public-posts/{id}/bake", ["post"]],
      ["/api/v1/public-posts/{id}/preview", ["get"]],
      ["/api/v1/public-posts/by-memo/{memoId}", ["get"]],
      ["/api/v1/public-posts/{id}/schedule", ["post", "delete"]],
      ["/api/v1/push/key", ["get"]],
      ["/api/v1/push/test", ["post"]],
    ];
    for (const [path, methods] of required) {
      expect(doc.paths[path], path).toBeTruthy();
      for (const method of methods) expect(doc.paths[path][method], `${method} ${path}`).toBeTruthy();
    }
    // New parameters are documented where they belong.
    const queryParams = doc.paths["/api/v1/query"].get.parameters.map((p: any) => p.name);
    expect(queryParams).toContain("snippet");
    const pageParams = doc.paths["/api/v1/pages/{id}"].get.parameters.map((p: any) => p.name);
    for (const name of ["section", "depth", "occurrence", "from", "count", "todos", "fields", "include", "view"]) {
      expect(pageParams).toContain(name);
    }
    expect(doc.paths["/api/v1/pages/{id}"].get.parameters.find((p: any) => p.name === "view").schema.enum).toContain("meta");
    const historyParams = doc.paths["/api/v1/pages/{id}/history"].get.parameters.map((p: any) => p.name);
    for (const name of ["fields", "version", "diff"]) expect(historyParams).toContain(name);
    expect(doc.paths["/api/v1/ingest"].post.parameters?.map((p: any) => p.name)).toContain("mode");
    // Every operation has an operationId (a generator can build tools from it).
    for (const item of Object.values(doc.paths) as any[]) {
      for (const op of Object.values(item) as any[]) {
        if (op && typeof op === "object" && op.summary) expect(typeof op.operationId).toBe("string");
      }
    }

    // #14 Code-vs-document parity: every registered API route literal in src/app/routes/*.ts
    // appears in the OpenAPI document (dynamic flag/action routes expanded).
    const routeDir = new URL("../src/app/routes/", import.meta.url);
    const codeRoutes: Array<{ method: string; path: string }> = [];
    for (const file of readdirSync(routeDir)) {
      if (!file.endsWith(".ts")) continue;
      const src = readFileSync(new URL(file, routeDir), "utf8");
      for (const m of src.matchAll(/app\.(get|post|put|patch|delete|on)\(\s*[`"]\$\{prefix\}([^`"]*)[`"]/g)) {
        const method = m[1] === "on" ? "head" : m[1];
        const suffix = m[2];
        if (suffix.includes("${route.suffix}")) {
          for (const name of ["pin", "unpin", "archive", "unarchive"]) codeRoutes.push({ method, path: `/api/v1/pages/:id/${name}` });
          continue;
        }
        if (suffix.includes("${action}")) {
          for (const action of ["lock", "unlock"]) codeRoutes.push({ method, path: `/api/v1/pages/:id/${action}` });
          continue;
        }
        if (suffix.includes("${")) continue;
        codeRoutes.push({ method, path: `/api/v1${suffix}` });
      }
    }
    expect(codeRoutes.length).toBeGreaterThan(80);
    const missingRoutes = codeRoutes
      .map((r) => ({ method: r.method, path: r.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}") }))
      .filter((r) => !doc.paths[r.path] || !doc.paths[r.path][r.method])
      .map((r) => `${r.method.toUpperCase()} ${r.path}`);
    expect(missingRoutes).toEqual([]);
  });

  it("GET /pages/:id/meta/:key reads one field; /frontmatter/:key reads body YAML first; unknown → invalid_meta_key", async () => {
    const { app, write, storage } = setup();
    const note = await create(app, write, "# Fields\n\nbody", { folder: "docs", tags: ["t1"] });
    const tags = await asJson(await app.request(`/api/v1/pages/${note.id}/meta/tags`, { headers: write }));
    expect(tags).toMatchObject({ ok: true, key: "tags", source: "meta" });
    expect(tags.value).toEqual(["t1"]);
    const folder = await asJson(await app.request(`/api/v1/pages/${note.id}/meta/folder`, { headers: write }));
    expect(folder.value).toBe("docs");
    const contentBytes = await asJson(await app.request(`/api/v1/pages/${note.id}/meta/content_bytes`, { headers: write }));
    expect(contentBytes.value).toBeGreaterThan(0);

    // Body frontmatter: write a row whose content still has YAML frontmatter (ingest strips it,
    // so simulate a migrated note).
    const fmId = "11111111-2222-3333-4444-555555555555";
    const now = new Date().toISOString();
    await storage.execute(
      "INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, created_at, updated_at, folder, pinned) VALUES (?, ?, ?, ?, ?, ?, 1, 'owner', 'normal', ?, ?, '', 0)",
      [fmId, "---\nstatus_tag: alpha\nrefs: [a, b]\n---\n# FM\n\nbody", "FM", "body", "[]", "[]", now, now],
    );
    const fm = await asJson(await app.request(`/api/v1/pages/${fmId}/frontmatter/status_tag`, { headers: write }));
    expect(fm).toMatchObject({ ok: true, key: "status_tag", value: "alpha", source: "frontmatter" });
    const fmList = await asJson(await app.request(`/api/v1/pages/${fmId}/frontmatter/refs`, { headers: write }));
    expect(fmList.value).toEqual(["a", "b"]);
    // /meta/:key falls back to frontmatter too, and /frontmatter/:key falls back to meta.
    const viaMeta = await asJson(await app.request(`/api/v1/pages/${fmId}/meta/status_tag`, { headers: write }));
    expect(viaMeta.value).toBe("alpha");
    const viaFm = await asJson(await app.request(`/api/v1/pages/${fmId}/frontmatter/title`, { headers: write }));
    expect(viaFm).toMatchObject({ value: "FM", source: "meta" });

    const unknown = await app.request(`/api/v1/pages/${note.id}/meta/nope_key?format=json`, { headers: write });
    expect(unknown.status).toBe(400);
    const unknownBody = await asJson(unknown);
    expect(unknownBody.error).toBe("ERR|invalid_meta_key");
    expect(unknownBody.available_keys).toContain("tags");

    // Trashed note answers page_trashed, like GET /pages/:id.
    await app.request(`/api/v1/pages/${note.id}`, { method: "DELETE", headers: write });
    const trashed = await app.request(`/api/v1/pages/${note.id}/meta/tags`, { headers: write });
    expect(trashed.status).toBe(404);
    expect(await trashed.text()).toBe("ERR|page_trashed");
  });
});
