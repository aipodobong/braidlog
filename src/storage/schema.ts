import { fileReferenceDDL } from "./file-reference-schema.js";
﻿import type { DatabaseSync } from "node:sqlite";
import type { StorageAdapter } from "./adapter.js";

/**
 * The human sign-in tables from `migrations/0005_human_auth.sql`, as plain statements.
 *
 * D1 normally gets this file through `wrangler d1 migrations apply`, but that command needs the
 * D1 permission on the API token, which a deploy-only token does not have. So the Worker also
 * hands these statements to `env.DB.exec()` once per isolate the first time a person signs in:
 * every statement is `IF NOT EXISTS`, so a database that already ran the migration pays nothing.
 * `migrations/0005_human_auth.sql` and this constant must stay in step.
 */
export const HUMAN_AUTH_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS human_users (
     username TEXT PRIMARY KEY, agent_id TEXT NOT NULL,
     role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('read', 'write', 'admin')),
     algo TEXT NOT NULL DEFAULT 'pbkdf2-sha256', iterations INTEGER NOT NULL,
     salt TEXT NOT NULL, password_hash TEXT NOT NULL,
     created_at TEXT NOT NULL, updated_at TEXT NOT NULL, password_changed_at TEXT)`,
  "CREATE INDEX IF NOT EXISTS idx_human_users_agent ON human_users(agent_id)",
  `CREATE TABLE IF NOT EXISTS human_sessions (
     id TEXT PRIMARY KEY, username TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
     created_at TEXT NOT NULL, expires_at TEXT, last_seen_at TEXT)`,
  "CREATE INDEX IF NOT EXISTS idx_human_sessions_username ON human_sessions(username)",
];

/** One string for D1's multi-statement `exec()`. */
export const HUMAN_AUTH_SQL = HUMAN_AUTH_DDL.join(";\n") + ";";

/**
 * The D1 attachment fallback table (`migrations/0014_file_blobs.sql`). Used when no R2
 * bucket is bound: photos live in a BLOB column, capped by the adapter at 1.5 MiB each
 * and 1 GiB in total. `IF NOT EXISTS` so an existing database pays nothing.
 */
export const FILES_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS files (
     key TEXT PRIMARY KEY, content_type TEXT NOT NULL, size INTEGER NOT NULL,
     data BLOB NOT NULL, created_at TEXT NOT NULL)`,
];

/**
 * The public-share table from `migrations/0006_public_share.sql`, created the same on-demand way
 * as the human tables above (the D1 migration is the normal path).
 */
export const SHARE_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS public_shares (
     memo_id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE,
     share_title TEXT, share_content TEXT, share_tags_json TEXT, approved_version INTEGER, expires_at TEXT, suspended_at TEXT,
     created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS idx_public_shares_token ON public_shares(token)",
];

export const SHARE_COLUMNS = [
  { column: "share_title", ddl: "ALTER TABLE public_shares ADD COLUMN share_title TEXT" },
  { column: "share_content", ddl: "ALTER TABLE public_shares ADD COLUMN share_content TEXT" },
  { column: "share_tags_json", ddl: "ALTER TABLE public_shares ADD COLUMN share_tags_json TEXT" },
  { column: "approved_version", ddl: "ALTER TABLE public_shares ADD COLUMN approved_version INTEGER" },
  { column: "expires_at", ddl: "ALTER TABLE public_shares ADD COLUMN expires_at TEXT" },
  { column: "suspended_at", ddl: "ALTER TABLE public_shares ADD COLUMN suspended_at TEXT" },
];

export async function ensureShareColumns(storage: StorageAdapter): Promise<void> {
  const columns = async () => new Set((await storage.query<{ name: string }>(
    "PRAGMA table_info(public_shares)",
  )).map((row) => row.name));
  const existing = await columns();
  for (const { column, ddl } of SHARE_COLUMNS) {
    if (existing.has(column)) continue;
    try {
      await storage.execute(ddl);
    } catch (error) {
      // Another isolate may have completed this ALTER in the meantime.
      if (!(await columns()).has(column)) throw error;
    }
  }
}

