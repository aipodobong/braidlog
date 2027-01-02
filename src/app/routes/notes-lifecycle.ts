import { canPublishBlog } from "../auth-policy.js";
import { prepareLifecycle } from "../notes/lifecycle.js";
import { indexedHeadings } from "../notes/incremental.js";
import { blogTransition } from "../../lib/blog-lifecycle.js";
import { FILE_REF_RE } from "../constants.js";
import { errText } from "../errors.js";
import { noteWebUrl } from "../http/note-url.js";
import { fileReferences } from "../files/access.js";
import { sharePiiCount } from "../../lib/public-share.js";
import { extractSummaryL0, extractTitle, stripFrontmatter } from "../../lib/note-utils.js";
import { carriesScope, checkNoteWrite, clearMentions } from "../notes/guardrails.js";
import { createWriteTimer } from "../notes/after-write.js";
import { raceConflictResponse, scheduleNoteTail } from "../notes/commit.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, MemoRow } from "../types.js";
import { guardResponse, resolveMemoId } from "./notes.js";

export function registerNoteDeleteRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, computeTags, authenticate, emitChange } = ctx;

    // 7. Soft Delete (hard=true allowed only for owner/admin) & Restore
    app.delete(`${prefix}/pages/:id`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const id = (await resolveMemoId(deps.storage, c.req.param("id"))).id;
      if (c.req.query("hard") === "true") {
        if (auth.role !== "admin") {
          return c.text(errText("hard_delete_forbidden", 403).body, 403);
        }
        const exists = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ?", [id]);
        if (!exists) return c.text(errText("page_not_found", 404).body, 404);
        // A purge is the most irreversible write there is, so the folder promise binds here too:
        // an admin key issued for `allowed` must not destroy a note in `secret` (QA muse P1). The
        // lock is not consulted — a purge is the owner's own decision, made with an admin key.
        const purgeGuard = guardResponse(c, checkNoteWrite(auth, exists));
        if (purgeGuard) return purgeGuard;
        // M4: remember which attachments this note pointed at before its body is gone.
        const fileKeys = new Set<string>();
        for (const m of exists.content.matchAll(FILE_REF_RE)) fileKeys.add(m[1]);
        await deps.storage.batch([
          { sql: "DELETE FROM memo_snapshots WHERE memo_id = ?", params: [id] },
          { sql: "DELETE FROM derived_failures WHERE memo_id = ?", params: [id] },
          { sql: "DELETE FROM comments WHERE memo_id = ?", params: [id] },
          { sql: "DELETE FROM edges WHERE memo_id = ? OR src_id = ? OR dst_id = ?", params: [id, id, id] },
          // A purged note must not keep a public share link alive or stay a wikilink target.
          { sql: "DELETE FROM public_shares WHERE memo_id = ?", params: [id] },
          { sql: "DELETE FROM mentions WHERE memo_id = ?", params: [id] },
          { sql: "DELETE FROM wikilink_refs WHERE src_id = ?", params: [id] },
          ...await blogTransition(deps.storage, id, "purge"),
          { sql: "DELETE FROM memos WHERE id = ?", params: [id] },
        ]);
        if (deps.vector) await deps.vector.delete(id).catch(() => {});
        // Only purge blobs no other note still references (trashed notes count: they can come back).
        let filesDeleted = 0;
        if (deps.blob && fileKeys.size > 0) {
          for (const key of fileKeys) {
            if ((await fileReferences(deps.storage, key)).length) continue;
            try {
              await deps.blob.delete(key);
              filesDeleted++;
            } catch {
              // a missing blob must not fail the purge
            }
          }
        }
        await emitChange(c, "note.purged", { id, title: exists.title, version: exists.version }, auth.agentId, {
          files_deleted: filesDeleted,
        });
        return c.json({ ok: true, id, status: "purged", files_deleted: filesDeleted });      }
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]);
      if (!row) return c.text(errText("page_not_found", 404).body, 404);
      // Trashing is a write like any other: a locked note stays where it is, and an agent may
      // only remove notes inside the folders its token was issued for.
      const guarded = guardResponse(c, checkNoteWrite(auth, row));
      if (guarded) return guarded;
      const plan = await prepareLifecycle(ctx, c, auth, row, "delete", "trash");
      const result = await plan.finish(await deps.storage.batch(plan.statements));
      if (!result) return raceConflictResponse(c, deps, actorSet, id, row.version);
      await clearMentions(deps, "note", id);
      return c.json({ ok: true, id, status: "trashed", version: result.version, deleted_at: result.now });
    });

    app.post(`${prefix}/pages/:id/restore`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const id = (await resolveMemoId(deps.storage, c.req.param("id"))).id;
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status = 'trashed'", [id]);
      if (!row) return c.text(errText("trashed_page_not_found", 404).body, 404);
      const body = await c.req.json<unknown>().catch(() => null);
      const options = body && typeof body === "object" ? body as Record<string, unknown> : {};
      const { republish_link: link = false, republish_blog: blog = false } = options;
      if (typeof link !== "boolean" || typeof blog !== "boolean") return c.text("ERR|invalid_republish", 400);
      if (blog && !canPublishBlog(auth)) return c.text(errText("public_blog_forbidden", 403).body, 403);
      // Restoring is a write like trashing: the same lock and folder scope decide it, so a scoped
      // token cannot pull a note out of the trash outside its folders (QA muse P2).
      const restoreGuard = guardResponse(c, checkNoteWrite(auth, row));
      if (restoreGuard) return restoreGuard;

      if (link && carriesScope(auth)) return c.text("ERR|folder_scope_denied", 403);
      if ((link || blog) && sharePiiCount(row)) return c.text("ERR|pii_detected", 400);

      const plan = await prepareLifecycle(ctx, c, auth, row, "restore", "restore", { link, blog });
      const result = await plan.finish(await deps.storage.batch(plan.statements));
      if (!result) return raceConflictResponse(c, deps, actorSet, id, row.version);
      const { now, ...fields } = result;
      return c.json({ ok: true, id, status: "normal", ...fields, updated_at: now, url: noteWebUrl(id) });
    });

    // 8. Reindex (skip snapshot when unchanged)
    app.post(`${prefix}/pages/:id/reindex`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const id = (await resolveMemoId(deps.storage, c.req.param("id"))).id;
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status = 'normal'", [id]);
      if (!row) return c.text(errText("page_not_found", 404).body, 404);
      // Reindex rewrites title/summary/headings/tags and bumps `version`, so it is a write: a
      // locked note stays and an agent may only reindex inside its folders (QA keyring P2).
      const reindexGuard = guardResponse(c, checkNoteWrite(c.get("auth"), row));
      if (reindexGuard) return reindexGuard;

      const clean = stripFrontmatter(row.content);
      const nextTitle = extractTitle(clean);
      const nextL0 = extractSummaryL0(clean);
      const nextHeadings = JSON.stringify(indexedHeadings(clean));
      const nextTags = computeTags(row.tags_json, row.content, clean);

      if (nextTitle === row.title && nextL0 === row.summary_l0 && nextHeadings === row.headings_json && JSON.stringify(nextTags) === row.tags_json) {
        const pending = await deps.storage.first(
          "SELECT 1 FROM derived_failures WHERE memo_id = ? AND resolved_at IS NULL LIMIT 1", [id],
        );
        if (pending) await scheduleNoteTail(null, ctx, "reindex", createWriteTimer(), row, true);
        return c.json({ ok: true, id, version: row.version, unchanged: 1 });
      }
      const plan = await prepareLifecycle(ctx, c, c.get("auth"), row, "organize", "reindex", {
        tags: nextTags, index: { title: nextTitle, summary: nextL0, headings: nextHeadings },
      });
      const result = await plan.finish(await deps.storage.batch(plan.statements));
      if (!result) return raceConflictResponse(c, deps, actorSet, id, row.version);
      await scheduleNoteTail(null, ctx, "reindex", createWriteTimer(), {
        ...row, title: nextTitle, version: result.version,
      }, true, clean, row.content);
      return c.json({ ok: true, id, version: result.version, unchanged: 0 });
    });

}

