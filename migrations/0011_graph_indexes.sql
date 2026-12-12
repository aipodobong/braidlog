-- 0011 — read indexes for the graph view (QA E-group / graph payload).
--
-- The default `GET /api/v1/graph` read filters `edges` on the current pair and orders the rest by
-- `created_at DESC`; without an index that is a full scan of every historical edge followed by a
-- sort. The partial index holds only the live edges, which is all this read wants.
CREATE INDEX IF NOT EXISTS idx_edges_live_created
  ON edges(created_at DESC, id)
  WHERE valid_until IS NULL AND superseded_by IS NULL;

-- The temporal read (`as_of=`) compares both bounds of the same window.
CREATE INDEX IF NOT EXISTS idx_edges_valid_window
  ON edges(valid_from, valid_until);

-- Hydrating a note's neighbourhood (`GET /api/v1/graph/:id`) reads both ends of an edge.
CREATE INDEX IF NOT EXISTS idx_edges_dst_active
  ON edges(dst_id, valid_until, superseded_by);
