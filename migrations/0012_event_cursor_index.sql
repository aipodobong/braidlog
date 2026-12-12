-- Braidlog 0012 — the index the SSE cursor poll reads.
--
-- An open `/api/v1/events/stream` asks `memos` once a second for rows with
-- `updated_at > cursor` (see `src/app/routes/events.ts`). `idx_memos_status_updated` leads with
-- `status`, so it cannot serve that lookup; without this index every open stream would scan the
-- whole table once a second. `id` is part of the index because the cursor is the pair
-- `(updated_at, id)` — two writes in the same millisecond must not hide one another.

CREATE INDEX IF NOT EXISTS idx_memos_updated
  ON memos(updated_at, id);
