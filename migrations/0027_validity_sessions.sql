ALTER TABLE memos ADD COLUMN expired_at TEXT NULL;
ALTER TABLE memos ADD COLUMN superseded_at TEXT NULL;
ALTER TABLE memo_snapshots ADD COLUMN session_id TEXT NULL;
CREATE INDEX IF NOT EXISTS idx_snapshots_session ON memo_snapshots(session_id, memo_id, version);
