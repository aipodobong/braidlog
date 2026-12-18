-- 0014 — D1 attachment fallback (`src/storage/d1-blob-adapter.ts`).
--
-- Used when no R2 bucket is bound to `BUCKET`: uploaded photos land in this table instead of
-- R2. The adapter enforces the guards (image/* only, 1.5 MiB per file, 1 GiB total), so the
-- table itself stays one row per attachment. Additive and idempotent like the other migrations.
CREATE TABLE IF NOT EXISTS files (
  key          TEXT PRIMARY KEY,
  content_type TEXT    NOT NULL,
  size         INTEGER NOT NULL,
  data         BLOB    NOT NULL,
  created_at   TEXT    NOT NULL
);