/**
 * Folders that exist before (or without) a note in them (`migrations/0009_folders.sql`).
 *
 * A folder used to exist only as the value of `memos.folder`, so the sidebar's `+` could not
 * create one and an empty folder vanished on the next reload. The path stays the primary key:
 * renaming or deleting a folder moves the notes first and then rewrites these rows.
 */
export const FOLDER_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS folder_defs (
     path TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
];

/**
 * Faces for actors (`migrations/0010_actor_avatars.sql`).
 *
 * Same additive, self-healing shape as the folder table above: one row per actor, the value
 * already vetted by `src/lib/avatar-value.ts`. A workspace that never set a face has no rows and
 * every avatar stays the deterministic picture it always was.
 */
export const AVATAR_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS actor_avatars (
     actor TEXT PRIMARY KEY, avatar_value TEXT NOT NULL, updated_at TEXT NOT NULL)`,
];

/**
 * The @mention inbox from `migrations/0008_agent_guardrails.sql`. Every statement is
 * `IF NOT EXISTS` so the Worker can hand it to D1 on demand (see `ensureGuardrailSchema`)
 * and a database that already ran the migration pays nothing.
 */
export const MENTIONS_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS mentions (
     id TEXT PRIMARY KEY, memo_id TEXT NOT NULL,
     source_type TEXT NOT NULL CHECK (source_type IN ('note', 'comment')),
     source_id TEXT NOT NULL, target_actor TEXT NOT NULL, mentioned_by TEXT NOT NULL,
     snippet TEXT NOT NULL, read_at TEXT NULL, created_at TEXT NOT NULL,
     UNIQUE (source_type, source_id, target_actor))`,
  "CREATE INDEX IF NOT EXISTS idx_mentions_inbox ON mentions(target_actor, read_at, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_mentions_memo ON mentions(memo_id)",
];

/**
 * Public Blog Mode tables (`migrations/0011_public_blog.sql`).
 * Created on-demand the same way as human auth and mentions tables.
 */
export const BLOG_DDL: string[] = [
  // public_posts: published blog posts (snapshot of a note at publish time)
  `CREATE TABLE IF NOT EXISTS public_posts (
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
     published_version INTEGER,
     canonical_url TEXT,
     hreflang_en_url TEXT
   )`,
  "CREATE INDEX IF NOT EXISTS idx_public_posts_status ON public_posts(status)",
  "CREATE INDEX IF NOT EXISTS idx_public_posts_series ON public_posts(series_id)",

  // blog_settings: singleton row for blog configuration
  `CREATE TABLE IF NOT EXISTS blog_settings (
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
   )`,

  // blog_subscribers: email newsletter subscribers
  `CREATE TABLE IF NOT EXISTS blog_subscribers (
     email TEXT PRIMARY KEY,
     confirmed INTEGER NOT NULL DEFAULT 0,
     confirm_token TEXT UNIQUE,
     created_at TEXT NOT NULL,
     confirmed_at TEXT,
     source_url TEXT
   )`,
  "CREATE INDEX IF NOT EXISTS idx_blog_subscribers_token ON blog_subscribers(confirm_token)",

  // blog_views: lightweight view counter (incremented on public page load)
  `CREATE TABLE IF NOT EXISTS blog_views (
     post_id TEXT NOT NULL,
     date TEXT NOT NULL,
     count INTEGER NOT NULL DEFAULT 1,
     PRIMARY KEY (post_id, date)
   )`,

  // blog_series_drafts: human-reviewable series parts before publish
  `CREATE TABLE IF NOT EXISTS blog_series_drafts (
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
   )`,
  "CREATE INDEX IF NOT EXISTS idx_blog_series_drafts_series ON blog_series_drafts(series_id)",
];

/**
 * One string of every blog statement, for a host whose `exec()` really runs a script.
 *
 * Not for D1: `D1Database.exec()` splits its input on newlines and runs one line at a time, so a
 * multi-line `CREATE TABLE` inside this string arrives as a syntax error. D1 code paths use the
 * statements in `BLOG_DDL` through prepared statements (see `ensureBlogSchemaD1` in worker.ts).
 */
