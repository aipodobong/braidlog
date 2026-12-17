-- 0013 — D1 operating safety, push subscriptions and the public-blog tables the earlier
-- migrations never carried.
--
-- Every statement here is additive and idempotent (`IF NOT EXISTS`): the staging database holds
-- 140 real notes and this file has to pass over it without a rewrite, a lock or a lost row.
-- Columns added to an existing table are *not* here — SQLite has no `ADD COLUMN IF NOT EXISTS`,
-- so a re-run would fail halfway. Those live in the runtime ensure path (`src/storage/schema.ts`),
-- which reads `PRAGMA table_info` first and adds only what is missing.

-- ---------------------------------------------------------------------------------------------
-- Phase 3 · 9-A — one row per (agent, endpoint, method, status, 10-minute bucket) instead of one
-- row per request. A 3,000-request day used to be 3,000 rows written; with the rollup it is at
-- most 144 buckets × the handful of endpoints that were actually called.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS agent_api_stats_rollup (
  agent_id     TEXT    NOT NULL,
  endpoint     TEXT    NOT NULL,
  method       TEXT    NOT NULL,
  status       INTEGER NOT NULL,
  bucket_start TEXT    NOT NULL,
  calls        INTEGER NOT NULL DEFAULT 0,
  req_bytes    INTEGER NOT NULL DEFAULT 0,
  res_bytes    INTEGER NOT NULL DEFAULT 0,
  updated_at   TEXT    NOT NULL,
  PRIMARY KEY (agent_id, endpoint, method, status, bucket_start)
);
CREATE INDEX IF NOT EXISTS idx_stats_rollup_bucket ON agent_api_stats_rollup(bucket_start);

-- The daily write counter the circuit breaker reads: one row per UTC day, one write per flush.
CREATE TABLE IF NOT EXISTS d1_write_budget (
  day        TEXT    PRIMARY KEY,
  rows       INTEGER NOT NULL DEFAULT 0,
  budget     INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT    NOT NULL
);

-- ---------------------------------------------------------------------------------------------
-- Phase 4 · 9-B — Web Push (VAPID). One row per browser subscription. `filter` is the alert
-- filter the person chose (`all`, `agents`, `comments`), `enabled` the toggle.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id              TEXT    PRIMARY KEY,
  owner           TEXT    NOT NULL,
  endpoint        TEXT    NOT NULL UNIQUE,
  p256dh          TEXT    NOT NULL,
  auth            TEXT    NOT NULL,
  filter          TEXT    NOT NULL DEFAULT 'all',
  enabled         INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT    NOT NULL,
  updated_at      TEXT    NOT NULL,
  last_success_at TEXT,
  last_status     INTEGER,
  last_error      TEXT
);
CREATE INDEX IF NOT EXISTS idx_push_owner ON push_subscriptions(owner, enabled);

-- ---------------------------------------------------------------------------------------------
-- Phase 4 · 9-B — the five public-blog tables `0001`–`0012` never carried (they were created at
-- runtime by `BLOG_DDL`, so a database that never served `/blog` had none). `IF NOT EXISTS`
-- means this is a no-op on the staging database and a complete create on a fresh one, which is
-- what lets `wrangler d1 migrations apply --remote` pass without downtime.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public_posts (
  id TEXT PRIMARY KEY,
  memo_id TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  content_md TEXT NOT NULL,
  excerpt_md TEXT,
  og_video_url TEXT,
  og_image_url TEXT,
  series_id TEXT,
  series_part INTEGER,
  series_total INTEGER,
  status TEXT NOT NULL DEFAULT 'normal' CHECK (status IN ('normal', 'archived', 'deleted')),
  published_at TEXT NOT NULL,
  published_by TEXT NOT NULL,
  last_synced_at TEXT NOT NULL,
  canonical_url TEXT,
  hreflang_en_url TEXT
);
CREATE INDEX IF NOT EXISTS idx_public_posts_status ON public_posts(status);
CREATE INDEX IF NOT EXISTS idx_public_posts_series ON public_posts(series_id);

CREATE TABLE IF NOT EXISTS blog_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  skin TEXT NOT NULL DEFAULT 'magazine' CHECK (skin IN ('magazine', 'docs', 'minimal')),
  custom_domain TEXT,
  adsense_pub_id TEXT,
  adsense_slot_id TEXT,
  adsense_auto_ads INTEGER NOT NULL DEFAULT 0,
  indexnow_key TEXT,
  newsletter_enabled INTEGER NOT NULL DEFAULT 1,
  site_title TEXT NOT NULL DEFAULT 'Braidlog Blog',
  site_description TEXT NOT NULL DEFAULT '',
  author_name TEXT,
  author_bio TEXT,
  author_avatar_url TEXT,
  social_twitter TEXT,
  social_github TEXT,
  social_linkedin TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS blog_subscribers (
  email TEXT PRIMARY KEY,
  confirmed INTEGER NOT NULL DEFAULT 0,
  confirm_token TEXT UNIQUE,
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  source_url TEXT
);
CREATE INDEX IF NOT EXISTS idx_blog_subscribers_token ON blog_subscribers(confirm_token);

CREATE TABLE IF NOT EXISTS blog_views (
  post_id TEXT NOT NULL,
  date TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (post_id, date)
);

CREATE TABLE IF NOT EXISTS blog_series_drafts (
  id TEXT PRIMARY KEY,
  series_id TEXT NOT NULL,
  part_number INTEGER NOT NULL,
  title TEXT NOT NULL,
  content_md TEXT NOT NULL,
  excerpt_md TEXT,
  og_video_url TEXT,
  og_image_url TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT,
  UNIQUE (series_id, part_number)
);
CREATE INDEX IF NOT EXISTS idx_blog_series_drafts_series ON blog_series_drafts(series_id);
