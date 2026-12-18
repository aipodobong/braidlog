/**
 * Batch 8-D — the first card of a reload, in the same task as the boot.
 *
 * The list surfaces already remember their last answer (`useListCache`) and painted it from an
 * effect: React mounted, drew the skeleton, then the effect peeked the snapshot and set state
 * again — a second render and one more frame before the reader saw the cards that had been on
 * their screen a moment earlier.
 *
 * This module reads that same snapshot *synchronously*, while `useState` builds its initial value,
 * so the very first render of the app already holds the rows, the total and the chrome's totals.
 * Nothing here talks to the network: `/api/v1/query` and `/api/v1/summary` still answer behind the
 * paint and replace this state when they do (the `If-None-Match` they carry turns most of them
 * into a 304).
 *
 * The guards, because this is the one place where stored rows reach the screen unasked:
 * - no credential → nothing is read. The sign-in screen can never show a note row, and logging out
 *   clears the entries (`resetSessionSurfaces` → `listCache.clear()`).
 * - the key names the credential's hash and the feed's order, so another reader, another workspace
 *   or a re-ordered feed is another entry.
 * - an entry older than 7 days, a malformed row or a payload that is not the shape `/query`
 *   answers is treated as "no snapshot" rather than painted.
 */
import type { MemoSummary } from "../types";
import { listCacheFor, listCacheKey } from "./useListCache";
import { isSortOrder, SORT_OPTIONS, type SortOrder, type WorkspaceSummary } from "./workspace/list-types";

/** The page size `/query` is asked for; a boot never invents rows past it. */
export const BOOT_FEED_LIMIT = 40;

export interface BootFeed {
  items: MemoSummary[];
  total: number;
  nextCursor: string | null;
}

export interface BootState {
  /** The order this device last read the feed in — the key the snapshot was written under. */
  sort: SortOrder;
  feed: BootFeed | null;
  summary: WorkspaceSummary | null;
}

const DEFAULT_SCOPE = "all";

/** The sort the reader left the feed in (`sn2.sort`), the same value the sidebar's picker shows. */
export function readStoredSort(): SortOrder {
  if (typeof window === "undefined") return "recent";
  try {
    const stored = window.localStorage.getItem("sn2.sort");
    return isSortOrder(stored) ? stored : "recent";
  } catch {
    return "recent";
  }
}

/**
 * The key of the feed a boot paints: no search word, no tag, no actor, no folder, and the reader's
 * own order. It is built by the same helper `loadList` uses, so the write and the read of the
 * snapshot cannot drift apart.
 */
export function defaultFeedCacheKey(sort: SortOrder): string {
  return listCacheKey({ surface: "query", scope: DEFAULT_SCOPE, folder: null, actor: null, tag: null, sort });
}

/** Every order a boot may paint — what a write drops so a stale first page is never shown. */
export function defaultFeedCacheKeys(): string[] {
  return SORT_OPTIONS.map((option) => defaultFeedCacheKey(option.id));
}

/** The summary's snapshot key (the chrome's note/tag/actor totals). */
export function summaryCacheKey(): string {
  return listCacheKey({ surface: "summary" });
}

function isRow(value: unknown): value is MemoSummary {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" && row.id.length > 0 && typeof row.title === "string";
}

/**
 * The `/summary` body as the sidebar reads it: numbers that are numbers, tags and actors that are
 * named. A stored copy and a fresh answer go through this, so a cache that survived an API change
 * degrades to a dash instead of to `undefined`.
 */
export function normalizeSummary(raw: unknown): WorkspaceSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Record<string, unknown>;
  if (!Array.isArray(body.tags) || !Array.isArray(body.actors)) return null;
  const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : Number(value ?? 0));
  const tags = body.tags
    .filter((row): row is { tag: string; count: number } => Boolean(row) && typeof (row as { tag?: unknown }).tag === "string")
    .map((row) => ({ tag: row.tag, count: count(row.count) }));
  const actors = body.actors
    .filter((row): row is { name: string; count: number; kind: "human" | "agent" } =>
      Boolean(row) && typeof (row as { name?: unknown }).name === "string",
    )
    .map((row) => ({
      name: row.name,
      count: count(row.count),
      kind: row.kind === "agent" ? ("agent" as const) : ("human" as const),
    }));
  const notes = count(body.notes);
  if (!Number.isFinite(notes)) return null;
  return {
    notes,
    archived: count(body.archived),
    pinned: count(body.pinned),
    // A stored copy from before the trash badge has no `trashed`: null lets the row paint a dash
    // until the revalidation answers instead of flashing a wrong 0.
    trashed: typeof body.trashed === "number" && Number.isFinite(body.trashed) ? body.trashed : null,
    tags,
    actors,
    humans: typeof body.humans === "number" ? body.humans : actors.filter((row) => row.kind === "human").length,
    agents: typeof body.agents === "number" ? body.agents : actors.filter((row) => row.kind === "agent").length,
    // A stored copy from before Phase 3 simply has no budget: the badge then draws nothing.
    write_budget: (() => {
      const raw = body.write_budget as { used?: unknown; budget?: unknown; pct?: unknown; state?: unknown } | undefined;
      if (!raw || typeof raw !== "object") return null;
      const state = raw.state === "blocked" || raw.state === "warn" ? raw.state : "ok";
      const used = count(raw.used);
      const budget = count(raw.budget);
      if (!Number.isFinite(used) || !Number.isFinite(budget) || budget <= 0) return null;
      return { used, budget, pct: count(raw.pct), state };
    })(),
  };
}

/** The last feed this reader saw in `sort`, or null when there is nothing safe to paint. */
export function readBootFeed(token: string, sort: SortOrder = readStoredSort()): BootFeed | null {
  const cache = listCacheFor(token);
  if (!cache) return null;
  const snapshot = cache.peek<unknown>(defaultFeedCacheKey(sort));
  if (!snapshot) return null;
  const body = snapshot.body as { items?: unknown; total?: unknown; next_cursor?: unknown } | null;
  if (!body || typeof body !== "object" || !Array.isArray(body.items)) return null;
  const items = body.items.slice(0, BOOT_FEED_LIMIT);
  if (items.length === 0 || !items.every(isRow)) return null;
  const total = typeof body.total === "number" && Number.isFinite(body.total) ? body.total : items.length;
  return {
    items: items as MemoSummary[],
    total: Math.max(total, items.length),
    nextCursor: typeof body.next_cursor === "string" ? body.next_cursor : null,
  };
}

/** The chrome's totals this reader last saw, or null when the sidebar should paint a dash. */
export function readBootSummary(token: string): WorkspaceSummary | null {
  const cache = listCacheFor(token);
  if (!cache) return null;
  const snapshot = cache.peek<unknown>(summaryCacheKey());
  return snapshot ? normalizeSummary(snapshot.body) : null;
}

/** One read of the storage for the whole boot: the order, the first page and the totals. */
export function readBootState(token: string): BootState {
  const sort = readStoredSort();
  return { sort, feed: readBootFeed(token, sort), summary: readBootSummary(token) };
}