export function registerNoteLockRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate, emitChange } = ctx;

    // 9. Freeze / thaw a confirmed note.
    // A lock is a person's decision about their own text, so only a signed-in person (or an
    // admin token) may set it. An agent that could unlock itself would make the guard decoration.
    for (const action of ["lock", "unlock"] as const) {
      app.post(`${prefix}/pages/:id/${action}`, async (c) => {
        const authErr = await authenticate(c, true);
        if (authErr) return authErr;
        const auth = c.get("auth");
        if (auth.kind !== "human" && auth.role !== "admin") {
          return c.json(
            {
              ok: false,
              error: "ERR|human_only_action",
              next_action: "Ask a person (or an admin token) to lock or unlock this note.",
            },
            403,
          );
        }
        const id = (await resolveMemoId(deps.storage, c.req.param("id"))).id;
        const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]);
        if (!row) return c.text(errText("page_not_found", 404).body, 404);
        const now = new Date().toISOString();
        // The lock is metadata about the note, not a revision of it: `version` and `updated_at`
        // stay put so every editor holding the note keeps a valid ETag after a freeze.
        if (action === "lock") {
          await deps.storage.execute("UPDATE memos SET locked = 1, locked_by = ?, locked_at = ? WHERE id = ?", [auth.agentId, now, id]);
          await emitChange(c, "note.locked", { id, title: row.title, version: row.version }, auth.agentId, {});
          return c.json({ ok: true, id, locked: true, locked_by: auth.agentId, locked_at: now });
        }
        await deps.storage.execute("UPDATE memos SET locked = 0, locked_by = NULL, locked_at = NULL WHERE id = ?", [id]);
        await emitChange(c, "note.unlocked", { id, title: row.title, version: row.version }, auth.agentId, {});
        return c.json({ ok: true, id, locked: false, locked_by: null, locked_at: null });
      });
    }

}
