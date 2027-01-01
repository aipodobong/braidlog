import type { StorageAdapter } from "../../storage/adapter.js";
import { isPostLive } from "../../lib/public-blog.js";

// Both callers also require a normal source memo.
export const LIVE_POST_SQL =
  `status = 'normal' AND published_at <= ?
   AND (scheduled_at IS NULL OR (scheduled_at <= ? AND schedule_status = 'done'))
   AND COALESCE(schedule_status, '') <> 'canceled'`;

export const LINK_SQL = "EXISTS (SELECT 1 FROM public_shares s WHERE s.memo_id = m.id AND s.suspended_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?))";

export function visibilityFilter(value: string, now: string) {
  if (value === "link") return { sql: LINK_SQL, params: [now] };
  const postExists = (condition: string) =>
    `EXISTS (SELECT 1 FROM public_posts WHERE memo_id = m.id AND m.status = 'normal' AND ${condition})`;
  if (value === "scheduled") {
    // An unfinished schedule can never satisfy LIVE_POST_SQL, even after its due time.
    return {
      sql: postExists(`status = 'normal' AND scheduled_at IS NOT NULL
            AND COALESCE(schedule_status, '') NOT IN ('done', 'canceled')`),
      params: [],
    };
  }
  if (value !== "public" && value !== "blog") return null;
  const live = postExists(LIVE_POST_SQL);
  return value === "public"
    ? { sql: `(${LINK_SQL} OR ${live})`, params: [now, now, now] }
    : { sql: live, params: [now, now] };
}

type Post = {
  memo_id: string;
  status: string;
  published_at: string;
  scheduled_at: string | null;
  schedule_status: string | null;
  published_version: number | null;
  last_synced_at: string;
};

export async function visibilityPosts(storage: StorageAdapter, ids: string[]) {
  try {
    const rows = await storage.query<Post>(
      `SELECT memo_id, status, published_at, scheduled_at, schedule_status, published_version, last_synced_at
       FROM public_posts WHERE memo_id IN (${ids.map(() => "?").join(",")})`, ids,
    );
    return new Map(rows.map((row) => [row.memo_id, row]));
  } catch {
    return null;
  }
}

export function noteVisibility(
  memo: Record<string, unknown>, shared: boolean | null, posts: Map<string, Post> | null, now: number,
) {
  const post = posts?.get(String(memo.id));
  let blog: "published" | "scheduled" | "none" | "unknown" = posts ? "none" : "unknown";
  if (memo.status === "normal" && post?.status === "normal") {
    if (isPostLive(post, now)) blog = "published";
    else if (post.scheduled_at && post.schedule_status !== "done" && post.schedule_status !== "canceled") {
      blog = "scheduled";
    }
  }
  const current = Number(memo.version);
  const published = post?.published_version ?? null;
  return {
    link: shared ? "live" : "none",
    blog,
    published_version: published,
    current_version: current,
    modified: blog === "published" && !!post && (published !== null
      ? current > published
      : Date.parse(String(memo.updated_at)) > Date.parse(post.last_synced_at)),
  };
}
