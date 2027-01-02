import { indexedHeadings } from "./incremental.js";
// Shared write helpers: the optimistic-lock conflict answer, edit-reason parsing, mention sync
// and the one commit path (`commitNoteContent`) every content write shares.
//
// PUT, PATCH /blocks, append/prepend and the todo toggle all end the same way: a guarded UPDATE
// + history snapshot in one batch, a lost-race check, then the derived tail (wikilinks, mentions,
// vector) and the change event. Keeping that in one function stops the new spot-edit routes from
// drifting away from the rules the full save already enforces.
import { MAX_TAGS } from "../constants.js";
import { errText } from "../errors.js";
import { wantsJson } from "../http/respond.js";
import { mergeTags, tagsTooLong } from "./meta.js";
import { type GuardFailure, isAgentActor, checkNoteWrite, knownMentionActors, syncMentions } from "./guardrails.js";
import { runDerivedStep, scheduleWriteTail, type WriteTimer } from "./after-write.js";
import { batchChanges } from "../errors.js";
import { snapshotMeta, classifyActor, diffBlocks, extractSummaryL0, extractTitle, publicBlocks } from "../../lib/note-utils.js";
import type { AppContext } from "../context.js";
import type { AuthIdentity, MemoRow } from "../types.js";

/** An edit reason is optional metadata: 160 characters, no newline spam, no silent truncation. */
export function parseEditReason(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string" || raw.length > 160) return { ok: false };
  const trimmed = raw.trim();
  return { ok: true, value: trimmed ? trimmed : null };
}

/** One place that keeps the mention inbox in step with a note body. */
export async function syncNoteMentions(
  deps: AppContext["deps"],
  actorSet: () => Promise<ReadonlySet<string>>,
  id: string,
  content: string,
  author: string,
  strict = false,
): Promise<void> {
  const knownActors = await knownMentionActors(deps, await actorSet(), strict);
  await syncMentions(deps, { memoId: id, sourceType: "note", sourceId: id, content, mentionedBy: author, knownActors }, strict);
}

/**
 * The conflict answer, kept `ERR|version_conflict` by default because every existing client
 * (and the contract suite) reads that exact line. `?format=json` adds the block-level detail an
 * agent needs to merge instead of guessing, capped so one 409 cannot burn thousands of tokens
 * on a rewritten 25KB note.
 */
export type ConflictContext = {
  req: { header: (name: string) => string | undefined; query: (k: string) => string | undefined };
  json: (body: Record<string, unknown>, status: 409, headers?: Record<string, string>) => Response;
  text: (body: string, status: 409, headers?: Record<string, string>) => Response;
};

export async function versionConflictResponse(
  c: ConflictContext,
  deps: AppContext["deps"],
  row: MemoRow,
  expectedVersion: number,
  humans: ReadonlySet<string>,
): Promise<Response> {
  // Every 409 names the version that is actually current, in a header a caller can read without
  // parsing the body (`X-Current-Version`). `?format=json` or `Accept: application/json` adds
  // the block-level detail to merge from.
  const conflictHeaders = { "X-Current-Version": String(row.version) };
  if (!wantsJson(c)) return c.text(errText("version_conflict", 409).body, 409, conflictHeaders);
  const [snapshot, lastEdit] = await Promise.all([
    deps.storage.first<{ content: string }>(
      "SELECT content FROM memo_snapshots WHERE memo_id = ? AND version = ? ORDER BY created_at DESC LIMIT 1",
      [row.id, expectedVersion],
    ),
    deps.storage
      .first<{ edit_reason: string | null }>(
        "SELECT edit_reason FROM memo_snapshots WHERE memo_id = ? ORDER BY version DESC, created_at DESC LIMIT 1",
        [row.id],
      )
      .catch(() => null),
  ]);
  const diff = snapshot
    ? diffBlocks(snapshot.content, row.content)
    : { changed_blocks: [], removed_block_ids: [], unchanged_count: 0 };
  const allBlocks = publicBlocks(diff.changed_blocks);
  const bytes = new TextEncoder().encode(JSON.stringify(allBlocks)).byteLength;
  // Over the cap, send headings and ids only: the next step is an outline read, not a dump.
  const truncated = bytes > 2_048 || allBlocks.length > 5;
  const changed = truncated ? [] : allBlocks;
  return c.json(
    {
      ok: false,
      error: "ERR|version_conflict",
      memo_id: row.id,
      expected_version: expectedVersion,
      current_version: row.version,
      last_actor: row.last_actor,
      last_actor_kind: classifyActor(row.last_actor, humans),
      last_edit_reason: lastEdit?.edit_reason ?? null,
      diff_truncated: truncated,
      diff_bytes: bytes,
      changed_blocks: changed,
      changed_block_ids: allBlocks.map((block) => block.id),
      changed_headings: allBlocks
        .filter((block) => block.type === "h1" || block.type === "h2" || block.type === "h3")
        .map((block) => block.text),
      removed_block_ids: diff.removed_block_ids,
      next_action: truncated
        ? `Diff too large. Call GET /api/v1/pages/${row.id}?view=outline then fetch only needed sections, and retry PUT with expected_version=${row.version}.`
        : `Merge changed_blocks into your draft and retry PUT /api/v1/pages/${row.id} with expected_version=${row.version}.`,
    },
    409,
    conflictHeaders,
  );
}

