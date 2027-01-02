import { outlineHeadings } from "../notes/incremental.js";
import { canonicalIdPrefix } from "../../lib/note-id.js";
import { type GuardFailure } from "../notes/guardrails.js";
import type { AppContext } from "../context.js";

/** A guard failure carries JSON when the caller needs to know which folder or lock refused it. */
export function guardResponse(
  c: { json: (body: Record<string, unknown>, status: 403 | 423) => Response; text: (body: string, status: 403 | 423) => Response },
  failure: GuardFailure | null,
): Response | null {
  if (!failure) return null;
  return failure.json ? (c.json(failure.json, failure.status) as Response) : (c.text(failure.body, failure.status) as Response);
}

const FULL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A short id as a chat message or a log line shows it: 4–35 hex characters, no dashes. */
const ID_PREFIX_RE = /^[0-9a-f]{4,35}$/i;
/** The same id as a caller may retype it: the hyphens of the UUID are optional. */
const DASHED_ID_PREFIX_RE = /^[0-9a-f-]{4,35}$/i;

// Re-exported from `lib/note-id.ts` so `/query?q=<short8>` and `/pages/:id` share one rule.
export { canonicalIdPrefix };

/**
 * Resolve a note id a caller wrote in short form.
 *
 * `GET /api/v1/pages/a897fccc` answered `404 ERR|page_not_found` while the same note was listed
 * by `/query` and `/changes` under `a897fccc-487f-49c5-a863-575c32ae484a`: the route compared
 * the 8-character prefix the keyring had copied out of a note body with the full column. A full
 * UUID costs nothing (the regex answers before any query), and only a hex-looking short id asks
 * the database; a prefix that matches two notes stays "not found" rather than guessing which one
 * was meant.
 */
export async function resolveMemoId(
  storage: AppContext["deps"]["storage"],
  rawId: string,
): Promise<{ id: string; ambiguous: boolean }> {
  const id = rawId.trim();
  if (FULL_UUID.test(id)) return { id: id.toLowerCase(), ambiguous: false };
  const withoutDashes = id.replace(/-/g, "");
  // A dashed id still has to look like a UUID prefix: `-` in any other place is not an id.
  if (!ID_PREFIX_RE.test(withoutDashes)) return { id, ambiguous: false };
  if (id.includes("-") && !DASHED_ID_PREFIX_RE.test(id)) return { id, ambiguous: false };
  const canonical = canonicalIdPrefix(withoutDashes);
  // Two bounds, one range: `id >= 'a897'` and `id < 'a897\uffff'` is exactly "starts with a897"
  // over the primary-key index, and the LIKE keeps that meaning explicit in the statement.
  const rows = await storage.query<{ id: string }>(
    "SELECT id FROM memos WHERE id >= ? AND id < ? AND id LIKE ? LIMIT 2",
    [canonical, `${canonical}\uffff`, `${canonical}%`],
  );
  if (rows.length === 1) return { id: String(rows[0].id), ambiguous: false };
  return { id, ambiguous: rows.length > 1 };
}

export { outlineHeadings };
