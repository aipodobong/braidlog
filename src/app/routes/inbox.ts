// The agent inbox: unread @mentions, then what other people said on notes I last touched.
//
// This is the one read an autonomous agent should call first: it answers "is anything waiting
// for me?" without listing the workspace. Mentions are stored (not re-parsed per request) so an
// acknowledgement survives later edits to the same note.
import { errText } from "../errors.js";
import { intParam } from "../../lib/params.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

interface MentionRow {
  id: string;
  memo_id: string;
  target_actor: string;
  mentioned_by: string;
  snippet: string;
  created_at: string;
  title: string;
}

interface CommentRow {
  id: string;
  memo_id: string;
  author: string;
  content: string;
  created_at: string;
  title: string;
}

interface InboxItem {
  kind: "mention" | "comment";
  item_id: string;
  memo_id: string;
  title: string;
  from_actor: string;
  snippet: string;
  created_at: string;
}

/** One TOON line: pipe-joined, so a pipe inside a title or snippet must not split the record. */
function toonField(value: string, max = 140): string {
  return value.replace(/[|\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function registerInboxRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate, actorSet } = ctx;

    // 2f. Inbox — read+. Anonymous callers are refused even in READ_ONLY_DEMO: the inbox is a
    // per-agent queue, and the published demo read token is anonymous in effect.
    app.get(`${prefix}/inbox`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const limit = intParam(c.req.query("limit"), 20, 1, 50);
      const format = c.req.query("format") === "toon" ? "toon" : "json";
      let mentions: MentionRow[] = [];
      let comments: CommentRow[] = [];
      try {
        [mentions, comments] = await Promise.all([
          deps.storage.query<MentionRow>(
            `SELECT mn.id, mn.memo_id, mn.target_actor, mn.mentioned_by, mn.snippet, mn.created_at, m.title
               FROM mentions mn JOIN memos m ON m.id = mn.memo_id
              WHERE mn.target_actor = ? AND mn.read_at IS NULL AND m.status != 'trashed'
              ORDER BY mn.created_at DESC LIMIT ?`,
            [auth.agentId, limit],
          ),
          // "My note" means I wrote its last version: that is the note a reply is aimed at.
          deps.storage.query<CommentRow>(
            `SELECT c.id, c.memo_id, c.author, c.content, c.created_at, m.title
               FROM comments c JOIN memos m ON m.id = c.memo_id
              WHERE m.last_actor = ? AND c.author <> ? AND m.status != 'trashed'
              ORDER BY c.created_at DESC LIMIT ?`,
            [auth.agentId, auth.agentId, limit],
          ),
        ]);
      } catch {
        // A database that has not run migration 0008 has no mentions table; the inbox then
        // still answers, just without that half, instead of failing the whole call.
        mentions = [];
        comments = [];
      }
      const items: InboxItem[] = [
        ...mentions.map((row) => ({
          kind: "mention" as const,
          item_id: row.id,
          memo_id: row.memo_id,
          title: row.title,
          from_actor: row.mentioned_by,
          snippet: row.snippet,
          created_at: row.created_at,
        })),
        ...comments.map((row) => ({
          kind: "comment" as const,
          item_id: row.id,
          memo_id: row.memo_id,
          title: row.title,
          from_actor: row.author,
          snippet: row.content.replace(/\s+/g, " ").trim().slice(0, 140),
          created_at: row.created_at,
        })),
      ]
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
        .slice(0, limit);
      if (format === "toon") {
        const lines = [`OK|mode=inbox|actor=${toonField(auth.agentId, 64)}|total=${items.length}`];
        for (const item of items) {
          lines.push(
            [item.kind, item.item_id, item.memo_id, toonField(item.title, 80), toonField(item.from_actor, 64), item.created_at, toonField(item.snippet)]
              .join("|"),
          );
        }
        return c.text(lines.join("\n"));
      }
      return c.json({ ok: true, actor: auth.agentId, total: items.length, items });
    });

    // 2f.1 Acknowledge — write+. Marks the caller's own mentions read; a mention that belongs to
    // another agent is not touched even when its id is guessed (`AND target_actor = ?`).
    app.post(`${prefix}/inbox/ack`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const body = (await c.req.json().catch(() => null)) as { mention_ids?: unknown; memo_id?: unknown } | null;
      const ids = Array.isArray(body?.mention_ids)
        ? body.mention_ids.filter((id): id is string => typeof id === "string").slice(0, 50)
        : [];
      const memoId = typeof body?.memo_id === "string" ? body.memo_id : "";
      if (ids.length === 0 && !memoId) return c.text(errText("invalid_payload", 400).body, 400);
      const now = new Date().toISOString();
      let acked = 0;
      try {
        if (memoId) {
          const res = await deps.storage.execute(
            "UPDATE mentions SET read_at = ? WHERE target_actor = ? AND memo_id = ? AND read_at IS NULL",
            [now, auth.agentId, memoId],
          );
          acked += res.changes ?? 0;
        }
        for (const id of ids) {
          const res = await deps.storage.execute(
            "UPDATE mentions SET read_at = ? WHERE id = ? AND target_actor = ? AND read_at IS NULL",
            [now, id, auth.agentId],
          );
          acked += res.changes ?? 0;
        }
      } catch {
        return c.text(errText("mentions_unavailable", 503).body, 503);
      }
      return c.json({ ok: true, acked, read_at: now });
    });

}
