/**
 * The JSON backup round trip: `GET /api/v1/export`'s own document re-imports through
 * `POST /api/v1/import` as-is.
 *
 * The export writes database rows (`notes`, `comments`, `edges`, `attachments`), while import
 * read a `files` payload — so the round trip died at the first step with
 * `400 ERR|invalid_import_payload` and every agent had to hand-write a converter. Import now
 * recognises its own backup format and converts, with the privilege rules unchanged: only an
 * admin restores ids, timestamps, comments, tags and edges; a write token gets the bodies and
 * their folders.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

const H_ADMIN = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
const H_WRITE = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };

function setup() {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createBraidlogApp({
    storage,
    bootstrapTokens: {
      "tok-admin": { agentId: "owner-admin", role: "admin" },
      "tok-write": { agentId: "rina-main", role: "write" },
    },
  });
  return { app, storage };
}

async function ingest(app: ReturnType<typeof setup>["app"], body: Record<string, unknown>, headers = H_ADMIN) {
  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; tags: string[] };
}

describe("the JSON export re-imports as-is", () => {
  it("an admin round trip keeps ids, tags, folder, pin, comments and the wikilink edge", async () => {
    const source = setup();
    const target = await ingest(source.app, { content: "# Round Target\n\ntarget body" });
    const note = await ingest(source.app, {
      content: "# Round Source\n\nlinks [[Round Target]]",
      tags: ["trip", "probe"],
      folder: "work/deep",
    });
    await source.app.request(`/api/v1/pages/${note.id}/pin`, { method: "POST", headers: H_ADMIN });
    await source.app.request(`/api/v1/pages/${note.id}/comments`, {
      method: "POST",
      headers: H_ADMIN,
      body: JSON.stringify({ content: "a comment" }),
    });

    const exported = await source.app.request("/api/v1/export", { headers: H_ADMIN });
    expect(exported.status).toBe(200);
    const backup = (await exported.json()) as Record<string, unknown>;
    expect(backup.format).toBe("braidlog");
    expect(Array.isArray(backup.notes)).toBe(true);

    const clone = setup();
    const imported = await clone.app.request("/api/v1/import", {
      method: "POST",
      headers: H_ADMIN,
      body: JSON.stringify(backup),
    });
    expect(imported.status).toBe(200);
    const result = (await imported.json()) as {
      imported: number;
      edges_imported: number;
    };
    expect(result.imported).toBe(2);
    expect(result.edges_imported).toBeGreaterThanOrEqual(1);

    // The original ids come back, so history and graph pointers survive the round trip.
    const row = await clone.storage.first<{ id: string; folder: string; pinned: number; title: string }>(
      "SELECT id, folder, pinned, title FROM memos WHERE title = 'Round Source'",
    );
    expect(row?.id).toBe(note.id);
    expect(row?.folder).toBe("work/deep");
    expect(Number(row?.pinned)).toBe(1);

    const tags = await clone.storage.first<{ tags_json: string }>("SELECT tags_json FROM memos WHERE id = ?", [note.id]);
    expect(JSON.parse(tags!.tags_json)).toEqual(expect.arrayContaining(["trip", "probe"]));

    const comments = await clone.storage.query<{ content: string }>("SELECT content FROM comments WHERE memo_id = ?", [note.id]);
    expect(comments.map((c) => c.content)).toContain("a comment");

    const edges = await clone.storage.query<{ src_id: string; dst_id: string; rel: string }>(
      "SELECT src_id, dst_id, rel FROM edges WHERE rel = 'wikilink'",
    );
    expect(edges.some((e) => e.src_id === note.id && e.dst_id === target.id)).toBe(true);
  });

  it("re-importing the same backup a second time answers duplicates, not copies", async () => {
    const source = setup();
    await ingest(source.app, { content: "# Twice\n\nbody" });
    const backup = (await (await source.app.request("/api/v1/export", { headers: H_ADMIN })).json()) as Record<string, unknown>;

    const clone = setup();
    const first = (await (await clone.app.request("/api/v1/import", { method: "POST", headers: H_ADMIN, body: JSON.stringify(backup) })).json()) as {
      imported: number;
    };
    expect(first.imported).toBe(1);
    const second = (await (await clone.app.request("/api/v1/import", { method: "POST", headers: H_ADMIN, body: JSON.stringify(backup) })).json()) as {
      imported: number;
      skipped: number;
    };
    expect(second.imported).toBe(0);
    // Both the note (duplicate) and the synthetic manifest (export metadata) are skips.
    expect(second.skipped).toBe(2);
  });

  it("a write token's restore keeps the bodies and folders but not ids, comments or edges", async () => {
    const source = setup();
    const target = await ingest(source.app, { content: "# W Target\n\ntarget" });
    const note = await ingest(source.app, { content: "# W Source\n\nlinks [[W Target]]", folder: "work" });
    const backup = (await (await source.app.request("/api/v1/export", { headers: H_ADMIN })).json()) as Record<string, unknown>;

    const clone = setup();
    const imported = await clone.app.request("/api/v1/import", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify(backup),
    });
    expect(imported.status).toBe(200);
    const result = (await imported.json()) as { imported: number; restored: number; edges_imported: number };
    expect(result.imported).toBe(2);
    expect(result.restored).toBe(0);
    expect(result.edges_imported).toBe(0);

    // Fresh ids on both sides — the ids are an admin-only restore.
    const freshSource = await clone.storage.first<{ id: string; folder: string }>(
      "SELECT id, folder FROM memos WHERE title = 'W Source'",
    );
    const freshTarget = await clone.storage.first<{ id: string }>("SELECT id FROM memos WHERE title = 'W Target'");
    expect(freshSource?.id).not.toBe(note.id);
    expect(freshSource?.folder).toBe("work");
    const edges = await clone.storage.query<{ src_id: string; dst_id: string }>("SELECT src_id, dst_id FROM edges");
    // No restored edge, but the wikilink sync still wires the mention between the fresh ids.
    expect(edges.some((e) => e.dst_id === freshTarget?.id && e.src_id === freshSource?.id)).toBe(true);
  });
});
