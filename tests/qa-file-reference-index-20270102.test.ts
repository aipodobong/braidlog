import { readFileSync } from "node:fs";
import { fileReferenceDDL } from "../src/storage/file-reference-schema.js";
import { expect, it, vi } from "vitest";
import { setup } from "./attachment-fixture.js";
import { fileAccess, fileReferences } from "../src/app/files/access.js";
import { ensureFileReferences, rebuildFileReferences } from "../src/app/files/references.js";

it("moves current references atomically and retains snapshot and comment protection", async () => {
  const { api, note, storage, url, upload, image } = await setup();
  const id = await note();
  const page = "/pages/" + id;
  const key = url.split("/").pop()!;
  const types = async () => (await storage.query<{ source_type: string }>(
    "SELECT source_type FROM file_references WHERE file_key=? ORDER BY source_type", [key])).map(r => r.source_type);
  expect(await types()).toEqual(["memo"]);
  const other = await upload();
  await api(page, { expected_version: 1, content_md: "# Other\n" + other.image }, "PUT");
  expect(await types()).toEqual(["snapshot"]);
  expect((await fileAccess(storage, other.url.split("/").pop()!)).kind).toBe("private");
  await api(page, { expected_version: 2, content_md: "# Other" }, "PUT");
  expect(await storage.first("SELECT 1 FROM file_references WHERE source_type='memo'")).toBeNull();
  const result = await api(page + "/comments", { content: image }) as unknown as { comment: { id: string } };
  const comment = "/comments/" + result.comment.id;
  expect(await types()).toEqual(["comment", "snapshot"]);
  await api(comment, { content: other.image }, "PATCH");
  expect(await types()).toEqual(["snapshot"]);
  await api(comment, { content: image }, "PATCH");
  await api(comment, {}, "DELETE");
  expect(await types()).toEqual(["snapshot"]);
  expect(await fileAccess(storage, key)).toEqual({ kind: "private", folders: [] });
  await api(page + "?hard=true", {}, "DELETE");
  expect(await types()).toEqual([]);
});

it("backfills all six sources and verifies only indexed candidates against live copies", async () => {
  const { api, note, storage, url, image, publish, get } = await setup();
  const id = await note();
  const page = "/pages/" + id;
  const key = url.split("/").pop()!;
  await api(page + "/comments", { content: image });
  await api(page, { expected_version: 1, content_md: "# Garden\n" + image + " more" }, "PUT");
  await api(page + "/share", {});
  await storage.execute("UPDATE public_shares SET share_title=? WHERE memo_id=?", [image, id]);
  await publish(id);
  const all = async () => (await storage.query<{ source_type: string }>(
    "SELECT source_type FROM file_references WHERE file_key=? ORDER BY source_type", [key])).map(r => r.source_type);
  const expected = ["comment", "memo", "post", "share_copy", "share_title", "snapshot"];
  expect(await all()).toEqual(expected);
  const before = await fileAccess(storage, key);
  expect(before.kind).toBe("public-link");
  storage.execRaw("DELETE FROM file_references; DELETE FROM schema_migrations_meta;");
  expect(await fileAccess(storage, key)).toEqual(before);
  expect(await all()).toEqual(expected);
  await rebuildFileReferences(storage);
  expect(await all()).toEqual(expected);
  const reads = vi.spyOn(storage, "query");
  const first = vi.spyOn(storage, "first");
  expect((await fileReferences(storage, key)).length).toBe(6);
  expect(await fileAccess(storage, key)).toEqual(before);
  const sql = [...reads.mock.calls, ...first.mock.calls].map(([q]) => q).join(" ");
  expect(sql).toContain("FROM file_references WHERE file_key");
  expect(sql).not.toMatch(/instr\s*\(/i);
  expect(JSON.stringify(await storage.query("EXPLAIN QUERY PLAN SELECT source_id FROM file_references WHERE file_key=?", [key])))
    .toContain("idx_file_references_key");
  await api(page + "/share", {}, "DELETE");
  expect((await fileAccess(storage, key)).kind).toBe("public-blog");
  await api(page, {}, "DELETE");
  expect((await get()).status).toBe(401);
  expect(await fileAccess(storage, key)).toEqual({ kind: "private", folders: [] });
  await api(page + "?hard=true", {}, "DELETE");
  expect(await all()).toEqual([]);
});

it("rejects stale and partial matches and rolls back reference updates", async () => {
  const { storage, note, url } = await setup();
  const id = await note(url + ".bak");
  const key = url.split("/").pop()!;
  await ensureFileReferences(storage);
  expect((await fileAccess(storage, key)).kind).toBe("orphan");
  await expect(storage.batch([
    { sql: "UPDATE memos SET content=? WHERE id=?", params: [url, id] },
    { sql: "UPDATE memos SET title=NULL WHERE id=?", params: [id] },
  ])).rejects.toThrow();
  expect(await storage.first("SELECT 1 FROM file_references WHERE file_key=?", [key])).toBeNull();
  await storage.execute("UPDATE file_references SET file_key=?", [key]);
  expect((await fileAccess(storage, key)).kind).toBe("orphan");
});

it("keeps the migration and runtime trigger definitions identical", () => {
  const sql = readFileSync(new URL("../migrations/0025_file_references.sql", import.meta.url), "utf8");
  expect(sql.replace(/\r/g, "").split("\n").slice(1).join("\n").trim()).toBe(fileReferenceDDL.join(";\n") + ";");
});
