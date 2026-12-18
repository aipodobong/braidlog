/**
 * The shapes the list surfaces come back with, as far as the cache needs to know them,
 * plus the one text matcher the list uses while a search is still being typed.
 */
import { tagsOf } from "../../lib/note-utils";
import type { ActivityRow, FolderRow, MemoSummary } from "../../types";

interface ListPageBody {
  items: MemoSummary[];
  total?: number;
  next_cursor?: string | null;
}
interface FolderListBody {
  items?: FolderRow[];
  paths?: string[];
}
interface TagListBody {
  items?: Array<{ tag: string; count: number }>;
}
interface ActivityListBody {
  items?: ActivityRow[];
}

/**
 * `GET /api/v1/summary` — the workspace's own totals, computed in one batched read.
 *
 * `actors` is the whole cast, not the authors of the first page: the sidebar's agent count and its
 * actor chips read the same list, so the header and the list can no longer disagree.
 */
interface WorkspaceSummary {
  notes: number;
  archived: number;
  pinned: number;
  /** How many notes sit in the trash (`/summary`, 2026-12-18); null/absent on an older server or cache. */
  trashed?: number | null;
  tags: Array<{ tag: string; count: number }>;
  actors: Array<{ name: string; count: number; kind: "human" | "agent" }>;
  humans: number;
  agents: number;
  /** Phase 3: the day's D1 write budget (`/summary`), absent on an older server. */
  write_budget?: WriteBudgetSummary | null;
}

interface WriteBudgetSummary {
  used: number;
  budget: number;
  pct: number;
  state: "ok" | "warn" | "blocked";
}

function matchesListText(item: MemoSummary, needle: string): boolean {
  const q = needle.toLowerCase();
  return (
    (item.title ?? "").toLowerCase().includes(q) ||
    (item.summary_l0 ?? "").toLowerCase().includes(q) ||
    tagsOf(item).some((tag) => tag.toLowerCase().includes(q))
  );
}
export type { ListPageBody, FolderListBody, TagListBody, ActivityListBody, WorkspaceSummary, WriteBudgetSummary };
export { matchesListText };

/**
 * The four orders the feed offers, mapped to the API's whitelisted columns.
 *
 * `recent` sends no parameter at all: it is the server's default (pinned first, then newest
 * update), so the request an untouched reader makes is byte-for-byte the one it always made.
 */
export type SortOrder = "recent" | "created_desc" | "created_asc" | "title_asc";

export const SORT_OPTIONS: ReadonlyArray<{
  id: SortOrder;
  labelKey: "sort.recent" | "sort.createdDesc" | "sort.createdAsc" | "sort.titleAsc";
}> = [
  { id: "recent", labelKey: "sort.recent" },
  { id: "created_desc", labelKey: "sort.createdDesc" },
  { id: "created_asc", labelKey: "sort.createdAsc" },
  { id: "title_asc", labelKey: "sort.titleAsc" },
];

export function sortParams(order: SortOrder): { sort_by?: string; order?: string } {
  if (order === "created_desc") return { sort_by: "created_at", order: "desc" };
  if (order === "created_asc") return { sort_by: "created_at", order: "asc" };
  if (order === "title_asc") return { sort_by: "title", order: "asc" };
  return {};
}

export function isSortOrder(value: unknown): value is SortOrder {
  return value === "recent" || value === "created_desc" || value === "created_asc" || value === "title_asc";
}
