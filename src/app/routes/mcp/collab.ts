import { MAX_COMMENT_BYTES } from "../../constants.js";
import { carriesScope, knownMentionActors, syncMentions, unknownMentionWarnings } from "../../notes/guardrails.js";
import { resolveCommentParent, withReplyMention } from "../../notes/comment-thread.js";
import { ackAgentInbox } from "../inbox.js";

import type { ToolCall } from "./call.js";

export async function callCollabTool(call: ToolCall): Promise<Response | undefined> {
  const { ctx, name, args, c, rpcError, textResult } = call;
  const { deps, actorSet, emitChange } = ctx;
  if (name === "ack_inbox") {
    const auth = c.get("auth");
    if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
    if (auth.role === "read") return rpcError(-32003, "Read-only token cannot acknowledge mentions", "forbidden_read_only_token");
    if (args.mention_ids !== undefined && (!Array.isArray(args.mention_ids) || !args.mention_ids.every((id) => typeof id === "string"))) {
      return rpcError(-32602, "Invalid params: mention_ids must be an array of strings", "invalid_payload");
    }
    if (args.memo_id !== undefined && typeof args.memo_id !== "string") {
      return rpcError(-32602, "Invalid params: memo_id must be a string", "invalid_payload");
    }
    const ids = Array.isArray(args.mention_ids) ? (args.mention_ids as string[]).slice(0, 50) : [];
    const memoId = typeof args.memo_id === "string" ? args.memo_id : "";
    if (ids.length === 0 && !memoId) return rpcError(-32602, "Invalid params: mention_ids or memo_id is required", "invalid_payload");
    const result = await ackAgentInbox(deps.storage, auth.agentId, { mentionIds: ids, memoId });
    if (!result.ok) return rpcError(-32603, "Inbox is unavailable", "mentions_unavailable");
    return textResult({ ok: true, acked: result.acked, read_at: result.read_at });
  }

  if (name === "add_comment") {
    const auth = c.get("auth");
    if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
    if (auth.role === "read") return rpcError(-32003, "Read-only token cannot comment", "forbidden_read_only_token");
    if (typeof args.id !== "string" || !args.id.trim()) {
      return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
    }
    if (typeof args.content !== "string" || !args.content.trim()) {
      return rpcError(-32602, "Invalid params: content must not be empty", "empty_content");
    }
    const id = args.id.trim();
    const note = await deps.storage.first<{ id: string; title: string; status: string }>(
      "SELECT id, title, status FROM memos WHERE id = ?",
      [id],
    );
    if (!note || note.status === "trashed") return rpcError(-32004, "Note not found");
    const text = args.content.trim();
    // A comment is capped like a REST comment (MAX_COMMENT_BYTES), and a folder scope still
    // applies: a token issued for one folder must not comment elsewhere.
    if (carriesScope(auth)) {
      const row = await deps.storage.first<{ folder: string | null }>("SELECT folder FROM memos WHERE id = ?", [id]);
      const folder = String(row?.folder ?? "");
      const allowed = (auth.allowedFolders ?? []).map((entry) => entry.replace(/^\/+|\/+$/g, ""));
      const within = allowed.some((entry) => folder === entry || folder.startsWith(`${entry}/`));
      if (!within) return rpcError(-32003, "Folder scope denied", "folder_scope_denied");
    }
    // Optional one-level reply (same rules as REST POST /pages/:id/comments).
    const parent = await resolveCommentParent(deps.storage, id, args.parent_id);
    if (!parent.ok) return rpcError(-32602, "Invalid params: parent_id must name a comment on this note", "invalid_parent");
    const commentText = parent.normalized ? withReplyMention(text, parent.targetAuthor) : text;
    if (new TextEncoder().encode(commentText).byteLength > MAX_COMMENT_BYTES) {
      return rpcError(-32602, "Comment is too long", "comment_too_long");
    }
    const commentId = crypto.randomUUID();
    const now = new Date().toISOString();
    const parentAuthor = parent.parentId
      ? ((await deps.storage.first<{ author: string }>("SELECT author FROM comments WHERE id = ?", [parent.parentId]))?.author ?? null)
      : null;
    await deps.storage.execute(
      "INSERT INTO comments (id, memo_id, content, author, created_at, updated_at, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [commentId, id, commentText, auth.agentId, now, now, parent.parentId],
    );
    // Same mention sync and warnings as REST POST /pages/:id/comments: an MCP comment that
    // @mentions an actor must reach that actor's inbox, and an unknown handle rides back
    // as an `unknown_mention` warning instead of disappearing.
    const commentHumans = await actorSet();
    const commentActors = await knownMentionActors(deps, commentHumans);
    await syncMentions(deps, {
      memoId: id,
      sourceType: "comment",
      sourceId: commentId,
      content: commentText,
      mentionedBy: auth.agentId,
      knownActors: commentActors,
    });
    const mentionWarnings = unknownMentionWarnings(commentText, commentActors);
    await emitChange(c, "comment.created", { id, version: null }, auth.agentId, { comment_id: commentId, via: "mcp" });
    return textResult({
      ok: true,
      id,
      comment_id: commentId,
      author: auth.agentId,
      created_at: now,
      parent_id: parent.parentId,
      parent_author: parentAuthor,
      ...(mentionWarnings.length ? { warnings: mentionWarnings } : {}),
    });
  }
}
