import { snapshotMeta } from "../../lib/note-utils.js";
import { blogTransition } from "../../lib/blog-lifecycle.js";
import { isJunkTag, normalizeTags } from "../../lib/note-utils.js";
import type { StatementSpec } from "../../storage/adapter.js";
import { MAX_TAGS } from "../constants.js";
import type { AppContext } from "../context.js";
import { batchChanges } from "../errors.js";
import type { AuthIdentity, MemoRow } from "../types.js";
import { isAgentActor } from "./guardrails.js";
import { noteTags } from "./status.js";
import { syncNoteMentions } from "./commit.js";

// Import can enqueue the same guarded statements in its existing transaction.
export async function prepareLifecycle(
  ctx: AppContext, c: unknown, auth: AuthIdentity, row: MemoRow,
  reason: "delete" | "restore" | "organize", via: string,
  options: {
    link?: boolean;
    blog?: boolean;
    tags?: string[];
    atomicImport?: boolean;
    index?: { title: string; summary: string; headings: string };
  } = {},
) {
  const { id } = row;
  const version = row.version + 1;
  const now = new Date(Math.max(Date.now(), Date.parse(row.updated_at) + 1 || 0)).toISOString();
  const mutation = crypto.randomUUID();
  const trash = reason === "delete";
  const status = trash ? "trashed" : reason === "restore" ? "normal" : row.status;
  const transition = trash ? "status = 'trashed', deleted_at = ?," :
    reason === "restore" ? "status = 'normal', deleted_at = NULL," : "";
  const index = options.index;
  const tags = options.tags ? JSON.stringify(options.tags) : row.tags_json;
  const statements: StatementSpec[] = [{
    sql: `UPDATE memos SET ${transition} ${index ? "title = ?, summary_l0 = ?, headings_json = ?," : ""}
          last_actor = ?, updated_at = ?,
          version = version + 1, mutation_id = ?, tags_json = ?
          WHERE id = ? AND version = ? AND status = ?${isAgentActor(auth) ? " AND locked = 0" : ""}`,
    params: [...(trash ? [now] : []), ...(index ? [index.title, index.summary, index.headings] : []),
      auth.agentId, now, mutation, tags, id, row.version, row.status],
  }];
  const applied = "EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND mutation_id = ?)";
  if (reason !== "organize") {
    statements.push({
      sql: `UPDATE public_shares SET ${options.link
        ? "share_title = ?, share_content = ?, share_tags_json = ?, approved_version = ?, suspended_at = NULL"
        : "suspended_at = COALESCE(suspended_at, ?)"}, updated_at = ?
        WHERE memo_id = ? AND ${applied}`,
      params: [...(options.link ? [row.title, row.content, tags, version] : [now]), now, id, id, version, mutation],
    });
    if (trash || options.blog) statements.push(...await blogTransition(
      ctx.deps.storage, id, trash ? "trashed" : "restore", version, now, mutation,
    ));
  }
  const hasBlog = statements.length > 2;
  // For a standalone conflict the inner join yields no snapshot. For import the
  // left join instead requires a matching memo via memo_snapshots.memo_id NOT NULL.
  // A stale restore then aborts the entire batch, including unrelated inserts.
  const join = options.atomicImport ? "LEFT JOIN" : "JOIN";
  statements.push({
    sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at, title, content_bytes, lines_added, lines_removed, session_id)
          SELECT ?, m.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM (SELECT 1) AS request
          ${join} memos m ON m.id = ? AND m.version = ? AND m.mutation_id = ?
          WHERE NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = m.id AND version = ?)`,
    params: [crypto.randomUUID(), row.version, row.content, reason, auth.agentId, now, ...snapshotMeta(row.content), auth.writeSessionId ?? mutation, id, version, mutation, row.version],
  });
  if (options.link) statements.push({
    sql: `SELECT 1 FROM public_shares WHERE memo_id = ? AND suspended_at IS NULL
          AND (expires_at IS NULL OR expires_at > ?)`, params: [id, now],
  });
  async function finish(results: unknown[], offset = 0) {
    if (batchChanges(results[offset]) !== 1 && !await ctx.memoStatusApplied(id, status, version, mutation)) return null;
    if (reason === "restore") {
      await ctx.safeSyncWikilinkEdges(id, row.content);
      await ctx.syncInboundWikilinks(row.title, id).catch(() => 0);
      await syncNoteMentions(ctx.deps, ctx.actorSet, id, row.content, auth.agentId);
    }
    await ctx.emitChange(c, trash ? "note.deleted" : reason === "restore" ? "note.restored" : "note.updated",
      { id, title: index?.title ?? row.title, version }, auth.agentId, trash ? { soft: true } : { via });
    return {
      version, now,
      link_republished: !!options.link && batchChanges(results[offset + 1]) > 0 && batchChanges(results[offset + statements.length - 1]) > 0,
      blog_republished: !!options.blog && hasBlog && batchChanges(results[offset + 2]) > 0,
    };
  }
  return { statements, finish };
}

export async function applyDedup(ctx: AppContext, c: unknown, auth: AuthIdentity, row: MemoRow, explicit: string[], via: string) {
  const previous = noteTags(row);
  const additions = normalizeTags(explicit).filter(tag => !isJunkTag(tag) && !previous.includes(tag));
  const restore = row.status === "trashed";
  if (!restore && !additions.length) return { version: row.version };
  const tags = [...new Set([...previous, ...additions])];
  if (additions.length && tags.length > MAX_TAGS) return "too_many_tags";
  const plan = await prepareLifecycle(ctx, c, auth, row, restore ? "restore" : "organize", restore ? via : "dedup_tags",
    additions.length ? { tags } : {});
  const result = await plan.finish(await ctx.deps.storage.batch(plan.statements));
  if (!result) return "conflict";
  return { version: result.version, ...(restore && { restored: 1 }), ...(additions.length && { tags_applied: 1 }) };
}