export const BLOG_SQL = BLOG_DDL.join(";\n") + ";";

/**
 * Columns added by `migrations/0008_agent_guardrails.sql`, as `[table, column, DDL]`.
 * Both the Node adapter and the Worker read `PRAGMA table_info` first, because `ALTER TABLE
 * ADD COLUMN` has no `IF NOT EXISTS` form and a second run would fail the whole batch.
 */
export const GUARDRAIL_COLUMNS: Array<{ table: string; column: string; ddl: string }> = [
  { table: "memos", column: "locked", ddl: "ALTER TABLE memos ADD COLUMN locked INTEGER NOT NULL DEFAULT 0" },
  { table: "memos", column: "locked_by", ddl: "ALTER TABLE memos ADD COLUMN locked_by TEXT NULL" },
  { table: "memos", column: "locked_at", ddl: "ALTER TABLE memos ADD COLUMN locked_at TEXT NULL" },
  { table: "memo_snapshots", column: "title", ddl: "ALTER TABLE memo_snapshots ADD COLUMN title TEXT NULL" },
  { table: "memo_snapshots", column: "content_bytes", ddl: "ALTER TABLE memo_snapshots ADD COLUMN content_bytes INTEGER NULL" },
  { table: "memo_snapshots", column: "lines_added", ddl: "ALTER TABLE memo_snapshots ADD COLUMN lines_added INTEGER NULL" },
  { table: "memo_snapshots", column: "lines_removed", ddl: "ALTER TABLE memo_snapshots ADD COLUMN lines_removed INTEGER NULL" },
  { table: "memo_snapshots", column: "session_id", ddl: "ALTER TABLE memo_snapshots ADD COLUMN session_id TEXT NULL" },
  { table: "memo_snapshots", column: "edit_reason", ddl: "ALTER TABLE memo_snapshots ADD COLUMN edit_reason TEXT NULL" },
  { table: "agent_tokens", column: "allowed_folders", ddl: "ALTER TABLE agent_tokens ADD COLUMN allowed_folders TEXT NULL" },
  { table: "agent_tokens", column: "comment_only", ddl: "ALTER TABLE agent_tokens ADD COLUMN comment_only INTEGER NOT NULL DEFAULT 0" },
];

/**
 * Column added for one-level comment replies (`migrations/0015_comment_replies.sql`):
 * `comments.parent_id` — NULL for a top-level comment, the root comment's id for a reply.
 */
export const COMMENT_COLUMNS: Array<{ table: string; column: string; ddl: string }> = [
  { table: "comments", column: "parent_id", ddl: "ALTER TABLE comments ADD COLUMN parent_id TEXT NULL" },
];

/**
 * Columns added on notes after 0012: `memos.superseded_by` (migration `0016`, canonical pointer)
 * and the per-note agent work marker (migration `0017`: work_state / work_actor / work_until /
 * work_at / work_note), and the last write ID (0020). All NULL on an existing row.
 */
export const NOTE_COLUMNS: Array<{ table: string; column: string; ddl: string }> = [
  // Explicit read projections also need 0007 on older libSQL databases.
  { table: "memos", column: "insight_md", ddl: "ALTER TABLE memos ADD COLUMN insight_md TEXT" },
  { table: "memos", column: "insight_version", ddl: "ALTER TABLE memos ADD COLUMN insight_version INTEGER" },
  { table: "memos", column: "insight_updated_at", ddl: "ALTER TABLE memos ADD COLUMN insight_updated_at TEXT" },
  { table: "memos", column: "mutation_id", ddl: "ALTER TABLE memos ADD COLUMN mutation_id TEXT NULL" },
  { table: "memos", column: "expired_at", ddl: "ALTER TABLE memos ADD COLUMN expired_at TEXT NULL" },
  { table: "memos", column: "superseded_at", ddl: "ALTER TABLE memos ADD COLUMN superseded_at TEXT NULL" },
  { table: "memos", column: "superseded_by", ddl: "ALTER TABLE memos ADD COLUMN superseded_by TEXT NULL" },
  { table: "memos", column: "work_state", ddl: "ALTER TABLE memos ADD COLUMN work_state TEXT NULL" },
  { table: "memos", column: "work_actor", ddl: "ALTER TABLE memos ADD COLUMN work_actor TEXT NULL" },
  { table: "memos", column: "work_until", ddl: "ALTER TABLE memos ADD COLUMN work_until TEXT NULL" },
  { table: "memos", column: "work_at", ddl: "ALTER TABLE memos ADD COLUMN work_at TEXT NULL" },
  { table: "memos", column: "work_note", ddl: "ALTER TABLE memos ADD COLUMN work_note TEXT NULL" },
];

