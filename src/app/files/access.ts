import { readPublicShare } from "../../lib/public-share.js";
import type { StorageAdapter } from "../../storage/adapter.js";
import { embedsFileKey } from "../http/keys.js";
import { LIVE_POST_SQL } from "../notes/visibility.js";

export function fileCookieToken(header: string | undefined): string | undefined {
  for (const part of header?.split(";") ?? []) {
    const cookie = part.trim();
    if (!cookie.startsWith("sn2_file_auth=")) continue;
    try {
      return decodeURIComponent(cookie.slice("sn2_file_auth=".length));
    } catch {
      return undefined;
    }
  }
}

type Access = { kind: "public-link" | "public-blog" } | { kind: "private" | "orphan"; folders: string[] };

export async function fileAccess(storage: StorageAdapter, key: string): Promise<Access> {
  // Safe edits can add files as well as remove them. Only the served copy grants access.
  const shares = await storage.query<{ token: string }>(
    `SELECT s.token FROM public_shares s JOIN memos m ON m.id = s.memo_id
      WHERE m.status != 'trashed' AND s.suspended_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?) AND (
        instr(s.share_content, ?) OR instr(s.share_title, ?) OR
        ((s.share_content IS NULL OR m.version > s.approved_version)
          AND (instr(m.content, ?) OR instr(m.title, ?))))`,
    [new Date().toISOString(), key, key, key, key],
  );
  for (const { token } of shares) {
    const page = await readPublicShare(storage, token);
    if (page && (embedsFileKey(page.content, key) || embedsFileKey(page.title, key))) {
      return { kind: "public-link" };
    }
  }

  const now = new Date().toISOString();
  const posts = await storage.query<{ content_md: string }>(
    `SELECT content_md FROM public_posts WHERE ${LIVE_POST_SQL}
       AND EXISTS (SELECT 1 FROM memos m WHERE m.id = public_posts.memo_id AND m.status = 'normal')
       AND instr(content_md, ?) > 0`,
    [now, now, key],
  );
  if (posts.some(post => embedsFileKey(post.content_md, key))) return { kind: "public-blog" };

  const refs = await fileReferences(storage, key);
  if (!refs.length) return { kind: "orphan", folders: [] };
  // History and retained publication copies prevent deletion but grant no folder access.
  return { kind: "private", folders: refs.flatMap(ref => ref.folder === null ? [] : [ref.folder]) };
}

export async function fileReferences(storage: StorageAdapter, key: string) {
  const refs = await storage.query<{ content: string; folder: string | null }>(
    `SELECT content, CASE WHEN status != 'trashed' THEN folder END AS folder
       FROM memos WHERE instr(content, ?) > 0
     UNION ALL
     SELECT c.content, CASE WHEN m.status != 'trashed' THEN m.folder END
       FROM comments c LEFT JOIN memos m ON m.id = c.memo_id WHERE instr(c.content, ?) > 0
     UNION ALL SELECT content, NULL FROM memo_snapshots WHERE instr(content, ?) > 0
     UNION ALL SELECT share_title, NULL FROM public_shares WHERE instr(share_title, ?) > 0
     UNION ALL SELECT share_content, NULL FROM public_shares WHERE instr(share_content, ?) > 0
     UNION ALL SELECT content_md, NULL FROM public_posts WHERE instr(content_md, ?) > 0`,
    [key, key, key, key, key, key],
  );
  return refs.filter(ref => embedsFileKey(ref.content, key));
}
