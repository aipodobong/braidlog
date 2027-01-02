import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AiAdapter, StorageAdapter, VectorAdapter } from "../storage/adapter.js";
import type { BlobAdapter } from "../storage/blob-adapter.js";
import type { LoginThrottle } from "../lib/human-auth.js";

// The request-scoped dependencies and the shapes every layer below agrees on.
export interface AppDeps {
  storage: StorageAdapter;
  vector?: VectorAdapter;
  ai?: AiAdapter;
  /** Optional attachment storage (R2 on Tier 1, local disk on Tier 2). */
  blob?: BlobAdapter;
  buildSha?: string;
  deployedAt?: string;
  readOnlyDemo?: boolean;
  /** Optional static token map for single-owner/dev mode when agent_tokens table is empty. */
  bootstrapTokens?: Record<string, { agentId: string; role: "read" | "write" | "admin" }>;
  /** P1-4 knobs for the AI query-expansion cache (defaults: 200 entries / 1h TTL / 200 per UTC day). */
  aiExpansionCacheMax?: number;
  aiExpansionCacheTtlMs?: number;
  aiExpansionDailyCap?: number;
  /**
   * Allow webhook targets on loopback/private addresses. Only a test harness should set this:
   * in production a webhook URL is an outbound request the server makes on an admin's behalf.
   */
  allowPrivateWebhookTargets?: boolean;
  /**
   * Create the human sign-in tables on first use. Set by the Worker when the deploy token cannot
   * run `wrangler d1 migrations apply`; Node deployments already have the tables.
   */
  ensureHumanSchema?: () => Promise<void>;
  /**
   * Create the D1 attachment fallback table (`migrations/0014_file_blobs.sql`) once per isolate,
   * used when no R2 `blob` adapter is supplied.
   */
  ensureFilesSchema?: () => Promise<void>;
  /**
   * Create the public-blog tables once for the deployment (`migrations/0011_public_blog.sql`).
   * The Worker memoises this per isolate; without it every `/blog` request re-ran fifteen
   * `CREATE TABLE IF NOT EXISTS` statements (E1).
   */
  ensureBlogSchema?: () => Promise<void>;
  /**
   * Create the Phase 3/4 ops tables once per isolate (and the blog columns where the host does not
   * ensure them). The Worker memoises this across requests: a fresh app is built per request, so
   * the in-app promise re-ran 5 `CREATE … IF NOT EXISTS` statements + 2 PRAGMA reads on every
   * authenticated call's telemetry tail. Absent on Node/tests → the in-app per-app memo is used.
   */
  sharedOpsTables?: () => Promise<void>;
  /**
   * Extra ids to treat as people (`HUMAN_ACTORS`, comma-separated or already split). Generic
   * words (`human`, `owner`, `admin`, `user`, `web`, `ui`) are always included; anyone who signs
   * in is added at runtime, so this is only for pre-seeding a deployment.
   */
  humanActors?: string | readonly string[];
  /**
   * Trust `X-Forwarded-For` / `X-Real-IP` when there is no `CF-Connecting-IP`.
   *
   * Only a deployment behind its own proxy (the Node server, a self-hosted edge) may set this:
   * otherwise any caller can pick the address the login throttle counts against itself.
   */
  trustProxy?: boolean;
  /**
   * The login-guessing guard, shared by every request. The default is one process-wide instance:
   * building it inside `createBraidlogApp()` gave every Worker request (and every test app) its
   * own empty map, which is no guard at all against a burst.
   */
  loginThrottle?: LoginThrottle;
  /**
   * Rows written per UTC day before the D1 write circuit breaker warns (70%) and stops
   * bookkeeping writes (85%). Defaults to the free-plan ceiling of 100,000; the Worker reads
   * `D1_DAILY_WRITE_BUDGET`.
   */
  dailyWriteBudget?: number;
  /**
   * The day's write counter, built by the host so the storage decorator that feeds it and the
   * route that reports it share one instance. `createTelemetry` builds one when this is absent.
   */
  writeBudget?: import("../lib/write-budget.js").WriteBudget;
  /**
   * Web Push (VAPID) credentials. Absent means the feature is off: `POST /push/subscribe`
   * answers `ERR|push_not_configured` and note/comment writes skip the dispatch, so a deployment
   * without keys never fails a write over a notification.
   */
  webPush?: { publicKey: string; privateKey: string; subject: string };
}

interface MemoRow {
  content_bytes?: number;
  id: string;
  content: string;
  title: string;
  summary_l0: string;
  headings_json: string;
  tags_json: string;
  version: number;
  last_actor: string;
  status: string;
  folder: string;
  pinned: number;
  ingest_hash: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  // Persistent per-memo AI insight (migration 0007). Absent on a database that has not run it.
  insight_md?: string | null;
  insight_version?: number | null;
  insight_updated_at?: string | null;
  // Human lock (migration 0008): a frozen note keeps its text, its comments stay open.
  locked?: number | null;
  locked_by?: string | null;
  locked_at?: string | null;
  // Canonical pointer (migration 0016): the id of the note that supersedes this one, or NULL.
  expired_at?: string | null;
  superseded_at?: string | null;
  superseded_by?: string | null;
  // Per-note agent work marker (migration 0017): doing/done claim — state, actor, expiry, when, note.
  work_state?: string | null;
  work_actor?: string | null;
  work_until?: string | null;
  work_at?: string | null;
  work_note?: string | null;
  // Public blog snapshot columns added after 0011 (Phase 4 · 9-B). Absent on a database that has
  // not run the additive path yet.
  draft_html?: string | null;
  draft_html_at?: string | null;
  draft_html_by?: string | null;
  published_html?: string | null;
  html_baked_at?: string | null;
  scheduled_at?: string | null;
  schedule_status?: string | null;
}

interface AuthIdentity {
  writeSessionId?: string;
  agentId: string;
  role: "read" | "write" | "admin";
  /** Set when the caller signed in as a person; absent for an agent token. */
  username?: string;
  kind?: "agent" | "human";
  /** The human_sessions row behind this request, so logout/change-password can target it. */
  sessionId?: string;
  /**
   * Agent-token scope (migration 0008). `null`/absent = every folder; an array limits writes to
   * those folders and their descendants. A comment-only token may post comments but not edit.
   */
  allowedFolders?: string[] | null;
  commentOnly?: boolean;
  /** Token / session expiry (ISO). `null` = never expires (the default for an agent token). */
  expiresAt?: string | null;
}

type ReadMode = "diff" | "outline" | "section" | "blocks" | "todos" | "summary" | "meta" | "status" | "full";

type Variables = {
  readMode?: ReadMode;
  auth: AuthIdentity;
};

export type { MemoRow, AuthIdentity, Variables };

/** The Hono app every route module registers on. */
export type App = OpenAPIHono<{ Variables: Variables }>;
/** Both mounting points: `/api/v1` (documented) and `/api` (short alias). */
export type ApiPrefix = "/api/v1" | "/api";
