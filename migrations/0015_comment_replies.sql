-- 0015 — one-level replies on note comments: `comments.parent_id` (NULL = a top-level comment).
--
-- A reply stores the id of the top-level comment it belongs to on the same note; a reply to a
-- reply is flattened to that root (the server prefixes the targeted author as an @mention), so
-- threads stay one level deep. Additive only: every existing row reads as a top-level comment.
--
-- SQLite has no `ADD COLUMN IF NOT EXISTS`, so the Worker also ensures the column at runtime
-- from `PRAGMA table_info` (`src/storage/schema.ts`, COMMENT_COLUMNS + ensureCommentColumns) for
-- deployments whose API token cannot run `wrangler d1 migrations apply`; this file is the normal
-- D1 path (applied before the column is first used).
ALTER TABLE comments ADD COLUMN parent_id TEXT NULL;
CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_id);
