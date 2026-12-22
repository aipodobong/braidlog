// One-level comment threads: resolving the optional `parent_id` on a comment write.
//
// Threads are one level deep. A reply names a top-level comment on the same note; a reply to a
// reply is flattened to that thread's root, and the author of the comment actually targeted is
// kept visible (the caller prefixes an `@author` mention) so readers can still tell who the reply
// is for. Anything else (unknown id, a comment on another note, a non-string) is a 400.
import type { StorageAdapter } from "../../storage/adapter.js";

export type CommentParentResolution =
  | { ok: true; parentId: string | null; targetAuthor: string | null; normalized: boolean }
  | { ok: false; code: "invalid_parent" };

export async function resolveCommentParent(
  storage: StorageAdapter,
  memoId: string,
  raw: unknown,
): Promise<CommentParentResolution> {
  if (raw === undefined || raw === null) return { ok: true, parentId: null, targetAuthor: null, normalized: false };
  if (typeof raw !== "string") return { ok: false, code: "invalid_parent" };
  const requested = raw.trim();
  if (!requested) return { ok: true, parentId: null, targetAuthor: null, normalized: false };
  const target = await storage.first<{ id: string; memo_id: string; parent_id: string | null; author: string }>(
    "SELECT id, memo_id, parent_id, author FROM comments WHERE id = ?",
    [requested],
  );
  if (!target || target.memo_id !== memoId) return { ok: false, code: "invalid_parent" };
  if (!target.parent_id) {
    return { ok: true, parentId: target.id, targetAuthor: target.author, normalized: false };
  }
  // Reply to a reply: walk up to the root (defensive against a legacy chain; stored threads are
  // already flat, so the first hop is normally the root).
  let rootId = target.parent_id;
  for (let guard = 0; guard < 8; guard += 1) {
    const parent = await storage.first<{ id: string; parent_id: string | null }>(
      "SELECT id, parent_id FROM comments WHERE id = ? AND memo_id = ?",
      [rootId, memoId],
    );
    if (!parent) break;
    if (!parent.parent_id) break;
    rootId = parent.parent_id;
  }
  return { ok: true, parentId: rootId, targetAuthor: target.author, normalized: true };
}

/** Keep who a flattened reply was for: prefix `@author` unless the text already mentions them. */
export function withReplyMention(content: string, targetAuthor: string | null): string {
  const name = (targetAuthor ?? "").trim();
  if (!name) return content;
  if (content.includes(`@${name}`)) return content;
  return `@${name} ${content}`;
}