/**
 * Additive schema for the "collaboration & organisation" batch (mirrors
 * `migrations/0003_collab_org.sql`). D1 applies that file through
 * `wrangler d1 migrations apply`; a Node SQLite database (local server, every
 * contract test) has no migration bookkeeping, so the columns are added here
 * only when they are missing. Both paths converge on the same schema.
 */
export function ensureCollabSchema(db: DatabaseSync): void {
  const tableColumns = (table: string): string[] => {
    try {
      return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>)
        .map((row) => String(row.name ?? ""))
        .filter(Boolean);
    } catch {
      return [];
    }
  };

  const memoColumns = tableColumns("memos");
  if (memoColumns.length > 0) {
    for (const row of GUARDRAIL_COLUMNS.filter((c) => c.table === "memos")) {
      if (!memoColumns.includes(row.column)) db.exec(row.ddl);
    }
    if (!memoColumns.includes("folder")) {
      db.exec("ALTER TABLE memos ADD COLUMN folder TEXT NOT NULL DEFAULT ''");
    }
    if (!memoColumns.includes("pinned")) {
      db.exec("ALTER TABLE memos ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
    }
    for (const row of NOTE_COLUMNS) {
      if (!memoColumns.includes(row.column)) db.exec(row.ddl);
    }
  }

  const snapshotColumns = tableColumns("memo_snapshots");
  for (const extra of GUARDRAIL_COLUMNS) {
    if (extra.table === "memo_snapshots" && snapshotColumns.length && !snapshotColumns.includes(extra.column)) db.exec(extra.ddl);
  }

  // 0015: one-level replies on comments (NULL = a top-level comment).
  const commentColumns = tableColumns("comments");
  if (commentColumns.length > 0 && !commentColumns.includes("parent_id")) {
    db.exec(COMMENT_COLUMNS[0].ddl);
  }

  const tokenColumns = tableColumns("agent_tokens");
  if (tokenColumns.length > 0) {
    if (!tokenColumns.includes("expires_at")) {
      db.exec("ALTER TABLE agent_tokens ADD COLUMN expires_at TEXT");
    }
    for (const row of GUARDRAIL_COLUMNS.filter((c) => c.table === "agent_tokens")) {
      if (!tokenColumns.includes(row.column)) db.exec(row.ddl);
    }
  }

  db.exec(
    [
      "CREATE INDEX IF NOT EXISTS idx_memos_folder_updated ON memos(folder, updated_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_memos_pinned_updated ON memos(pinned, updated_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_memos_actor_updated ON memos(last_actor, updated_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_snapshots_created_at ON memo_snapshots(created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_comments_created_at ON comments(created_at DESC)",
      // 0015 (one-level replies): the thread lookup by parent.
      "CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_id)",
      "CREATE INDEX IF NOT EXISTS idx_stats_created ON agent_api_stats(created_at)",
      // 0012 (the index the SSE cursor poll reads by `updated_at` alone).
      "CREATE INDEX IF NOT EXISTS idx_memos_updated ON memos(updated_at, id)",
      // 0017 (the `?work=doing` filter).
      "CREATE INDEX IF NOT EXISTS idx_memos_work_state ON memos(work_state, work_until)",
      // 0011 (graph read indexes).
      "CREATE INDEX IF NOT EXISTS idx_edges_live_created ON edges(created_at DESC, id) WHERE valid_until IS NULL AND superseded_by IS NULL",
      "CREATE INDEX IF NOT EXISTS idx_edges_valid_window ON edges(valid_from, valid_until)",
      "CREATE INDEX IF NOT EXISTS idx_edges_dst_active ON edges(dst_id, valid_until, superseded_by)",
      // 0004 (real-time + indexed wikilink lookup), mirrored for a Node SQLite database.
      "CREATE TABLE IF NOT EXISTS wikilink_refs (src_id TEXT NOT NULL, title_key TEXT NOT NULL, PRIMARY KEY (src_id, title_key))",
      "CREATE INDEX IF NOT EXISTS idx_wikilink_refs_title ON wikilink_refs(title_key)",
      `CREATE TABLE IF NOT EXISTS webhooks (
         id TEXT PRIMARY KEY, url TEXT NOT NULL, events TEXT NOT NULL DEFAULT '[]',
         secret TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
         created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
         last_status INTEGER, last_delivery_at TEXT, last_error TEXT)`,
      "CREATE INDEX IF NOT EXISTS idx_webhooks_active ON webhooks(active)",
      // 0005 (human sign-in), mirrored for a Node SQLite database.
      ...HUMAN_AUTH_DDL,
      // 0006 (public share links).
      ...SHARE_DDL,
      // 0009 (folders that exist without a note).
      ...FOLDER_DDL,
      // 0010 (actor faces).
      ...AVATAR_DDL,
      // 0008 (agent guardrails: mentions inbox).
      ...MENTIONS_DDL,
      // 0011 (public blog mode).
      ...BLOG_DDL,
      // 0013 (Phase 3/4: the telemetry rollup, the write budget and push subscriptions).
      ...OPS_DDL,
    ].join(";\n") + ";",
  );

  const shareColumns = tableColumns("public_shares");
  for (const { column, ddl } of SHARE_COLUMNS) {
    if (!shareColumns.includes(column)) db.exec(ddl);
  }

  // The blog columns added after 0011 (Phase 4 · 9-B), one ALTER per absent column.
  for (const table of new Set(BLOG_EXTRA_COLUMNS.map((c) => c.table))) {
    const existing = tableColumns(table);
    if (existing.length === 0) continue;
    for (const extra of BLOG_EXTRA_COLUMNS.filter((c) => c.table === table)) {
      if (!existing.includes(extra.column)) db.exec(extra.ddl);
    }
  }
  // Install triggers only after legacy share and blog columns have been added.
  db.exec(fileReferenceDDL.join(";\n") + ";");
}

