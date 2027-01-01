import type { StorageAdapter } from "../storage/adapter.js";
import { scanPublicPii } from "./public-blog.js";

export interface ShareMemo {
  id: string;
  title: string;
  content: string;
  tags_json: string;
  version: number;
  status: string;
}

function parseTags(json: string): string[] {
  try {
    const tags: unknown = JSON.parse(json);
    if (Array.isArray(tags)) return tags.filter((tag): tag is string => typeof tag === "string");
  } catch {
    // Malformed tag lists have always been omitted from public reads.
  }
  return [];
}

export function sharePiiCount(memo: ShareMemo): number {
  return scanPublicPii([memo.title, memo.content, ...parseTags(memo.tags_json)].join("\n")).matches.length;
}

type ShareRow = ShareMemo & {
  created_at: string;
  updated_at: string;
  share_title: string | null;
  share_content: string | null;
  share_tags_json: string | null;
  approved_version: number | null;
  expires_at: string | null;
};

export async function readPublicShare(storage: StorageAdapter, token: string, now = Date.now()) {
  const row = await storage.first<ShareRow>(
    `SELECT m.id, m.title, m.content, m.tags_json, m.version, m.status, m.created_at, m.updated_at,
            s.share_title, s.share_content, s.share_tags_json, s.approved_version, s.expires_at, s.suspended_at
       FROM public_shares s JOIN memos m ON m.id = s.memo_id
      WHERE s.token = ? AND m.status != 'trashed'
        AND s.suspended_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?)`,
    [token, new Date(now).toISOString()],
  ).catch(() => null);
  if (!row) return null;

  const { id, created_at, updated_at, approved_version, share_title, share_content, share_tags_json } = row;
  const legacy = approved_version === null && share_title === null && share_content === null && share_tags_json === null;
  // A link that cannot be served (unscreened PII, or a half-written approval) is taken out of the
  // live set everywhere: the list, the detail and the share panel read `suspended_at`, so one
  // quarantined column keeps them from calling a dead link public. The owner re-approves through
  // POST /share once the body is clean.
  const quarantine = () =>
    storage.execute(
      `UPDATE public_shares SET suspended_at = COALESCE(suspended_at, ?), updated_at = ?
       WHERE token = ? AND suspended_at IS NULL`,
      [new Date(now).toISOString(), new Date(now).toISOString(), token],
    ).catch(() => {});
  if (legacy) {
    if (sharePiiCount(row)) {
      await quarantine();
      return null;
    }
    // A failed backfill must not break a clean, existing public URL.
    await storage.execute(
      `UPDATE public_shares SET share_title=?, share_content=?, share_tags_json=?, approved_version=?, updated_at=?
       WHERE token=? AND approved_version IS NULL AND share_content IS NULL
         AND share_title IS NULL AND share_tags_json IS NULL AND suspended_at IS NULL`,
      [row.title, row.content, row.tags_json, row.version, new Date(now).toISOString(), token],
    ).catch(() => {});
  } else {
    if (approved_version === null || share_title === null || share_content === null || share_tags_json === null) {
      await quarantine();
      return null;
    }
    if (row.version <= approved_version || sharePiiCount(row)) {
      return { id, created_at, updated_at, title: share_title, content: share_content, tags: parseTags(share_tags_json) };
    }
  }
  return { id, created_at, updated_at, title: row.title, content: row.content, tags: parseTags(row.tags_json) };
}
