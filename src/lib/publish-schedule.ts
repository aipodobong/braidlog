import { sanitizeLogDetail } from "../app/http/log-redact.js";
/**
 * Scheduled publishing: the minute a bake becomes the live page.
 *
 * Two steps, deliberately separate:
 *  1. **bake** — an agent (or the person, or the AI adapter) writes the article HTML for a post
 *     while it is still not public. It lands in `draft_html`, sanitised.
 *  2. **flip** — at `scheduled_at`, the cron handler copies `draft_html` into `published_html`
 *     and moves `published_at` to that minute. A post with no bake flips with `published_html`
 *     left empty, and the read path renders its Markdown (the GFM fallback) — a published post
 *     must never be a blank page because the bake did not happen.
 *
 * The flip is idempotent and paged: a run that dies halfway leaves the rest `pending`, and the
 * next minute picks them up. Nothing here touches a note that is not due.
 */
import { scanPublicHtml } from "./public-html.js";
import type { StorageAdapter } from "../storage/adapter.js";

export interface FlipResult {
  /** Posts whose scheduled minute has arrived and were made live. */
  flipped: number;
  /** How many of those had no bake and are live through the Markdown fallback. */
  fallback: number;
  ids: string[];
}

/** Rows per run: a burst is spread over the next minutes rather than in one heavy statement. */
export const FLIP_BATCH = 25;

interface DueRow {
  id: string;
  memo_id: string;
  draft_html: string | null;
  scheduled_at: string;
}

/** Make every due post live. Safe to call every minute, from a cron or from a route. */
export async function flipDuePosts(storage: StorageAdapter, now: Date = new Date()): Promise<FlipResult> {
  const result: FlipResult = { flipped: 0, fallback: 0, ids: [] };
  const nowIso = now.toISOString();
  let rows: DueRow[];
  try {
    rows = await storage.query<DueRow>(
      `SELECT id, memo_id, draft_html, scheduled_at
         FROM public_posts
        WHERE scheduled_at IS NOT NULL
          AND scheduled_at <= ?
          AND (schedule_status IS NULL OR schedule_status = 'pending')
        ORDER BY scheduled_at ASC
        LIMIT ?`,
      [nowIso, FLIP_BATCH],
    );
  } catch {
    // A database without the Phase 4 columns has nothing scheduled.
    return result;
  }
  for (const row of rows) {
    const baked = typeof row.draft_html === "string" && row.draft_html.trim() ? row.draft_html : null;
    try {
      // Recheck legacy drafts and bind approval to this exact schedule and HTML.
      const guard = "id = ? AND scheduled_at = ? AND draft_html IS ? AND (schedule_status IS NULL OR schedule_status = 'pending')";
      const params = [row.id, row.scheduled_at, row.draft_html];
      if (baked && !scanPublicHtml(baked).ok) {
        await storage.batch([
          {
            sql: `INSERT OR IGNORE INTO mentions (id, memo_id, source_type, source_id, target_actor, mentioned_by, snippet, created_at)
                  SELECT ?, memo_id, 'note', ?, published_by, 'braidlog', 'Scheduled publication held: ERR|pii_detected. Review the HTML draft.', ?
                  FROM public_posts WHERE ${guard}`,
            params: [crypto.randomUUID(), "publish:" + row.id + ":" + row.scheduled_at, nowIso, ...params],
          },
          { sql: "UPDATE public_posts SET schedule_status = 'canceled' WHERE " + guard, params },
        ]);
        continue;
      }
      if (baked) {
        const update = await storage.execute(
          `UPDATE public_posts
              SET published_html = ?, html_baked_at = ?, published_at = ?, last_synced_at = ?, schedule_status = 'done'
            WHERE ${guard}`,
          [baked, nowIso, row.scheduled_at, nowIso, ...params],
        );
        if (!update.changes) continue;
      } else {
        // No bake: the post goes live and the reader renders its Markdown (GFM fallback).
        const update = await storage.execute(
          `UPDATE public_posts
              SET published_html = NULL, published_at = ?, last_synced_at = ?, schedule_status = 'done'
            WHERE ${guard}`,
          [row.scheduled_at, nowIso, ...params],
        );
        if (!update.changes) continue;
        result.fallback += 1;
      }
      result.flipped += 1;
      result.ids.push(row.id);
    } catch (err) {
      console.error(
        "scheduled_flip_failed",
        JSON.stringify({ id: row.id, error: sanitizeLogDetail(err) }),
      );
    }
  }
  return result;
}