/** Ensure the public blog tables exist (idempotent, safe to call every isolate). */
export function ensurePublicBlogSchema(db: DatabaseSync): void {
  const tableColumns = (table: string): string[] => {
    try {
      return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>)
        .map((row) => String(row.name ?? ""))
        .filter(Boolean);
    } catch {
      return [];
    }
  };

  const pubColumns = tableColumns("public_posts");
  if (!pubColumns.includes("id")) {
    db.exec(`CREATE TABLE IF NOT EXISTS public_posts (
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
      published_version INTEGER,
      canonical_url TEXT,
      hreflang_en_url TEXT
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_public_posts_status ON public_posts(status)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_public_posts_series ON public_posts(series_id)`);
  }

  const settingsColumns = tableColumns("blog_settings");
  if (!settingsColumns.includes("id")) {
    db.exec(`CREATE TABLE IF NOT EXISTS blog_settings (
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
    )`);
  }

  const subColumns = tableColumns("blog_subscribers");
  if (!subColumns.includes("email")) {
    db.exec([
      `CREATE TABLE IF NOT EXISTS blog_subscribers (
         email TEXT PRIMARY KEY,
         confirmed INTEGER NOT NULL DEFAULT 0,
         confirm_token TEXT UNIQUE,
         created_at TEXT NOT NULL,
         confirmed_at TEXT,
         source_url TEXT
       )`,
      "CREATE INDEX IF NOT EXISTS idx_blog_subscribers_token ON blog_subscribers(confirm_token)",
    ].join(";\n") + ";");
  }

  const viewsColumns = tableColumns("blog_views");
  if (!viewsColumns.includes("post_id")) {
    db.exec(`CREATE TABLE IF NOT EXISTS blog_views (
      post_id TEXT NOT NULL,
      date TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (post_id, date)
    )`);
  }

  const draftsColumns = tableColumns("blog_series_drafts");
  if (!draftsColumns.includes("id")) {
    db.exec([
      `CREATE TABLE IF NOT EXISTS blog_series_drafts (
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
       )`,
      "CREATE INDEX IF NOT EXISTS idx_blog_series_drafts_series ON blog_series_drafts(series_id)",
    ].join(";\n") + ";");
  }
}

