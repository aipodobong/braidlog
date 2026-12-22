-- 0016 — canonical pointer on notes: `memos.superseded_by` (the id of the note that supersedes
-- this snapshot, or NULL). Set through PATCH /api/v1/pages/:id { superseded_by } and read back on
-- GET /api/v1/pages/:id (with superseded_by_title / superseded_by_url) so an agent can tell an
-- old snapshot from the latest canonical note.
--
-- Additive only: every existing row reads NULL (not superseded). SQLite has no
-- `ADD COLUMN IF NOT EXISTS`, so the Worker also ensures the column at runtime from
-- `PRAGMA table_info` (`src/storage/schema.ts`, NOTE_COLUMNS + ensureNoteColumns) for deployments
-- whose API token cannot run `wrangler d1 migrations apply`; this file is the normal D1 path.
ALTER TABLE memos ADD COLUMN superseded_by TEXT NULL;
