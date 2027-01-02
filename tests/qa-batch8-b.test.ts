import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

const ADMIN = { authorization: "Bearer test-admin-token" };

function makeApp() {
  return createBraidlogApp({
    storage: new NodeSqliteAdapter(":memory:", initSql),
    // `admin` is needed for the hard delete at the end of the write checks.
    bootstrapTokens: { "test-admin-token": { agentId: "owner", role: "admin" } },
    humanActors: ["owner"],
    buildSha: "test-sha",
    deployedAt: "2026-12-17T00:00:00.000Z",
  });
}

describe("batch 8-B — write path, summary and the list shell", () => {
  it("PUT answers the note's new title, so a renamed note's breadcrumb cannot keep the old one", async () => {
    const app = makeApp();
    const created = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { ...ADMIN, "content-type": "application/json" },
      body: JSON.stringify({ content: "# Old title\n\nbody" }),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    const put = await app.request(`/api/v1/pages/${id}`, {
      method: "PUT",
      headers: { ...ADMIN, "content-type": "application/json" },
      body: JSON.stringify({ expected_version: 1, content_md: "# Brand new title\n\nbody" }),
    });
    expect(put.status).toBe(200);
    const saved = (await put.json()) as { title?: string; version?: number };
    expect(saved.title).toBe("Brand new title");
    expect(saved.version).toBe(2);
  });

  it("a save still leaves the graph and the mentions behind, in one batched write", async () => {
    const app = makeApp();
    const target = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { ...ADMIN, "content-type": "application/json" },
      body: JSON.stringify({ content: "# Target note\n\nnothing yet" }),
    });
    const targetId = ((await target.json()) as { id: string }).id;

    const source = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { ...ADMIN, "content-type": "application/json" },
      body: JSON.stringify({ content: `# Source\n\nsee [[Target note]]` }),
    });
    const sourceId = ((await source.json()) as { id: string }).id;

    // The tail work is awaited on a host without `ctx.waitUntil`, so the edge exists right after
    // the write: the graph must not be a Workers-only side effect.
    const graph = await app.request("/api/v1/graph", { headers: ADMIN });
    const body = (await graph.json()) as { edges?: Array<{ src_id: string; dst_id: string }> };
    const edge = (body.edges ?? []).find((row) => row.src_id === sourceId && row.dst_id === targetId);
    expect(edge).toBeTruthy();
  });

  it("an edited body whose hash matches another note keeps ingest_hash null instead of colliding", async () => {
    const app = makeApp();
    const first = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { ...ADMIN, "content-type": "application/json" },
      body: JSON.stringify({ content: "# First\n\nsame body" }),
    });
    const firstId = ((await first.json()) as { id: string }).id;
    const second = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { ...ADMIN, "content-type": "application/json" },
      body: JSON.stringify({ content: "# Second\n\ndifferent body" }),
    });
    const secondId = ((await second.json()) as { id: string }).id;

    // Making the second note identical to the first would violate the unique ingest_hash index;
    // the save must go through with a NULL hash (so a later re-ingest cannot claim the wrong note).
    const put = await app.request(`/api/v1/pages/${secondId}`, {
      method: "PUT",
      headers: { ...ADMIN, "content-type": "application/json" },
      body: JSON.stringify({ expected_version: 1, content_md: "# First\n\nsame body" }),
    });
    expect(put.status).toBe(200);

    const listed = await app.request("/api/v1/query?limit=50", { headers: ADMIN });
    const rows = ((await listed.json()) as { items: Array<{ id: string; title: string }> }).items;
    expect(rows.filter((row) => row.id === firstId || row.id === secondId)).toHaveLength(2);
  });

  it("GET /api/v1/summary answers workspace totals in one read, and the actor list is the whole cast", async () => {
    const app = makeApp();
    for (const [title, folder, tags] of [
      ["Alpha", "work", ["alpha", "shared"]],
      ["Beta", "work/auction", ["shared"]],
      ["Gamma", "", ["gamma"]],
    ] as const) {
      const res = await app.request("/api/v1/ingest", {
        method: "POST",
        headers: { ...ADMIN, "content-type": "application/json" },
        body: JSON.stringify({ content: `# ${title}\n\nbody`, folder, tags }),
      });
      expect(res.status).toBe(201);
    }

    const res = await app.request("/api/v1/summary", { headers: ADMIN });
    expect(res.status).toBe(200);
    const summary = (await res.json()) as {
      notes: number;
      tags: Array<{ tag: string; count: number }>;
      actors: Array<{ name: string; kind: string }>;
      humans: number;
      agents: number;
    };
    expect(summary.notes).toBe(3);
    expect(summary.tags.map((row) => row.tag).sort()).toEqual(["alpha", "gamma", "shared"]);
    expect(summary.tags.find((row) => row.tag === "shared")?.count).toBe(2);
    expect(summary.actors.map((row) => row.name)).toEqual(["owner"]);
    expect(summary.humans).toBe(1);
    expect(summary.agents).toBe(0);
  });

  it("the summary needs a credential like every other read", async () => {
    const app = makeApp();
    const res = await app.request("/api/v1/summary");
    expect(res.status).toBe(401);
  });

  it("counts the notes in the trash in the same summary read, and follows delete, restore and purge", async () => {
    const app = makeApp();
    const created = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: { ...ADMIN, "content-type": "application/json" },
      body: JSON.stringify({ content: "# Trash me\n\nbody" }),
    });
    const id = ((await created.json()) as { id: string }).id;
    const readTrashed = async () => {
      const res = await app.request("/api/v1/summary", { headers: ADMIN });
      expect(res.status).toBe(200);
      return ((await res.json()) as { trashed: number }).trashed;
    };
    expect(await readTrashed()).toBe(0);

    const del = await app.request(`/api/v1/pages/${id}`, { method: "DELETE", headers: ADMIN });
    expect(del.status).toBe(200);
    expect(await readTrashed()).toBe(1);

    const restore = await app.request(`/api/v1/pages/${id}/restore`, { method: "POST", headers: ADMIN });
    expect(restore.status).toBe(200);
    expect(await readTrashed()).toBe(0);

    // Purge goes through the same trash state one step earlier: delete again, then hard delete.
    expect((await app.request(`/api/v1/pages/${id}`, { method: "DELETE", headers: ADMIN })).status).toBe(200);
    expect(await readTrashed()).toBe(1);
    const purge = await app.request(`/api/v1/pages/${id}?hard=true`, { method: "DELETE", headers: ADMIN });
    expect(purge.status).toBe(200);
    expect(await readTrashed()).toBe(0);
  });

  it("the write log carries per-step timings, so the tail is measured rather than guessed", () => {
    const src = read("src/app/notes/after-write.ts");
    expect(src).toContain('evt: "write.timing"');
    expect(src).toContain("ctx.waitUntil(run)");
    // Node/test hosts await the tail instead of dropping it.
    expect(src).toContain("await run;");

    const notes = read("src/app/routes/notes-write.ts");
    const commit = read("src/app/notes/commit.ts");
    expect(notes).toContain("await commitNoteContent(");
    expect(commit).toContain("scheduleWriteTail");
    expect(commit).toContain("ingest_hash = CASE WHEN EXISTS");
    expect(notes).toContain('logWriteTiming("put.page"');
    const ingest = read("src/app/routes/ingest.ts");
    expect(ingest).toContain('logWriteTiming("ingest"');
  });

  it("the feed memoises its card and windows a long list instead of painting placeholders", () => {
    const feed = read("web/src/components/NoteFeed.tsx");
    expect(feed).toContain("const NoteCard = memo(function NoteCard");
    // The handlers reach the card through a ref, or `memo` would never hit.
    expect(feed).toContain("actionsRef.current?.openDetail(");
    expect(feed).toContain("ESTIMATED_ROW_PX");
    expect(feed).toContain("visibleItems.slice(windowRange.start, windowRange.end)");
    // Typing count and confirmed count are different numbers, and the label says which is which.
    expect(feed).toContain('t("search.local")');
  });

  it("clearing the keyword keeps the tag filter, and the detail pane subscribes to the draft only where it is used", () => {
    const hook = read("web/src/hooks/useWorkspace.ts");
    const start = hook.indexOf("const clearSearch = () => {");
    const body = hook.slice(start, hook.indexOf("};", start));
    expect(body).not.toContain("setTagFilter(null)");
    expect(body).toContain('void loadList("")');

    const detail = read("web/src/components/NoteDetail.tsx");
    // The pane itself no longer subscribes: the two children that read the text do.
    const beforePane = detail.slice(0, detail.indexOf("}) {\n  // The text being typed is *not* state"));
    expect(beforePane).not.toContain("const [editDraft");
    expect(detail).toContain("function EditBody(");
    expect(detail).toContain("function SaveButton(");
  });

  it("a failing permanent delete says which failure it was", () => {
    const src = read("web/src/hooks/workspace/useCollabSurfaces.ts");
    const start = src.indexOf("const purgeTrashed = async");
    const body = src.slice(start, src.indexOf("// --- Version history ---", start));
    expect(body).toContain('t("error.forbidden")');
    expect(body).toContain('t("error.loadFailed")');
    expect(body).toContain("catch {");
  });
});