/**
 * Columns the blog gained after `0011` (Phase 4 · 9-B), added by reading `PRAGMA table_info`
 * first: `ALTER TABLE … ADD COLUMN` has no `IF NOT EXISTS`, so a blind re-run would fail the
 * whole batch and leave a half-migrated table. They are not in `migrations/0013` for the same
 * reason — that file must pass over the live database, whose 140 notes are not re-creatable.
 */
export const BLOG_EXTRA_COLUMNS: Array<{ table: string; column: string; ddl: string }> = [
  { table: "public_posts", column: "published_version", ddl: "ALTER TABLE public_posts ADD COLUMN published_version INTEGER" },
  { table: "public_posts", column: "draft_html", ddl: "ALTER TABLE public_posts ADD COLUMN draft_html TEXT" },
  { table: "public_posts", column: "draft_html_at", ddl: "ALTER TABLE public_posts ADD COLUMN draft_html_at TEXT" },
  { table: "public_posts", column: "draft_html_by", ddl: "ALTER TABLE public_posts ADD COLUMN draft_html_by TEXT" },
  { table: "public_posts", column: "published_html", ddl: "ALTER TABLE public_posts ADD COLUMN published_html TEXT" },
  { table: "public_posts", column: "html_baked_at", ddl: "ALTER TABLE public_posts ADD COLUMN html_baked_at TEXT" },
  { table: "public_posts", column: "scheduled_at", ddl: "ALTER TABLE public_posts ADD COLUMN scheduled_at TEXT" },
  { table: "public_posts", column: "schedule_status", ddl: "ALTER TABLE public_posts ADD COLUMN schedule_status TEXT" },
  { table: "blog_settings", column: "publish_prompt", ddl: "ALTER TABLE blog_settings ADD COLUMN publish_prompt TEXT" },
];

/**
 * The tables Phase 3 and 4 need, as `CREATE TABLE IF NOT EXISTS` (migration `0013` is the normal
 * path; this is the deploy-token path, where `wrangler d1 migrations apply` cannot run).
 */
export const OPS_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS derived_failures (
    id TEXT PRIMARY KEY,
    memo_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    step TEXT NOT NULL,
    error TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    resolved_at TEXT,
    UNIQUE (memo_id, version, step)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_snapshots_session ON memo_snapshots(session_id, memo_id, version)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_snapshot_memo_version ON memo_snapshots(memo_id, version)",
  `CREATE TABLE IF NOT EXISTS agent_api_stats_rollup (
     agent_id TEXT NOT NULL, endpoint TEXT NOT NULL, method TEXT NOT NULL, status INTEGER NOT NULL,
     bucket_start TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0, req_bytes INTEGER NOT NULL DEFAULT 0,
     res_bytes INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
     PRIMARY KEY (agent_id, endpoint, method, status, bucket_start))`,
  "CREATE INDEX IF NOT EXISTS idx_stats_rollup_bucket ON agent_api_stats_rollup(bucket_start)",
  `CREATE TABLE IF NOT EXISTS d1_write_budget (
     day TEXT PRIMARY KEY, rows INTEGER NOT NULL DEFAULT 0, budget INTEGER NOT NULL DEFAULT 0,
     updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
     id TEXT PRIMARY KEY, owner TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE,
     p256dh TEXT NOT NULL, auth TEXT NOT NULL, filter TEXT NOT NULL DEFAULT 'all',
     enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
     last_success_at TEXT, last_status INTEGER, last_error TEXT)`,
  "CREATE INDEX IF NOT EXISTS idx_push_owner ON push_subscriptions(owner, enabled)",
];

