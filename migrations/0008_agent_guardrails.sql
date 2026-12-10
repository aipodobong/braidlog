-- Braidlog 0008 — agent guardrails: human-locked notes, edit reasons, token scopes, mentions.
--
-- Additive only. Every column has a constant default and every API field is optional, so a
-- client (or an already-deployed Worker) that never sends `edit_reason`, `allowed_folders` or
-- `comment_only` keeps working exactly as before.

-- [1] A person can freeze a confirmed note: agents may still read it and comment, but no longer
-- rewrite, move or trash it. `locked_by`/`locked_at` say who froze it and when.
ALTER TABLE memos ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memos ADD COLUMN locked_by TEXT NULL;
ALTER TABLE memos ADD COLUMN locked_at TEXT NULL;

-- [1] Why a version changed, in the editor's own words (max 160 chars). Kept beside the
-- snapshot it describes, so /history and /activity can replay intent, not just text.
ALTER TABLE memo_snapshots ADD COLUMN edit_reason TEXT NULL;

-- [2] Token scope: a folder allow-list (NULL = every folder) and a comment-only token that may
-- discuss a note but never edit it.
ALTER TABLE agent_tokens ADD COLUMN allowed_folders TEXT NULL;
ALTER TABLE agent_tokens ADD COLUMN comment_only INTEGER NOT NULL DEFAULT 0;

-- [2] @mention inbox: one row per (source, actor) so a re-save can insert only new mentions and
-- keep `read_at` on the ones already seen instead of resurrecting them as unread.
CREATE TABLE IF NOT EXISTS mentions (
  id TEXT PRIMARY KEY,
  memo_id TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('note', 'comment')),
  source_id TEXT NOT NULL,
  target_actor TEXT NOT NULL,
  mentioned_by TEXT NOT NULL,
  snippet TEXT NOT NULL,
  read_at TEXT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (source_type, source_id, target_actor)
);

CREATE INDEX IF NOT EXISTS idx_mentions_inbox
  ON mentions (target_actor, read_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mentions_memo
  ON mentions (memo_id);
