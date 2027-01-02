import { readValidity } from "./validity.js";
import { snapshotMeta } from "../../lib/note-utils.js";
import { isAgentActor } from "./guardrails.js";
import { blogTransition } from "../../lib/blog-lifecycle.js";
import { MAX_TAGS } from "../constants.js";
import type { AppContext } from "../context.js";
import { batchChanges } from "../errors.js";
import { noteWebUrl } from "../http/note-url.js";
import type { AuthIdentity, MemoRow } from "../types.js";
import { mergeTags, tagsTooLong, type MemoMeta } from "./meta.js";

function sameTags(stored: string, expected: string): boolean {
  try {
    return JSON.stringify(JSON.parse(stored)) === expected;
  } catch {
    return false;
  }
}

export async function organizeNote(input: {
  c: unknown;
  ctx: Pick<AppContext, "deps" | "emitChange">;
  auth: AuthIdentity;
  row: MemoRow;
  meta: MemoMeta;
  explicitTags?: string[];
  expiredAt?: string | null;
  supersededBy?: string | null;
  mutationId?: string;
  via: "rest" | "mcp";
}) {
  const { c, ctx, auth, row, meta, explicitTags, supersededBy, via } = input;
  const { storage } = ctx.deps;
  const { id } = row;
  const now = new Date().toISOString();
  const folder = meta.folder ?? (row.folder ?? "");
  const pinned = meta.pinned === undefined ? Number(row.pinned ?? 0) : meta.pinned ? 1 : 0;
  const status = meta.status ?? (row.status === "archived" ? "archived" : "normal");
  let tags: string[] = [];
  try {
    const parsedTags = JSON.parse(row.tags_json || "[]") as unknown;
    if (Array.isArray(parsedTags)) tags = parsedTags.filter((t): t is string => typeof t === "string");
  } catch {
    tags = [];
  }
  if (explicitTags !== undefined) {
    // An explicit list replaces the caller-chosen tags while the body's hashtags always count.
    tags = mergeTags(explicitTags, row.content);
    if (tags.length > MAX_TAGS) return { ok: false, code: "too_many_tags" } as const;
    if (tagsTooLong(tags)) return { ok: false, code: "tag_too_long" } as const;
  }
  const tagsJson = JSON.stringify(tags);
  const nextSupersededBy = supersededBy === undefined ? row.superseded_by ?? null : supersededBy;
  const supersededAt = nextSupersededBy ? row.superseded_at ?? (supersededBy ? now : null) : null;
  const expiredAt = input.expiredAt === undefined ? row.expired_at ?? null : input.expiredAt;
  const nextVersion = row.version + 1;
  const mutationId = input.mutationId ?? crypto.randomUUID();
  const snapshotId = crypto.randomUUID();
  const res = await storage.batch([
    {
      sql: `UPDATE memos SET folder = ?, pinned = ?, status = ?, tags_json = ?, superseded_by = ?, superseded_at = ?, expired_at = ?,
            last_actor = ?, updated_at = ?, version = ?, mutation_id = ?
            WHERE id = ? AND version = ? AND status != 'trashed'${isAgentActor(auth) ? " AND locked = 0" : ""}`,
      params: [folder, pinned, status, tagsJson, nextSupersededBy, supersededAt, expiredAt, auth.agentId, now, nextVersion, mutationId, id, row.version],
    },
    ...(status === "archived" ? await blogTransition(storage, id, "archived", nextVersion) : []),
    {
      sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at, title, content_bytes, lines_added, lines_removed, session_id)
            SELECT ?, ?, ?, ?, 'organize', ?, ?, ?, ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND mutation_id = ? AND status != 'trashed')
              AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
      params: [snapshotId, id, row.version, row.content, auth.agentId, now, ...snapshotMeta(row.content), auth.writeSessionId ?? mutationId, id, nextVersion, row.content, mutationId, id, row.version],
    },
  ]);
  if (batchChanges(res[0]) !== 1) {
    // The snapshot also identifies this batch if two callers supplied the same mutation ID.
    type Metadata = Pick<MemoRow, "version" | "folder" | "pinned" | "status" | "tags_json" | "superseded_by">;
    const after = await storage.first<Metadata & { mutation_id: string | null }>(
      `SELECT version, folder, pinned, status, tags_json, superseded_by, mutation_id FROM memos WHERE id = ?
       AND EXISTS (SELECT 1 FROM memo_snapshots WHERE id = ?)`,
      [id, snapshotId],
    );
    if (!after || Number(after.version) !== nextVersion || after.folder !== folder ||
        Number(after.pinned) !== pinned || after.status !== status || !sameTags(after.tags_json, tagsJson) ||
        after.superseded_by !== nextSupersededBy || after.mutation_id !== mutationId) {
      return { ok: false, code: "conflict" } as const;
    }
  }
  const flags = { pinned: Boolean(pinned), status };
  await ctx.emitChange(c, "note.organized", { id, title: row.title, version: nextVersion }, auth.agentId, {
    ...(via === "mcp" ? { via } : {}), folder, ...flags,
  });
  return {
    ok: true as const,
    id,
    version: nextVersion,
    folder: via === "rest" && meta.folder === undefined ? undefined : folder,
    ...flags,
    tags,
    ...await readValidity(storage, { superseded_by: nextSupersededBy, superseded_at: supersededAt, expired_at: expiredAt }),
    mutation_id: mutationId,
    updated_at: now,
    url: noteWebUrl(id),
  };
}