/**
 * A write whose guarded UPDATE lost a race answers the same 409 as a stale `expected_version`:
 * the latest row is read once so `X-Current-Version`, `current_version` and the block diff are the
 * state the caller must merge against, not the row they read before the race.
 */
export async function raceConflictResponse(
  c: ConflictContext & { get(key: "auth"): AuthIdentity; json(body: Record<string, unknown>, status: 423): Response },
  deps: AppContext["deps"],
  actorSet: () => Promise<ReadonlySet<string>>,
  id: string,
  expectedVersion: number,
): Promise<Response> {
  const latest = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ?", [id]);
  if (latest?.version === expectedVersion) {
    const guard = checkNoteWrite(c.get("auth"), latest);
    if (guard?.status === 423) return c.json(guard.json!, 423);
  }
  if (latest) return versionConflictResponse(c, deps, latest, expectedVersion, await actorSet());
  return c.json(
    { ok: false, error: "ERR|version_conflict", current_version: expectedVersion + 1 },
    409,
    { "X-Current-Version": String(expectedVersion + 1) },
  );
}

export type CommitMeta = { folder?: string; pinned?: boolean; status?: "normal" | "archived" };

export interface CommitNoteInput {
  c: unknown;
  ctx: Pick<
    AppContext,
    | "deps"
    | "actorSet"
    | "safeSyncWikilinkEdges"
    | "syncInboundWikilinks"
    | "syncRenamedWikilinks"
    | "computeTags"
    | "memoWriteApplied"
    | "memoIngestHash"
    | "emitChange"
  >;
  row: MemoRow;
  auth: AuthIdentity;
  nextContent: string;
  /** The version the caller held (for the race answer). Usually `row.version`. */
  expectedVersion: number;
  reason: "edit" | "patch" | "append" | "prepend" | "organize" | "undo";
  route: string;
  via: string;
  editReason: string | null;
  timer: WriteTimer;
  mutationId?: string;
  meta?: CommitMeta;
  /** Explicit tag list when the caller sent one; otherwise tags follow the body. */
  explicitTags?: string[];
  emitData?: Record<string, unknown>;
}

export type CommitNoteResult =
  | {
      ok: true;
      id: string;
      version: number;
      title: string;
      folder: string;
      pinned: boolean;
      status: string;
      tags: string[];
      mutation_id: string;
      updated_at: string;
    }
  | { ok: false; code: "guard"; guard: GuardFailure }
  | { ok: false; code: "empty_content" | "too_many_tags" | "tag_too_long" | "conflict" };

/**
 * Commit a new body for an existing note with the optimistic lock, one history snapshot, the
 * derived tail and the change event — the same path PUT has always taken.
 */
