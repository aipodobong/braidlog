import type { StatementSpec, StorageAdapter } from "../../storage/adapter.js";
import { referenceInput, referenceSources } from "../../storage/file-reference-schema.js";
import { outlineHeadings } from "../notes/incremental.js";

const marker = "file_references_backfilled";
const save = "INSERT OR REPLACE INTO schema_migrations_meta(key,value) VALUES (?,?)";
const pending = new WeakMap<StorageAdapter, Promise<void>>();

// Re-read each page inside the write transaction. A simultaneous edit or
// deletion cannot be overwritten by a stale copy held in the Worker.
async function backfill(storage: StorageAdapter) {
  for (const source of referenceSources) {
    const [kind, table] = source;
    const checkpoint = marker + ":" + kind;
    let cursor = Number((await storage.first<{ value: string }>(
      "SELECT value FROM schema_migrations_meta WHERE key=?", [checkpoint]))?.value ?? 0);
    for (;;) {
      const page = await storage.first<{ last: number | null }>(
        `SELECT max(r) AS last FROM (SELECT rowid AS r FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ${kind === "memo" ? 32 : 250})`, [cursor]);
      if (page?.last == null) break;
      const bounds = [cursor, page.last];
      const statements: StatementSpec[] = [{
        sql: `INSERT INTO file_reference_input SELECT ${referenceInput(source, "")} FROM ${table}
              WHERE rowid > ? AND rowid <= ?`, params: bounds,
      }];
      if (kind === "memo") {
        // Older outlines lack block ids. Compute them once, without a version bump.
        const rows = await storage.query<{ id: string; version: number; content: string; headings_json: string }>(
          `SELECT id, version, content, headings_json FROM memos WHERE rowid > ? AND rowid <= ?
            AND headings_json != '[]' AND headings_json NOT LIKE '%"block_id":%'`, bounds);
        for (const row of rows) statements.push({
          sql: "UPDATE memos SET headings_json=? WHERE id=? AND version=? AND headings_json=?",
          params: [JSON.stringify(outlineHeadings(row)), row.id, row.version, row.headings_json],
        });
      }
      statements.push({ sql: save, params: [checkpoint, String(page.last)] });
      await storage.batch(statements);
      cursor = page.last;
    }
  }
  await storage.batch([
    { sql: "DELETE FROM schema_migrations_meta WHERE key GLOB ?", params: [marker + ":*"] },
    { sql: save, params: [marker, "1"] },
  ]);
}

export async function rebuildFileReferences(storage: StorageAdapter) {
  await storage.batch([
    { sql: "DELETE FROM schema_migrations_meta WHERE key GLOB ?", params: [marker + "*"] },
    { sql: "DELETE FROM file_references" },
  ]);
  return ensureFileReferences(storage);
}

export async function ensureFileReferences(storage: StorageAdapter) {
  if (await storage.first("SELECT 1 FROM schema_migrations_meta WHERE key=? AND value='1'", [marker])) return;
  let job = pending.get(storage);
  if (!job) {
    job = backfill(storage).finally(() => pending.delete(storage));
    pending.set(storage, job);
  }
  await job;
}
