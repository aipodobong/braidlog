import { noteVisibility, visibilityPosts } from "../notes/visibility.js";
import { readPublicShare, sharePiiCount, type ShareMemo } from "../../lib/public-share.js";
// Comments and public sharing of a single note.
import { MAX_COMMENT_BYTES } from "../constants.js";
import { errText, errWithHint, receivedFields } from "../errors.js";
import { noteWebUrl } from "../http/note-url.js";
import { randomHex } from "../http/keys.js";
import { intParamClamped, isoSinceParam } from "../../lib/params.js";
import { classifyActor } from "../../lib/note-utils.js";
import { carriesScope, checkNoteScope, clearMentions, knownMentionActors, syncMentions, unknownMentionWarnings } from "../notes/guardrails.js";
import { resolveCommentParent, withReplyMention } from "../notes/comment-thread.js";
import { resolveMemoId } from "./notes.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

type ShareLink = {
  token: string;
  created_at: string;
  expires_at: string | null;
  suspended_at: string | null;
  legacy: number;
  incomplete: number;
};
const DAY_MS = 86_400_000;

// Omitted preserves the existing deadline, explicit null removes it.
function parseExpiry(body: unknown, now: number): string | null | undefined | false {
  if (!body || typeof body !== "object") return undefined;
  if ("expires_in_days" in body) {
    const days = body.expires_in_days;
    if ("expires_at" in body || typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 365) return false;
    return new Date(now + days * DAY_MS).toISOString();
  }
  if (!("expires_at" in body)) return undefined;
  const at = body.expires_at;
  if (at === null) return null;
  if (typeof at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(at)) return false;
  const time = Date.parse(at);
  if (!Number.isFinite(time) || time <= now || time > now + 366 * DAY_MS) return false;
  // Date.parse normalizes some impossible dates (e.g. February 30).
  const date = at.slice(0, 10);
  if (new Date(date).toISOString().slice(0, 10) !== date) return false;
  return new Date(time).toISOString();
}

function linkState(row: ShareLink | null, mayReadToken: boolean, now = Date.now(), memo?: ShareMemo | null) {
  const expires_at = row?.expires_at ?? null;
  const expired = expires_at !== null && expires_at <= new Date(now).toISOString();
  const suspended = !!row && (row.suspended_at !== null || memo?.status === "trashed");
  const needs_reapproval = !!row?.incomplete;
  const withheld = !!row?.legacy && !!memo && sharePiiCount(memo) > 0;
  const shared = !!row && !expired && !suspended && !withheld && (!needs_reapproval || !!row.legacy);
  return {
    suspended, needs_reapproval, withheld, shared, share_state: shared ? "public" : "private", expires_at, expired,
    ...(row && shared && mayReadToken ? { token: row.token, path: `/p/${row.token}`, created_at: row.created_at } : {}),
  };
}