export async function commitNoteContent(input: CommitNoteInput): Promise<CommitNoteResult> {
  const { c, ctx, row, auth, nextContent, reason, route, via, editReason, timer } = input;
  const { deps } = ctx;
  const id = row.id;
  const guard = checkNoteWrite(auth, row, { targetFolder: input.meta?.folder ?? null });
  if (guard) return { ok: false, code: "guard", guard };
  if (input.expectedVersion !== row.version) return { ok: false, code: "conflict" };
  if (!nextContent.trim()) return { ok: false, code: "empty_content" };
  const nextTitle = extractTitle(nextContent);
  const nextVersion = row.version + 1;
  const now = new Date().toISOString();
  const nextTags =
    input.explicitTags !== undefined
      ? mergeTags(input.explicitTags, nextContent)
      : ctx.computeTags(row.tags_json, row.content, nextContent);
  if (nextTags.length > MAX_TAGS) return { ok: false, code: "too_many_tags" };
  if (tagsTooLong(nextTags)) return { ok: false, code: "tag_too_long" };
  const nextHash = await ctx.memoIngestHash(nextContent);
  const nextFolder = input.meta?.folder ?? (row.folder ?? "");
  const nextPinned = input.meta?.pinned === undefined ? Number(row.pinned ?? 0) : input.meta.pinned ? 1 : 0;
  const nextStatus = input.meta?.status ?? (row.status === "archived" ? "archived" : "normal");

  const mutationId = input.mutationId ?? crypto.randomUUID();
  const snapshotId = crypto.randomUUID();
  const res = await timer.step("batch", () =>
    deps.storage.batch([
      {
        sql: `UPDATE memos SET content = ?, title = ?, summary_l0 = ?, headings_json = ?, tags_json = ?, version = version + 1, last_actor = ?, updated_at = ?, ingest_hash = CASE WHEN EXISTS (SELECT 1 FROM memos WHERE ingest_hash = ? AND id != ?) THEN NULL ELSE ? END, folder = ?, pinned = ?, status = ?, mutation_id = ?
              WHERE id = ? AND version = ? AND status != 'trashed'${isAgentActor(auth) || reason === "undo" ? " AND locked = 0" : ""}`,
        params: [
          nextContent,
          nextTitle,
          extractSummaryL0(nextContent),
          JSON.stringify(indexedHeadings(nextContent)),
          JSON.stringify(nextTags),
          auth.agentId,
          now,
          nextHash,
          id,
          nextHash,
          nextFolder,
          nextPinned,
          nextStatus,
          mutationId,
          id,
          row.version,
        ],
      },
      {
        sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at, edit_reason, title, content_bytes, lines_added, lines_removed, session_id)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
              WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND mutation_id = ? AND status != 'trashed')
                AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
        params: [
          snapshotId,
          id,
          row.version,
          row.content,
          reason,
          auth.agentId,
          now,
          editReason,
          ...snapshotMeta(row.content, nextContent), auth.writeSessionId ?? mutationId,
          id,
          nextVersion,
          nextContent,
          mutationId,
          id,
          row.version,
        ],
      },
    ]),
  );
  if (batchChanges(res[0]) !== 1 && !(await ctx.memoWriteApplied(id, nextVersion, nextContent, mutationId, snapshotId))) {
    return { ok: false, code: "conflict" };
  }
  await scheduleNoteTail(c, ctx, route, timer, {
    id, version: nextVersion, title: nextTitle, content: nextContent, status: nextStatus, last_actor: auth.agentId,
  }, nextTitle !== row.title);
  await ctx.emitChange(c, "note.updated", { id, title: nextTitle, version: nextVersion }, auth.agentId, {
    via,
    folder: nextFolder,
    ...(reason === "edit" && { tags: nextTags }),
    ...(input.emitData ?? {}),
  });
  return {
    ok: true,
    id,
    version: nextVersion,
    title: nextTitle,
    folder: nextFolder,
    pinned: Boolean(nextPinned),
    status: nextStatus,
    tags: nextTags,
    mutation_id: mutationId,
    updated_at: now,
  };
}

export async function scheduleNoteTail(
  c: unknown, ctx: CommitNoteInput["ctx"], route: string, timer: WriteTimer,
  note: Pick<MemoRow, "id" | "version" | "title" | "content" | "status" | "last_actor">,
  renamed: boolean, content = note.content, guardContent = note.content,
): Promise<void> {
  const { id, title, last_actor } = note;
  const { deps } = ctx;
  const guard = { ...note, content, guardContent };
  const step = (name: string, work: (current: { status: string; version: number }) => Promise<unknown>): [string, () => Promise<void>] =>
    ["tail." + name, () => runDerivedStep(deps.storage, guard, name, work)];
  await scheduleWriteTail(c, route, id, timer, [
    step("wikilinks", () => ctx.safeSyncWikilinkEdges(id, content, true)),
    step("inbound", async () => {
      if (renamed) await ctx.syncRenamedWikilinks(id, title, true);
      else await ctx.syncInboundWikilinks(title, id, true);
    }),
    step("mentions", () => syncNoteMentions(deps, ctx.actorSet, id, content, last_actor, true)),
    deps.vector ? step("vector", ({ status, version }) => deps.vector!.upsert(id, title + "\n" + content, {
      status, title, version: String(version),
    })) : ["tail.vector", null],
  ]);
}
