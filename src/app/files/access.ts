import { ensureFileReferences } from "./references.js";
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

type Reference = { content: string; title?: string; folder: string | null; live?: number };

// The key lookup drives each primary-key probe. Only the current memo grants
// folder scope. Historical copies and comments still protect against deletion.
async function candidates(storage: StorageAdapter, key: string) {
  await ensureFileReferences(storage);
  return storage.query<{ source_type: string; source_id: string }>(
    "SELECT source_type, source_id FROM file_references WHERE file_key = ?", [key]);
}

type Candidates = Awaited<ReturnType<typeof candidates>>;

async function verified(storage: StorageAdapter, key: string, refs: Candidates) {
  const now = new Date().toISOString();
  const sources = {
    memo: "SELECT content, title, CASE WHEN status != 'trashed' THEN folder END AS folder FROM memos WHERE id",
    comment: "SELECT content, NULL AS folder FROM comments WHERE id",
    snapshot: "SELECT content, NULL AS folder FROM memo_snapshots WHERE id",
    share_title: "SELECT share_title AS content, NULL AS folder FROM public_shares WHERE memo_id",
    share_copy: "SELECT share_content AS content, NULL AS folder FROM public_shares WHERE memo_id",
    post: `SELECT content_md AS content, NULL AS folder, (${LIVE_POST_SQL}
      AND EXISTS (SELECT 1 FROM memos m WHERE m.id = public_posts.memo_id AND m.status = 'normal')) AS live
      FROM public_posts WHERE id`,
  };
  const found: Reference[] = [];
  for (const [kind, sql] of Object.entries(sources)) {
    const ids = refs.filter(r => r.source_type === kind).map(r => r.source_id);
    for (let i = 0; i < ids.length; i += 90) {
      const chunk = ids.slice(i, i + 90);
      const rows = await storage.query<Reference>(sql + ` IN (${chunk.map(() => "?").join(",")})`,
        [...(kind === "post" ? [now, now] : []), ...chunk]);
      for (const row of rows) {
        if (embedsFileKey(row.content ?? "", key) || embedsFileKey(row.title ?? "", key)) found.push(row);
      }
    }
  }
  return found;
}

export async function fileAccess(storage: StorageAdapter, key: string): Promise<Access> {
  const refs = await candidates(storage, key);
  const ids = [...new Set(refs.filter(r => ["memo", "share_copy", "share_title"].includes(r.source_type))
    .map(r => r.source_id))];
  // Safe edits can add files as well as remove them. Only the served copy grants access.
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const shares = await storage.query<{ token: string }>(
      `SELECT token FROM public_shares WHERE memo_id IN (${chunk.map(() => "?").join(",")})
       AND suspended_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
      [...chunk, new Date().toISOString()]);
    for (const { token } of shares) {
      const page = await readPublicShare(storage, token);
      if (page && (embedsFileKey(page.content, key) || embedsFileKey(page.title, key))) return { kind: "public-link" };
    }
  }
  const rows = await verified(storage, key, refs);
  if (rows.some(row => row.live)) return { kind: "public-blog" };
  if (!rows.length) return { kind: "orphan", folders: [] };
  return { kind: "private", folders: rows.flatMap(ref => ref.folder === null ? [] : [ref.folder]) };
}

export async function fileReferences(storage: StorageAdapter, key: string) {
  return verified(storage, key, await candidates(storage, key));
}
