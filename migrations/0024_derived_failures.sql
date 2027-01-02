CREATE TABLE IF NOT EXISTS derived_failures (
  id TEXT PRIMARY KEY,
  memo_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  step TEXT NOT NULL,
  error TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE (memo_id, version, step)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_snapshot_memo_version ON memo_snapshots(memo_id, version);
