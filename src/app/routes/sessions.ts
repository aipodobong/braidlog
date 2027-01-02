import { MAX_INGEST_BYTES } from "../constants.js";
import type { AppContext } from "../context.js";
import { readJsonBody } from "../http/body.js";
import { createWriteTimer } from "../notes/after-write.js";
import { commitNoteContent } from "../notes/commit.js";
import { checkNoteWrite } from "../notes/guardrails.js";
import type { ApiPrefix, App, MemoRow } from "../types.js";

type Change = MemoRow & {
  memo_id: string; pre_version: number; last_version: number; edits: number;
  actor: string; other_actor: string; at: string; reason: string;
};

export function registerSessionRoutes(app: App, prefix: ApiPrefix, ctx: AppContext) {
  const { storage } = ctx.deps;
  for (const action of ["changes", "undo"] as const) {
    const undo = action === "undo";
    app.on(undo ? "POST" : "GET", `${prefix}/sessions/:session_id/${action}`, async c => {
      const denied = await ctx.authenticate(c, undo);
      if (denied) return denied;
      const auth = c.get("auth");
      const session_id = c.req.param("session_id");
      const dry_run = c.req.query("dry_run") === "1";
      let selected: Set<string> | undefined;
      if (undo) {
        // The body is optional: an empty POST (Content-Length: 0) means "undo the whole session".
        const { value, tooLarge } = await readJsonBody(c, MAX_INGEST_BYTES);
        if (tooLarge) return c.text("ERR|payload_too_large", 413);
        if (value !== null && value !== undefined) {
          if (typeof value !== "object" || Array.isArray(value) ||
              Object.keys(value).some(key => key !== "memo_ids")) return c.text("ERR|invalid_payload", 400);
          if ("memo_ids" in value) {
            if (!Array.isArray(value.memo_ids) || !value.memo_ids.every(id => typeof id === "string" && id.trim())) {
              return c.text("ERR|invalid_memo_ids", 400);
            }
            selected = new Set(value.memo_ids);
          }
        }
      }

      const changes = await storage.query<Change>(
        `WITH edits AS (
           SELECT memo_id, MIN(version) pre_version, MAX(version) last_version, COUNT(*) edits,
                  MIN(actor) actor, MAX(actor) other_actor, MIN(created_at) at
           FROM memo_snapshots WHERE session_id = ? GROUP BY memo_id
         )
         SELECT e.*, s.reason, m.id, m.title, m.version, m.status, m.folder, m.locked
         FROM edits e JOIN memo_snapshots s ON s.memo_id = e.memo_id AND s.version = e.pre_version
         LEFT JOIN memos m ON m.id = e.memo_id ORDER BY e.at, e.memo_id`, [session_id],
      );
      if (!changes.length) return c.text("ERR|session_not_found", 404);
      // Caller-supplied identifiers can collide across actors. Never grant access from the first row alone.
      if (undo && auth.kind !== "human" && changes.some(row => row.actor !== auth.agentId || row.other_actor !== auth.agentId)) {
        return c.text("ERR|session_forbidden", 403);
      }
      const undoId = crypto.randomUUID();
      const items = [];
      let restored = 0;
      for (const row of changes) {
        const { memo_id, title, pre_version, version: current_version, reason, at } = row;
        if (selected && !selected.has(memo_id)) continue;
        // A gap means another session edited this note between two of our writes.
        let error = !row.id ? "ERR|page_not_found" : row.status === "trashed" ? "ERR|trashed" :
          row.locked ? "ERR|locked" : checkNoteWrite(auth, row)?.body;
        if (!error && (current_version !== row.last_version + 1 || current_version - pre_version !== row.edits)) {
          error = "ERR|version_conflict";
        }
        if (!undo) {
          items.push({ memo_id, title, pre_version, current_version, restorable: !error, reason, at, error });
          continue;
        }
        if (!error && !dry_run) {
          const note = await storage.first<MemoRow & { before_content: string }>(
            `SELECT m.*, s.content before_content FROM memos m JOIN memo_snapshots s ON s.memo_id = m.id
             WHERE m.id = ? AND s.version = ? AND s.session_id = ?`, [memo_id, pre_version, session_id],
          );
          if (!note || note.version !== current_version) error = "ERR|version_conflict";
          else if (note.locked) error = "ERR|locked";
          else {
            const result = await commitNoteContent({
              c, ctx, row: note, auth: { ...auth, writeSessionId: undoId }, expectedVersion: current_version,
              nextContent: note.before_content, reason: "undo", route: "sessions.undo", via: "undo",
              editReason: null, timer: createWriteTimer(),
            });
            if (!result.ok) error = result.code === "guard" ? result.guard.body :
              result.code === "conflict" ? "ERR|version_conflict" : `ERR|${result.code}`;
          }
        }
        if (!error && !dry_run) restored++;
        items.push({ memo_id, ok: !error, from_version: current_version,
          ...(error ? { error, current_version } : { to_version: current_version + 1 }) });
      }
      if (!undo) return c.json({ ok: true, session_id, actor: changes[0].actor, created_at: changes[0].at, items });
      return c.json({ ok: true, session_id, dry_run, restored, skipped: items.filter(item => item.error).length,
        ...(restored && { undo_session_id: undoId }), items });
    });
  }
}
