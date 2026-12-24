-- 0017 — per-note agent work status: `doing` / `done` coordination marker on notes.
--
-- Columns (all NULL on a note nobody claimed):
--   work_state  'doing' | 'done' | NULL
--   work_actor  token-derived actor id of whoever set the marker
--   work_until  ISO instant when a `doing` claim reads as expired (NULL = no expiry)
--   work_at     ISO instant when the marker was last set
--   work_note   optional one-line reason (≤ 120 chars)
--
-- Set through PUT /api/v1/pages/:id/work (or DELETE to clear) and the MCP `set_work_status`
-- tool; read back as `work` on GET /api/v1/pages/:id and the /query list rows (`?work=doing`).
-- The marker never bumps `memos.version` or `updated_at`. Additive only: every existing row
-- reads NULL.
--
-- SQLite has no `ADD COLUMN IF NOT EXISTS`, so the Worker also ensures the columns at runtime
-- from `PRAGMA table_info` (`src/storage/schema.ts`, NOTE_COLUMNS + ensureNoteColumns) for
-- deployments whose API token cannot run `wrangler d1 migrations apply`; this file is the
-- normal D1 path.
ALTER TABLE memos ADD COLUMN work_state TEXT NULL;
ALTER TABLE memos ADD COLUMN work_actor TEXT NULL;
ALTER TABLE memos ADD COLUMN work_until TEXT NULL;
ALTER TABLE memos ADD COLUMN work_at TEXT NULL;
ALTER TABLE memos ADD COLUMN work_note TEXT NULL;
CREATE INDEX IF NOT EXISTS idx_memos_work_state ON memos(work_state, work_until);