export function registerCommentShareRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, ensureExtraTables, authenticate, emitChange } = ctx;
  const lookupShare = (id: string) => deps.storage.first<ShareLink>(
    `SELECT token, created_at, expires_at, suspended_at,
       (approved_version IS NULL AND share_title IS NULL AND share_content IS NULL AND share_tags_json IS NULL) AS legacy,
       (approved_version IS NULL OR share_title IS NULL OR share_content IS NULL OR share_tags_json IS NULL) AS incomplete
     FROM public_shares WHERE memo_id = ?`, [id],
  );

    // 2e. Comments — read+ to list, write+ to post (the author is always the token identity).
    app.get(`${prefix}/pages/:id/comments`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const id = (await resolveMemoId(deps.storage, c.req.param("id"))).id;
      const memo = await deps.storage.first<{ id: string; status: string }>("SELECT id, status FROM memos WHERE id = ?", [id]);
      if (!memo) return c.text(errText("page_not_found", 404).body, 404);
      // A trashed note has no readable discussion, and saying so with 200/empty keeps a refresh on
      // a deleted note's address to ONE 404 (the body read that sends the reader back to the list)
      // instead of two. Nothing leaks: the body read already distinguishes `page_trashed` from
      // `page_not_found`, so a reader can tell the note exists either way.
      if (memo.status === "trashed") return c.json({ ok: true, id, total: 0, items: [], trashed: true });
      // Incremental comment reads: `?since=<iso>` or `?since=<created_at>|<id>` returns only what
      // was written after that point (the pair is same-millisecond safe, like /changes);
      // `?limit=` bounds one page; `?view=summary` cuts each comment to its first 200 characters.
      const limitInfo = intParamClamped(c.req.query("limit"), 500, 1, 500);
      const limit = limitInfo.value;
      const limitClamped = limitInfo.clamped ? { limit_clamped: true } : {};
      const sinceRaw = (c.req.query("since") ?? "").trim();
      const sincePair = (() => {
        if (!sinceRaw) return null;
        const at = sinceRaw.indexOf("|");
        if (at <= 0) return null;
        const createdAt = sinceRaw.slice(0, at).trim();
        const commentId = sinceRaw.slice(at + 1).trim();
        if (!createdAt || !commentId || Number.isNaN(Date.parse(createdAt))) return null;
        return { createdAt, id: commentId };
      })();
      const sinceIso = sinceRaw && !sincePair ? isoSinceParam(sinceRaw) : "";
      const where = sincePair ? "memo_id = ? AND (created_at, id) > (?, ?)" : sinceIso ? "memo_id = ? AND created_at > ?" : "memo_id = ?";
      const params: Array<string | number> = sincePair
        ? [id, sincePair.createdAt, sincePair.id, limit + 1]
        : sinceIso
          ? [id, sinceIso, limit + 1]
          : [id, limit + 1];
      // `lean` is accepted as the same thing as `summary` (200 chars): a caller that says it wants
      // a lean answer must not get the full 30 KB comment back because the word was different.
      const viewParam = (c.req.query("view") ?? "").trim().toLowerCase();
      const view = viewParam === "summary" || viewParam === "lean" ? "summary" : "full";
      // SQLite counts code points. Retain slice below for the legacy UTF-16 limit.
      const fetched = await deps.storage.query<{
        id: string;
        content: string;
        author: string;
        created_at: string;
        updated_at: string;
        parent_id: string | null;
        parent_author: string | null;
      }>(
        `SELECT id, ${view === "summary" ? "substr(content,1,200) AS content" : "content"}, author, created_at, updated_at, parent_id,
                (SELECT p.author FROM comments p WHERE p.id = comments.parent_id) AS parent_author
           FROM comments WHERE ${where} ORDER BY created_at ASC, id ASC LIMIT ?`,
        params,
      );
      const hasMore = fetched.length > limit;
      const page = hasMore ? fetched.slice(0, limit) : fetched;
      const humans = await actorSet();
      const last = page[page.length - 1];
      return c.json({
        ok: true,
        id,
        total: page.length,
        view,
        has_more: hasMore,
        ...(hasMore || sinceRaw ? { next_cursor: last ? `${last.created_at}|${last.id}` : null } : {}),
        ...limitClamped,
        items: page.map((row) => ({
          ...row,
          parent_id: row.parent_id ?? null,
          parent_author: row.parent_author ?? null,
          ...(view === "summary" ? { content: row.content.slice(0, 200) } : {}),
          actor_kind: classifyActor(row.author, humans),
        })),
      });
    });

    // 2e.0 One comment by id (read+): the direct address for a comment id an inbox item or a
    // notification names, without listing the whole discussion to find it.
    app.get(`${prefix}/comments/:cid`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const cid = c.req.param("cid");
      const row = await deps.storage.first<{
        id: string;
        memo_id: string;
        content: string;
        author: string;
        created_at: string;
        updated_at: string;
        parent_id: string | null;
        parent_author: string | null;
        memo_status: string;
      }>(
        `SELECT c.id, c.memo_id, c.content, c.author, c.created_at, c.updated_at, c.parent_id,
                (SELECT p.author FROM comments p WHERE p.id = c.parent_id) AS parent_author,
                m.status AS memo_status
           FROM comments c JOIN memos m ON m.id = c.memo_id
          WHERE c.id = ?`,
        [cid],
      );
      if (!row || row.memo_status === "trashed") return c.text(errText("comment_not_found", 404).body, 404);
      const humans = await actorSet();
      const viewParam = (c.req.query("view") ?? "").trim().toLowerCase();
      const view = viewParam === "summary" || viewParam === "lean" ? "summary" : "full";
      return c.json({
        ok: true,
        id: row.id,
        memo_id: row.memo_id,
        ...(view === "summary" ? { view } : {}),
        comment: {
          id: row.id,
          memo_id: row.memo_id,
          content: view === "summary" ? row.content.slice(0, 200) : row.content,
          author: row.author,
          actor_kind: classifyActor(row.author, humans),
          parent_id: row.parent_id ?? null,
          parent_author: row.parent_author ?? null,
          created_at: row.created_at,
          updated_at: row.updated_at,
        },
      });
    });

    app.post(`${prefix}/pages/:id/comments`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const id = (await resolveMemoId(deps.storage, c.req.param("id"))).id;
      const memo = await deps.storage.first<{ id: string; folder: string | null }>(
        "SELECT id, folder FROM memos WHERE id = ? AND status != 'trashed'",
        [id],
      );
      if (!memo) return c.text(errText("page_not_found", 404).body, 404);
      // A comment leaves a mark on the note's discussion and can @mention an inbox, so the
      // folder promise binds here too — a token issued for `work` cannot comment in `secret`
      // (QA keyring P1). The lock and comment_only rules stay out of this: a comment is exactly
      // how an agent asks a human about a locked note.
      const scopeErr = checkNoteScope(auth, memo.folder);
      if (scopeErr) return c.json(scopeErr.json ?? { ok: false, error: scopeErr.body }, scopeErr.status);
      const body = (await c.req.json().catch(() => null)) as {
        content?: unknown;
        author?: unknown;
        created_at?: unknown;
        parent_id?: unknown;
      } | null;
      if (typeof body?.content !== "string") {
        return errWithHint(
          c,
          "empty_content",
          400,
          "Required field 'content' (non-empty string) is missing — a comment body is { content }, not { body }.",
          { field: "content", received_fields: receivedFields(body), allowed_fields: ["content", "parent_id"] },
        );
      }
      if (!body.content.trim()) {
        return c.text(errText("empty_content", 400).body, 400);
      }
      // One-level replies: optional parent_id must name a comment on this same note. A reply to
      // a reply is flattened to the thread root, with the targeted author kept as @mention.
      const parent = await resolveCommentParent(deps.storage, id, body.parent_id);
      if (!parent.ok) return c.text(errText(parent.code, 400).body, 400);
      const content = body.content.trim();
      const finalContent = parent.normalized ? withReplyMention(content, parent.targetAuthor) : content;
      if (new TextEncoder().encode(finalContent).byteLength > MAX_COMMENT_BYTES) {
        return c.text(errText("comment_too_large", 400).body, 400);
      }
      // Provenance override exists for one caller only: an admin migrating history needs the
      // original author and time. Everyone else authors as themselves, now.
      let author = auth.agentId;
      let createdAt = new Date().toISOString();
      if (auth.role === "admin") {
        if (typeof body?.author === "string" && body.author.trim()) {
          author = body.author.trim().slice(0, 64);
        }
        if (typeof body?.created_at === "string") {
          const parsed = Date.parse(body.created_at);
          if (Number.isFinite(parsed)) createdAt = new Date(parsed).toISOString();
        }
      }
      const humans = await actorSet();
      const parentAuthor = parent.parentId
        ? ((await deps.storage.first<{ author: string }>("SELECT author FROM comments WHERE id = ?", [parent.parentId]))?.author ?? null)
        : null;
      const comment = {
        id: crypto.randomUUID(),
        content: finalContent,
        author,
        actor_kind: classifyActor(author, humans),
        parent_id: parent.parentId,
        parent_author: parentAuthor,
        created_at: createdAt,
      };
      await deps.storage.execute(
        "INSERT INTO comments (id, memo_id, content, author, created_at, updated_at, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [comment.id, id, comment.content, comment.author, comment.created_at, comment.created_at, comment.parent_id],
      );
      // A comment is where an agent asks a human to change a locked note, so its mentions must
      // reach the inbox even though the note body never changes.
      const knownActors = await knownMentionActors(deps, humans);
      await syncMentions(deps, { memoId: id, sourceType: "comment", sourceId: comment.id, content: comment.content, mentionedBy: comment.author, knownActors });
      const mentionWarnings = unknownMentionWarnings(comment.content, knownActors);
      await emitChange(c, "comment.created", { id, version: null }, comment.author, { comment_id: comment.id });
      // The response now carries the author's kind, so the client paints 👤/🤖 on the comment it
      // just posted without re-reading the whole discussion to learn it. An @handle that matches
      // no actor rides back as a non-blocking `warnings` entry.
      return c.json(
        {
          ok: true,
          id,
          comment,
          actor_kind: comment.actor_kind,
          url: noteWebUrl(id, { comments: true }),
          ...(mentionWarnings.length ? { warnings: mentionWarnings } : {}),
        },
        201,
      );
    });

    // 2e.1b Edit a comment — the author, or the workspace owner (admin).
    //
    // A discussion is part of the record, so an edit never overwrites silently: `updated_at`
    // moves and the client keeps showing the original `created_at`. Mentions are re-synced from
    // the new text, exactly as they are for a posted comment, because an edit can add or drop
    // one. A comment on a trashed note is gone with the note (404).
    app.patch(`${prefix}/comments/:cid`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const cid = c.req.param("cid");
      const row = await deps.storage.first<{
        id: string;
        memo_id: string;
        author: string;
        created_at: string;
        updated_at: string;
        memo_status: string;
        memo_folder: string | null;
      }>(
        `SELECT c.id, c.memo_id, c.author, c.created_at, c.updated_at, m.status AS memo_status, m.folder AS memo_folder
           FROM comments c JOIN memos m ON m.id = c.memo_id
          WHERE c.id = ?`,
        [cid],
      );
      if (!row || row.memo_status === "trashed") return c.text(errText("comment_not_found", 404).body, 404);
      // The folder promise binds here too (same as delete); a scoped token cannot edit comments
      // on notes outside its folders.
      const scopeErr = checkNoteScope(auth, row.memo_folder);
      if (scopeErr) return c.json(scopeErr.json ?? { ok: false, error: scopeErr.body }, scopeErr.status);
      // An agent may edit its own words; only an admin may edit someone else's.
      if (row.author !== auth.agentId && auth.role !== "admin") {
        return c.text(errText("comment_forbidden", 403).body, 403);
      }
      const body = (await c.req.json().catch(() => null)) as { content?: unknown; expected_updated_at?: unknown } | null;
      if (typeof body?.content !== "string" || !body.content.trim()) {
        return c.text(errText("empty_content", 400).body, 400);
      }
      const content = body.content.trim();
      if (new TextEncoder().encode(content).byteLength > MAX_COMMENT_BYTES) {
        return c.text(errText("comment_too_large", 400).body, 400);
      }
      if (body.expected_updated_at !== undefined && body.expected_updated_at !== row.updated_at) {
        return c.json({ ok: false, error: "ERR|version_conflict" }, 409);
      }
      const updatedAt = new Date(Math.max(Date.now(), Date.parse(row.updated_at) + 1 || 0)).toISOString();
      const edit = await deps.storage.execute(
        "UPDATE comments SET content = ?, updated_at = ? WHERE id = ? AND updated_at = ?", [content, updatedAt, cid, row.updated_at],
      );
      if (edit.changes !== 1) return c.json({ ok: false, error: "ERR|version_conflict" }, 409);
      const humans = await actorSet();
      const knownActors = await knownMentionActors(deps, humans);
      await syncMentions(deps, {
        memoId: row.memo_id,
        sourceType: "comment",
        sourceId: cid,
        content,
        mentionedBy: auth.agentId,
        knownActors,
      });
      const mentionWarnings = unknownMentionWarnings(content, knownActors);
      await emitChange(c, "comment.updated", { id: row.memo_id, version: null }, auth.agentId, { comment_id: cid });
      return c.json({
        ok: true,
        id: cid,
        url: noteWebUrl(row.memo_id, { comments: true }),
        comment: {
          id: cid,
          content,
          author: row.author,
          actor_kind: classifyActor(row.author, humans),
          created_at: row.created_at,
          updated_at: updatedAt,
        },
        ...(mentionWarnings.length ? { warnings: mentionWarnings } : {}),
      });
    });

    // 2e.1c Delete a comment — the author, or the workspace owner (admin).
    //
    // The row goes, and so do the inbox entries it created: a deleted comment must not keep
    // pinging an agent about a sentence nobody can read any more. The note itself is untouched
    // (its version does not move), so a reader holding the note keeps a clean 200.
    app.delete(`${prefix}/comments/:cid`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const cid = c.req.param("cid");
      const row = await deps.storage.first<{ id: string; memo_id: string; author: string; updated_at: string; memo_status: string; memo_folder: string | null }>(
        `SELECT c.id, c.memo_id, c.author, c.updated_at, m.status AS memo_status, m.folder AS memo_folder
           FROM comments c JOIN memos m ON m.id = c.memo_id
          WHERE c.id = ?`,
        [cid],
      );
      if (!row || row.memo_status === "trashed") return c.text(errText("comment_not_found", 404).body, 404);
      const scopeErr = checkNoteScope(auth, row.memo_folder);
      if (scopeErr) return c.json(scopeErr.json ?? { ok: false, error: scopeErr.body }, scopeErr.status);
      if (row.author !== auth.agentId && auth.role !== "admin") {
        return c.text(errText("comment_forbidden", 403).body, 403);
      }
      const deleted = await deps.storage.execute("DELETE FROM comments WHERE id = ? AND updated_at = ?", [cid, row.updated_at]);
      if (deleted.changes !== 1) return c.json({ ok: false, error: "ERR|version_conflict" }, 409);
      // Deleting a top-level comment takes its one-level replies with it (a reply with no
      // parent would otherwise float as a dangling thread). Their mentions go too.
      const replies = await deps.storage.query<{ id: string }>(
        "SELECT id FROM comments WHERE parent_id = ? AND memo_id = ?",
        [cid, row.memo_id],
      );
      if (replies.length > 0) {
        await deps.storage.execute("DELETE FROM comments WHERE parent_id = ? AND memo_id = ?", [cid, row.memo_id]);
        for (const reply of replies) await clearMentions(deps, "comment", reply.id);
      }
      await clearMentions(deps, "comment", cid);
      await emitChange(c, "comment.deleted", { id: row.memo_id, version: null }, auth.agentId, { comment_id: cid });
      return c.json({ ok: true, id: cid, deleted: true, deleted_replies: replies.length });
    });

    // 2e.2 Public share links — the note body and nothing else, for whoever holds the token.
    // Off by default; each note carries its own revocable token.
    const shareToken = () => `shr_${randomHex(16)}`;

    app.get(`${prefix}/pages/:id/share`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      // Reading the link back is as privileged as creating one: the token in the answer is an
      // unauthenticated read of the whole note body. A scoped or comment-only token that may not
      // turn the link on must not learn the token that is on, and a read-only token is given the
      // state without the key (QA keyring/muse P1: the token leaked to every identity).
      const readAuth = c.get("auth");
      if (carriesScope(readAuth)) {
        return c.json({ ok: false, error: "ERR|folder_scope_denied", allowed_folders: readAuth.allowedFolders ?? [] }, 403);
      }
      const mayReadToken = readAuth.kind === "human" || readAuth.role !== "read";
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      try {
        const id = (await resolveMemoId(deps.storage, c.req.param("id"))).id;
        const row = await lookupShare(id);
        const memo = await deps.storage.first<ShareMemo & { updated_at: string }>(
          "SELECT id, title, content, tags_json, version, status, updated_at FROM memos WHERE id = ?", [id],
        );
        const posts = await visibilityPosts(deps.storage, [id]);
        const now = Date.now();
        const state = linkState(row, mayReadToken, now, memo);
        // A held link (unscreened PII, or an incomplete approval) is quarantined so the list and
        // the detail agree with this panel: it is not public until the owner re-approves it.
        if (row && row.suspended_at === null && (state.withheld || (state.needs_reapproval && !row.legacy))) {
          await deps.storage.execute(
            `UPDATE public_shares SET suspended_at = COALESCE(suspended_at, ?), updated_at = ?
             WHERE memo_id = ? AND suspended_at IS NULL`,
            [new Date(now).toISOString(), new Date(now).toISOString(), id],
          ).catch(() => {});
          state.suspended = true;
        }
        return c.json({
          ok: true, id, ...state,
          ...(memo && { visibility: noteVisibility({ ...memo }, state.shared ? "live" : state.expired && !state.suspended ? "expired" : "none", posts, now) }),
        });
      } catch {
        return c.json({ ok: false, error: "ERR|share_state_unavailable", shared: null, share_state: "unknown", visibility: null }, 503);
      }
    });

    app.post(`${prefix}/pages/:id/share`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      // A public share link publishes the whole note body to anyone holding the URL. A scoped
      // token is not the owner of that decision, and a comment-only token least of all.
      const shareAuth = c.get("auth");
      if (carriesScope(shareAuth)) {
        return c.json({ ok: false, error: "ERR|folder_scope_denied", allowed_folders: shareAuth.allowedFolders ?? [] }, 403);
      }
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      try {
        const id = (await resolveMemoId(deps.storage, c.req.param("id"))).id;
        const memo = await deps.storage.first<ShareMemo>(
          "SELECT id, title, content, tags_json, version, status FROM memos WHERE id = ? AND status != 'trashed'",
          [id],
        );
        if (!memo) return c.text(errText("page_not_found", 404).body, 404);
        const count = sharePiiCount(memo);
        if (count) return c.json({ ok: false, error: "ERR|pii_detected", count }, 400);

        const body = await c.req.json<unknown>().catch(() => undefined);
        const timestamp = Date.now();
        const expiry = parseExpiry(body, timestamp);
        if (expiry === false) return c.json({ ok: false, error: "ERR|invalid_expires_at" }, 400);
        let share = await lookupShare(id);
        const now = new Date(timestamp).toISOString();
        const snapshot = [memo.title, memo.content, memo.tags_json, memo.version];
        if (!share) {
          const token = shareToken();
          const created = await deps.storage.execute(
            `INSERT INTO public_shares
               (memo_id, token, created_at, updated_at, share_title, share_content, share_tags_json, approved_version, expires_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND status != 'trashed')
             ON CONFLICT(memo_id) DO NOTHING`,
            [id, token, now, now, ...snapshot, expiry ?? null, id, memo.version],
          );
          if (created.changes) {
            const state = linkState({
              token, created_at: now, expires_at: expiry ?? null, suspended_at: null, legacy: 0, incomplete: 0,
            }, true);
            return c.json({ ok: true, id, ...state }, 201);
          }
          // A concurrent creator won. Approve on its link, just like a repeat POST.
          share = await lookupShare(id);
          if (!share) return c.json({ ok: false, error: "ERR|share_create_failed" }, 503);
        }
        // A delayed approval must not overwrite a newer snapshot or recreate a revoked link.
        const updated = await deps.storage.execute(
          `UPDATE public_shares SET share_title = ?, share_content = ?, share_tags_json = ?,
             approved_version = ?, suspended_at = NULL, updated_at = ?${expiry === undefined ? "" : ", expires_at = ?"}
           WHERE memo_id = ? AND token = ? AND (approved_version IS NULL OR approved_version <= ?)
             AND EXISTS (SELECT 1 FROM memos WHERE id = public_shares.memo_id AND status != 'trashed' AND version = ?)`,
          [...snapshot, now, ...(expiry === undefined ? [] : [expiry]), id, share.token, memo.version, memo.version],
        );
        const current = updated.changes ? await lookupShare(id) : null;
        if (!current || current.token !== share.token) return c.json({ ok: false, error: "ERR|share_create_failed" }, 503);
        return c.json({ ok: true, id, ...linkState(current, true) });
      } catch {
        return c.json({ ok: false, error: "ERR|share_create_failed" }, 503);
      }
    });

    app.delete(`${prefix}/pages/:id/share`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      // Turning a public link off is the same decision as turning it on: a scoped or comment-only
      // token did not get to create it, so it does not get to revoke it either (QA muse P2).
      const revokeAuth = c.get("auth");
      if (carriesScope(revokeAuth)) {
        return c.json({ ok: false, error: "ERR|folder_scope_denied", allowed_folders: revokeAuth.allowedFolders ?? [] }, 403);
      }
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      try {
        const id = (await resolveMemoId(deps.storage, c.req.param("id"))).id;
        const res = await deps.storage
          .execute("DELETE FROM public_shares WHERE memo_id = ?", [id]);
        return c.json({ ok: true, id, shared: false, share_state: "private", revoked: res.changes ?? 0 });
      } catch {
        return c.json({ ok: false, error: "ERR|share_revoke_failed", share_state: "unknown" }, 503);
      }
    });

    // The public read. No credential at all: the token in the URL is the whole permission, and
    // it reaches exactly one note. A trashed note answers 404 so a link dies with the note.
    app.get(`${prefix}/public/pages/:token`, async (c) => {
      const readyErr = await ensureExtraTables();
      if (readyErr) return readyErr;
      const token = c.req.param("token");
      if (!token || token.length > 80) return c.text(errText("share_not_found", 404).body, 404);
      const row = await readPublicShare(deps.storage, token);
      if (!row) return c.text(errText("share_not_found", 404).body, 404);
      c.header("Cache-Control", "no-store");
      return c.json({
        ok: true,
        id: row.id,
        title: row.title,
        content_md: row.content,
        tags: row.tags,
        created_at: row.created_at,
        updated_at: row.updated_at,
      });
    });

}