/** Create the Phase 3/4 tables when they are missing. Idempotent, safe on every isolate. */
export async function ensureOpsSchema(storage: StorageAdapter): Promise<void> {
  for (const ddl of [...OPS_DDL, ...fileReferenceDDL]) {
    try {
      await storage.execute(ddl);
    } catch {
      // A database that refuses DDL (a read-only replica) answers reads with fewer columns
      // rather than failing every request; the routes below already treat a missing table as
      // "this deployment has the feature off".
    }
  }
}

/** Add the blog columns the deploy database is missing, one `ALTER` per absent column. */
export async function ensureBlogColumns(storage: StorageAdapter): Promise<void> {
  const columnsOf = async (table: string): Promise<string[]> => {
    try {
      const rows = await storage.query<{ name?: string }>(`PRAGMA table_info(${table})`);
      return rows.map((row) => String(row.name ?? "")).filter(Boolean);
    } catch {
      return [];
    }
  };
  const tables = [...new Set(BLOG_EXTRA_COLUMNS.map((c) => c.table))];
  // Read both table shapes together: two awaited PRAGMAs were two D1 round trips per entry.
  const shapes = await Promise.all(tables.map((table) => columnsOf(table)));
  for (let index = 0; index < tables.length; index += 1) {
    const table = tables[index];
    const existing = shapes[index] ?? [];
    if (existing.length === 0) continue; // the table itself is missing; BLOG_DDL creates it
    for (const extra of BLOG_EXTRA_COLUMNS.filter((c) => c.table === table)) {
      if (existing.includes(extra.column)) continue;
      try {
        await storage.execute(extra.ddl);
      } catch {
        // Concurrent isolates race here; the loser's "duplicate column" is not an error.
      }
    }
  }
}

/**
 * Add `comments.parent_id` when missing (`migrations/0015_comment_replies.sql`), for a deploy
 * database whose API token cannot run `wrangler d1 migrations apply`. Reads `PRAGMA table_info`
 * first (SQLite has no `ADD COLUMN IF NOT EXISTS`) and creates the lookup index afterwards.
 */
export async function ensureCommentColumns(storage: StorageAdapter): Promise<void> {
  let existing: string[] = [];
  try {
    const rows = await storage.query<{ name?: string }>("PRAGMA table_info(comments)");
    existing = rows.map((row) => String(row.name ?? "")).filter(Boolean);
  } catch {
    return; // no comments table yet; 0001 creates it with the column
  }
  if (existing.length === 0) return;
  for (const extra of COMMENT_COLUMNS) {
    if (existing.includes(extra.column)) continue;
    try {
      await storage.execute(extra.ddl);
    } catch {
      // Concurrent isolates race here; the loser's "duplicate column" is not an error.
    }
  }
  try {
    await storage.execute("CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_id)");
  } catch {
    // A read-only replica answers reads with the old shape rather than failing the request.
  }
}

/**
 * Add `memos.superseded_by` when missing (`migrations/0016_note_superseded.sql`), for a deploy
 * database whose API token cannot run `wrangler d1 migrations apply`. PRAGMA-guarded; safe on a
 * database that already ran the migration.
 */
export async function ensureNoteColumns(storage: StorageAdapter): Promise<void> {
  let existing: string[] = [];
  try {
    const rows = await storage.query<{ name?: string }>("PRAGMA table_info(memos)");
    existing = rows.map((row) => String(row.name ?? "")).filter(Boolean);
  } catch {
    return;
  }
  if (existing.length === 0) return;
  for (const extra of NOTE_COLUMNS) {
    if (existing.includes(extra.column)) continue;
    try {
      await storage.execute(extra.ddl);
    } catch {
      // Concurrent isolates race here; the loser's "duplicate column" is not an error.
    }
  }
}
