// One note: read, block patch, full replace, organise, delete and restore.
import { MAX_TAGS, MAX_INGEST_BYTES, FILE_REF_RE } from "../constants.js";
import { errText, errWithHint, hintsWanted, receivedFields, batchChanges } from "../errors.js";
import { readJsonBody } from "../http/body.js";
import { noteWebUrl } from "../http/note-url.js";
import { etagMatches, wantsJson } from "../http/respond.js";
import { embedsFileKey } from "../http/keys.js";
import { parseExplicitTags, tagsTooLong, mergeTags, parseMemoMeta } from "../notes/meta.js";
import { canonicalIdPrefix } from "../../lib/note-id.js";
import { blocksToMarkdown, classifyActor, diffBlocks, extractHeadingsL1, extractSummaryL0, extractTitle, foldLargeBlocks, markdownToBlocks, publicBlocks, replaceCodeBlockText, stripFrontmatter } from "../../lib/note-utils.js";
import { checkNoteWrite, knownMentionActors, syncMentions, clearMentions, type GuardFailure } from "../notes/guardrails.js";
import { createWriteTimer, logWriteTiming, nowMs, scheduleWriteTail } from "../notes/after-write.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, AuthIdentity, MemoRow } from "../types.js";

/** A guard failure carries JSON when the caller needs to know which folder or lock refused it. */
function guardResponse(
  c: { json: (body: Record<string, unknown>, status: 403 | 423) => Response; text: (body: string, status: 403 | 423) => Response },
  failure: GuardFailure | null,
): Response | null {
  if (!failure) return null;
  return failure.json ? (c.json(failure.json, failure.status) as Response) : (c.text(failure.body, failure.status) as Response);
}

/** An edit reason is optional metadata: 160 characters, no newline spam, no silent truncation. */
function parseEditReason(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string" || raw.length > 160) return { ok: false };
  const trimmed = raw.trim();
  return { ok: true, value: trimmed ? trimmed : null };
}

/** One place that keeps the mention inbox in step with a note body. */
async function syncNoteMentions(
  deps: AppContext["deps"],
  actorSet: () => Promise<ReadonlySet<string>>,
  id: string,
  content: string,
  author: string,
): Promise<void> {
  const knownActors = await knownMentionActors(deps, await actorSet());
  await syncMentions(deps, { memoId: id, sourceType: "note", sourceId: id, content, mentionedBy: author, knownActors });
}

/**
 * The conflict answer, kept `ERR|version_conflict` by default because every existing client
 * (and the contract suite) reads that exact line. `?format=json` adds the block-level detail an
 * agent needs to merge instead of guessing, capped so one 409 cannot burn thousands of tokens
 * on a rewritten 25KB note.
 */
type ConflictContext = {
  req: { header: (name: string) => string | undefined; query: (k: string) => string | undefined };
  json: (body: Record<string, unknown>, status: 409, headers?: Record<string, string>) => Response;
  text: (body: string, status: 409, headers?: Record<string, string>) => Response;
};

async function versionConflictResponse(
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
async function raceConflictResponse(
  c: ConflictContext,
  deps: AppContext["deps"],
  actorSet: () => Promise<ReadonlySet<string>>,
  id: string,
  expectedVersion: number,
): Promise<Response> {
  const latest = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ?", [id]);
  if (latest) return versionConflictResponse(c, deps, latest, expectedVersion, await actorSet());
  return c.json(
    { ok: false, error: "ERR|version_conflict", current_version: expectedVersion + 1 },
    409,
    { "X-Current-Version": String(expectedVersion + 1) },
  );
}

const FULL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A short id as a chat message or a log line shows it: 4–35 hex characters, no dashes. */
const ID_PREFIX_RE = /^[0-9a-f]{4,35}$/i;
/** The same id as a caller may retype it: the hyphens of the UUID are optional. */
const DASHED_ID_PREFIX_RE = /^[0-9a-f-]{4,35}$/i;

// Re-exported from `lib/note-id.ts` so `/query?q=<short8>` and `/pages/:id` share one rule.
export { canonicalIdPrefix };

/**
 * Resolve a note id a caller wrote in short form.
 *
 * `GET /api/v1/pages/a897fccc` answered `404 ERR|page_not_found` while the same note was listed
 * by `/query` and `/changes` under `a897fccc-487f-49c5-a863-575c32ae484a`: the route compared
 * the 8-character prefix the keyring had copied out of a note body with the full column. A full
 * UUID costs nothing (the regex answers before any query), and only a hex-looking short id asks
 * the database; a prefix that matches two notes stays "not found" rather than guessing which one
 * was meant.
 */
export async function resolveMemoId(
  storage: AppContext["deps"]["storage"],
  rawId: string,
): Promise<{ id: string; ambiguous: boolean }> {
  const id = rawId.trim();
  if (FULL_UUID.test(id)) return { id: id.toLowerCase(), ambiguous: false };
  const withoutDashes = id.replace(/-/g, "");
  // A dashed id still has to look like a UUID prefix: `-` in any other place is not an id.
  if (!ID_PREFIX_RE.test(withoutDashes)) return { id, ambiguous: false };
  if (id.includes("-") && !DASHED_ID_PREFIX_RE.test(id)) return { id, ambiguous: false };
  const canonical = canonicalIdPrefix(withoutDashes);
  // Two bounds, one range: `id >= 'a897'` and `id < 'a897\uffff'` is exactly "starts with a897"
  // over the primary-key index, and the LIKE keeps that meaning explicit in the statement.
  const rows = await storage.query<{ id: string }>(
    "SELECT id FROM memos WHERE id >= ? AND id < ? AND id LIKE ? LIMIT 2",
    [canonical, `${canonical}\uffff`, `${canonical}%`],
  );
  if (rows.length === 1) return { id: String(rows[0].id), ambiguous: false };
  return { id, ambiguous: rows.length > 1 };
}

/**
 * The stored outline with each heading's block id (`b0`, `b1`, …), so a reader that picked a
 * heading can immediately PATCH that block with `PATCH /pages/:id/blocks` instead of re-reading
 * the body to count blocks. Headings past level 3 have no block unit and carry `block_id: null`.
 */
export function outlineHeadings(
  row: Pick<MemoRow, "content" | "headings_json">,
): Array<{ level: number; text: string; block_id: string | null }> {
  let stored: Array<{ level?: unknown; text?: unknown }> = [];
  try {
    const parsed = JSON.parse(row.headings_json || "[]") as unknown;
    if (Array.isArray(parsed)) stored = parsed as Array<{ level?: unknown; text?: unknown }>;
  } catch {
    stored = [];
  }
  const headingBlocks = markdownToBlocks(row.content).filter(
    (block) => block.type === "h1" || block.type === "h2" || block.type === "h3",
  );
  let cursor = 0;
  return stored.map((heading) => {
    const level = Number(heading.level) || 1;
    const text = String(heading.text ?? "");
    let blockId: string | null = null;
    for (let i = cursor; i < headingBlocks.length; i += 1) {
      const block = headingBlocks[i];
      if (block.type !== `h${level}` || block.text.trim() !== text.trim()) continue;
      blockId = block.id;
      cursor = i + 1;
      break;
    }
    return { level, text, block_id: blockId };
  });
}

export function registerNoteReadRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, authenticate } = ctx;

    // 5. Read Page (ETag/304 per view+format, view=summary|outline|full, include=content_md|blocks|all,
    // ?format=toon compact wire format, ?since_version=<N> incremental diff)
    app.get(`${prefix}/pages/:id`, async (c) => {
      // A short id prefix (`a897fccc`) resolves to its one note before the read below.
      const resolved = await resolveMemoId(deps.storage, c.req.param("id"));
      const id = resolved.id;
      // The token check and the row read do not depend on each other, and the staging D1 sits a
      // continent away from the edge: running the two together turns what used to be sequential
      // round trips into one. Nothing is returned unless the caller passes the check below.
      const [authErr, row] = await Promise.all([
        authenticate(c, false),
        deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ?", [id]),
      ]);
      if (authErr) return authErr;

      // M1: trashed notes are never served by a read endpoint. (`?reason=delete` used to
      // bypass this and leaked deleted notes to any reader.) Restore is the only way back.
      if (!row) return c.text(errText("page_not_found", 404).body, 404);
      if (row.status === "trashed") return c.text(errText("page_trashed", 404).body, 404);

      const viewParam = (c.req.query("view") ?? "").trim().toLowerCase();
      const view = viewParam === "summary" || viewParam === "outline" ? viewParam : "full";
      const format = (c.req.query("format") ?? "").trim().toLowerCase() === "toon" ? "toon" : "json";
      const sinceRaw = (c.req.query("since_version") ?? "").trim();
      const sinceVersion = /^\d+$/.test(sinceRaw) && Number(sinceRaw) > 0 ? Number(sinceRaw) : null;
      // Optional read-time block folding (vooy QA #8): `?fold=svg` (also `code`, `all`, or a
      // comma list) replaces large fenced blocks with `[svg 3.2KB]`. It is a different
      // representation, so it joins the ETag below.
      const foldRaw = (c.req.query("fold") ?? "").trim().toLowerCase();
      const foldParts = foldRaw ? foldRaw.split(/[,\s]+/).filter(Boolean) : [];
      const foldSvg = foldParts.includes("svg") || foldParts.includes("all") || foldParts.includes("1") || foldParts.includes("true");
      const foldCode = foldParts.includes("code") || foldParts.includes("all");
      const foldRequested = foldSvg || foldCode;
      // Canonical pointer (vooy QA #9): `superseded_by` travels with every read so an agent can
      // tell a superseded snapshot from the note that replaced it.
      const supersededBy = row.superseded_by ?? null;
      let supersededByTitle: string | null = null;
      if (supersededBy) {
        const canonical = await deps.storage
          .first<{ title: string }>("SELECT title FROM memos WHERE id = ?", [supersededBy])
          .catch(() => null);
        supersededByTitle = canonical?.title ?? null;
      }
      const canonicalFields = {
        superseded_by: supersededBy,
        superseded_by_title: supersededByTitle,
        superseded_by_url: supersededBy ? noteWebUrl(supersededBy) : null,
      };

      // The ETag names the representation a caller is asking for, not just the row: `view`
      // (summary/outline/full), the `since_version` of a diff and the wire `format` are all part
      // of it, so a summary ETag can never answer 304 to a full read that was never sent.
      // The insight and lock markers stay too: neither bumps `version`, and both change the read.
      const representation = `${sinceVersion !== null ? `d${sinceVersion}` : view}${foldRequested ? `-fold${foldRaw.replace(/[^a-z0-9]/g, "")}` : ""}`;
      const etag = `"v${row.version}-${row.updated_at}-${row.insight_updated_at ?? ""}${row.locked ? `-L${row.locked_at ?? ""}` : ""}-${representation}-${format}"`;
      const baseHeaders: Record<string, string> = {
        ETag: etag,
        "Cache-Control": "private, no-cache",
        Vary: "Authorization, If-None-Match, Accept-Encoding",
      };
      if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304, baseHeaders);
      const toonText = (body: string) => c.body(body, 200, { ...baseHeaders, "Content-Type": "text/plain; charset=utf-8" });
      const cell = (value: unknown) => String(value ?? "").replace(/[\r\n|]+/g, " ").trim();

      // P2-9 Incremental block diff: `?since_version=<N>` returns only the blocks that changed.
      let diffFallback: string | null = null;
      if (sinceVersion !== null) {
        const currentBlocks = markdownToBlocks(row.content);
        let diffBody: Record<string, unknown> | null = null;
        if (sinceVersion >= row.version) {
          diffBody = {
            id: row.id,
            version: row.version,
            since_version: sinceVersion,
            mode: "diff",
            changed_blocks: [],
            removed_block_ids: [],
            unchanged_count: currentBlocks.length,
          };
        } else {
          const snapshot = await deps.storage.first<{ content: string }>(
            "SELECT content FROM memo_snapshots WHERE memo_id = ? AND version = ? ORDER BY created_at DESC LIMIT 1",
            [id, sinceVersion],
          );
          if (snapshot) {
            const diff = diffBlocks(snapshot.content, row.content);
            diffBody = {
              id: row.id,
              version: row.version,
              since_version: sinceVersion,
              mode: "diff",
              changed_blocks: publicBlocks(diff.changed_blocks),
              removed_block_ids: diff.removed_block_ids,
              unchanged_count: diff.unchanged_count,
            };
          } else {
            diffFallback = "snapshot_not_found";
          }
        }
        if (diffBody) {
          if (format === "toon") {
            const changed = (diffBody.changed_blocks as Array<Record<string, unknown>> | undefined) ?? [];
            const lines = [
              `OK|mode=diff|id=${row.id}|version=${row.version}|since_version=${sinceVersion}|unchanged=${String(diffBody.unchanged_count ?? 0)}`,
              ...changed.map((block) => `${cell(block.id)}|${cell(block.type)}|${cell(block.text)}`),
            ];
            return toonText(lines.join("\n"));
          }
          return c.json(diffBody, 200, baseHeaders);
        }
      }

      if (view === "summary") {
        if (format === "toon") {
          return toonText(
            `OK|mode=page|view=summary|id=${row.id}|version=${row.version}|title=${cell(row.title)}|summary_l0=${cell(row.summary_l0)}`,
          );
        }
        return c.json(
          { id: row.id, title: row.title, summary_l0: row.summary_l0, version: row.version, last_actor: row.last_actor, ...canonicalFields },
          200,
          baseHeaders,
        );
      }
      if (view === "outline") {
        const headings = outlineHeadings(row);
        if (format === "toon") {
          const lines = [
            `OK|mode=page|view=outline|id=${row.id}|version=${row.version}|title=${cell(row.title)}|headings=${headings.length}`,
            ...headings.map((heading) => `${heading.level}|${cell(heading.text)}|${heading.block_id ?? ""}`),
          ];
          return toonText(lines.join("\n"));
        }
        return c.json({ id: row.id, title: row.title, headings, version: row.version, ...canonicalFields }, 200, baseHeaders);
      }

      // #2/#6: the read view now carries the note's tag list, so an agent can see what it is
      // about to edit (and what PUT/PATCH would keep) without re-parsing `content_md`.
      let tags: string[] = [];
      try {
        const parsedTags = JSON.parse(row.tags_json || "[]") as unknown;
        if (Array.isArray(parsedTags)) tags = parsedTags.filter((t): t is string => typeof t === "string");
      } catch {
        tags = [];
      }
      const include = c.req.query("include") ?? "content_md";
      const foldResult = foldRequested && (include === "content_md" || include === "all")
        ? foldLargeBlocks(row.content, { svg: foldSvg, code: foldCode })
        : { content: row.content, folded: [] as Array<{ lang: string; bytes: number; placeholder: string }> };
      if (format === "toon") {
        const header = `OK|mode=page|view=full|id=${row.id}|version=${row.version}|status=${row.status}|folder=${cell(row.folder ?? "")}|pinned=${row.pinned ? 1 : 0}|tags=${cell(tags.join(","))}|title=${cell(row.title)}`;
        return toonText(`${header}\n${foldResult.content}`);
      }

      const res: Record<string, unknown> = {
        id: row.id,
        title: row.title,
        version: row.version,
        last_actor: row.last_actor,
        actor_kind: classifyActor(row.last_actor, await actorSet()),
        status: row.status,
        folder: row.folder ?? "",
        pinned: Boolean(row.pinned),
        tags,
        created_at: row.created_at,
        updated_at: row.updated_at,
        locked: Boolean(row.locked),
        locked_by: row.locked_by ?? null,
        locked_at: row.locked_at ?? null,
        ...canonicalFields,
      };
      // The insight belongs to this note, so it travels with it: a reader who reopens the note
      // (or another device that opens it) sees the last generated insight instead of an empty
      // panel, and `insight_version < version` is what marks it stale.
      res.insight_md = row.insight_md ?? null;
      res.insight_version = row.insight_version ?? null;
      res.insight_updated_at = row.insight_updated_at ?? null;
      if (include === "content_md" || include === "all") res.content_md = foldResult.content;
      if (foldRequested) res.folded_blocks = foldResult.folded;
      if (include === "blocks" || include === "all") res.blocks = publicBlocks(markdownToBlocks(row.content));
      if (diffFallback) res.diff_fallback = diffFallback;
      return c.json(res, 200, baseHeaders);
    });

}

export function registerNoteBlockRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, safeSyncWikilinkEdges, syncRenamedWikilinks, computeTags, memoWriteApplied, memoIngestHash, authenticate, emitChange } = ctx;

    // 6. Patch Blocks (optimistic locking)
    app.patch(`${prefix}/pages/:id/blocks`, async (c) => {
      const timer = createWriteTimer();
      const startedAt = nowMs();
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      timer.mark("auth", nowMs() - startedAt);
      const auth = c.get("auth");
      const id = c.req.param("id");
      const row = await timer.step("read", () => deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]));
      if (!row) return c.text(errText("page_not_found", 404).body, 404);

      // A block patch replaces body text, so it gets the same 1 MiB ceiling as PUT/ingest
      // instead of reading whatever the caller sent into memory first.
      const read = await readJsonBody(c, MAX_INGEST_BYTES);
      if (read.tooLarge) return c.text("ERR|payload_too_large", 413);
      const body = read.value as {
        expected_version?: number;
        ops?: Array<{ op: "replace" | "insert" | "delete"; target: string; position?: "before" | "after"; text?: string }>;
        tags?: unknown;
        folder?: unknown;
        pinned?: unknown;
        status?: unknown;
        edit_reason?: unknown;
      } | null;
      if (!body || typeof body.expected_version !== "number" || !Array.isArray(body.ops)) {
        return c.text(errText("invalid_patch_payload", 400).body, 400);
      }
      const meta = parseMemoMeta(body);
      if (!meta.ok) return c.text(errText(meta.code, 400).body, 400);
      const reason = parseEditReason(body.edit_reason);
      if (!reason.ok) return c.text(errText("invalid_edit_reason", 400).body, 400);
      // A lock, a comment-only token and the folder allow-list are checked before any work is
      // done: a refused write must not parse, diff or reindex a note first.
      const guarded = guardResponse(c, checkNoteWrite(auth, row, { targetFolder: meta.folder ?? null }));
      if (guarded) return guarded;
      const explicitTags = parseExplicitTags(body.tags);
      if (!explicitTags.ok) return c.text(errText(explicitTags.code, 400).body, 400);
      // An empty op list or an unknown op used to bump the version with no visible change.
      const PATCH_OPS = new Set(["replace", "insert", "delete"]);
      if (body.ops.length === 0 || !body.ops.every((op) => op && typeof op.op === "string" && PATCH_OPS.has(op.op))) {
        return c.text(errText("invalid_patch_payload", 400).body, 400);
      }
      if (body.expected_version !== row.version) {
        return versionConflictResponse(c, deps, row, body.expected_version, await actorSet());
      }

      const blocks = markdownToBlocks(row.content);
      for (const op of body.ops) {
        const idx = blocks.findIndex((b) => b.id === op.target);
        if (idx === -1) return c.text(errText("invalid_target", 400).body, 400);
        if (op.op === "replace") {
          // Headings, paragraphs, callouts and code can be replaced textually. A table or a
          // nested list has no single-safe text form, so editing one must go through PUT
          // (a replace there would silently flatten the structure).
          const current = blocks[idx];
          if (current.type === "table" || current.type === "list") {
            return c.text(errText("unsupported_block_edit", 400).body, 400);
          }
          if (current.type === "code") {
            // Keep the fence and language: the raw source held them.
            blocks[idx] = { ...current, text: replaceCodeBlockText(current.raw, op.text ?? ""), raw: undefined };
          } else {
            // Drop `raw` so the edited text is re-rendered; keep `sep` so spacing survives.
            blocks[idx] = { ...current, text: op.text ?? "", raw: undefined };
          }
        } else if (op.op === "delete") {
          blocks.splice(idx, 1);
        } else if (op.op === "insert") {
          const newBlocks = markdownToBlocks(op.text ?? "");
          // Fresh ids start after every existing id: `b0` from the snippet must never
          // collide with the current `b0`, or a later op in this request could edit
          // the wrong block (get-original-id lookup stays intact).
          const maxId = blocks.reduce((max, b) => {
            const n = Number(b.id.slice(1));
            return Number.isFinite(n) ? Math.max(max, n) : max;
          }, -1);
          const pos = op.position === "before" ? idx : idx + 1;
          blocks.splice(
            pos,
            0,
            ...newBlocks.map((b, i) => ({ ...b, id: `b${maxId + 1 + i}` })),
          );
        }
      }

      const nextContent = blocksToMarkdown(blocks);
      // A patch that leaves nothing behind would erase the note without saying so; PUT
      // refuses empty content, so PATCH must match it (`ERR|empty_content`).
      if (!nextContent.trim()) return c.text(errText("empty_content", 400).body, 400);
      const nextTitle = extractTitle(nextContent);
      const nextVersion = row.version + 1;
      const now = new Date().toISOString();
      const nextTags =
        explicitTags.tags !== undefined
          ? mergeTags(explicitTags.tags, nextContent)
          : computeTags(row.tags_json, row.content, nextContent);
      if (nextTags.length > MAX_TAGS) return c.text(errText("too_many_tags", 400).body, 400);
      const nextHash = await memoIngestHash(nextContent);

      // Optimistic lock and history stay in one transaction: the snapshot only inserts when
      // the guarded UPDATE applied, so a failed write can never leave a stray snapshot behind.
      // One `batch()` is one D1 round trip: the row update, its history snapshot and the
      // ingest-hash clash decision (a `CASE` over the same table) all travel together.
      const patchRes = await timer.step("batch", () => deps.storage.batch([
        {
          sql: `UPDATE memos SET content = ?, title = ?, summary_l0 = ?, headings_json = ?, tags_json = ?, version = ?, last_actor = ?, updated_at = ?, ingest_hash = CASE WHEN EXISTS (SELECT 1 FROM memos WHERE ingest_hash = ? AND id != ?) THEN NULL ELSE ? END, folder = ?, pinned = ?, status = ?
                WHERE id = ? AND version = ? AND status != 'trashed'`,
          params: [
            nextContent,
            nextTitle,
            extractSummaryL0(nextContent),
            JSON.stringify(extractHeadingsL1(nextContent)),
            JSON.stringify(nextTags),
            nextVersion,
            auth.agentId,
            now,
            nextHash,
            id,
            nextHash,
            meta.folder ?? (row.folder ?? ""),
            meta.pinned === undefined ? Number(row.pinned ?? 0) : meta.pinned ? 1 : 0,
            meta.status ?? (row.status === "archived" ? "archived" : "normal"),
            id,
            Number(body.expected_version),
          ],
        },
        {
          sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at, edit_reason)
                SELECT ?, ?, ?, ?, 'patch', ?, ?, ?
                WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND status != 'trashed')
                  AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
          params: [
            crypto.randomUUID(),
            id,
            row.version,
            row.content,
            auth.agentId,
            now,
            reason.value,
            id,
            nextVersion,
            nextContent,
            id,
            row.version,
          ],
        },
      ]));
      // D-2: the snapshot commits only when this request's guarded UPDATE actually applied.
      if (batchChanges(patchRes[0]) !== 1 && !(await memoWriteApplied(id, nextVersion, nextContent))) {
        return raceConflictResponse(c, deps, actorSet, id, Number(body.expected_version));
      }
      // The note is committed here. Everything below is derived state (graph edges, the mention
      // inbox, the vector index): it runs after the response on Workers, and a lost pass is
      // rebuilt by the next graph repair instead of being paid for by the person saving.
      await scheduleWriteTail(c, "patch.blocks", id, timer, [
        ["tail.wikilinks", () => safeSyncWikilinkEdges(id, nextContent)],
        ["tail.wikilink_rename", nextTitle !== row.title ? () => syncRenamedWikilinks(id, nextTitle) : null],
        ["tail.mentions", () => syncNoteMentions(deps, actorSet, id, nextContent, auth.agentId)],
        [
          "tail.vector",
          deps.vector
            ? () => deps.vector!.upsert(id, `${nextTitle}\n${nextContent}`, { status: "normal" }).catch(() => undefined)
            : null,
        ],
      ]);

      await emitChange(c, "note.updated", { id, title: nextTitle, version: nextVersion }, auth.agentId, {
        via: "blocks",
        folder: meta.folder ?? (row.folder ?? ""),
      });
      logWriteTiming("patch.blocks", id, timer, { phase: "response" });
      return c.json({ ok: true, id, version: nextVersion, title: nextTitle, url: noteWebUrl(id) });
    });

}

export function registerNoteWriteRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, safeSyncWikilinkEdges, syncRenamedWikilinks, computeTags, memoWriteApplied, memoIngestHash, lintNote, authenticate, emitChange } = ctx;

    // 6b. Replace Full Markdown (optimistic locking)
    app.put(`${prefix}/pages/:id`, async (c) => {
      const timer = createWriteTimer();
      const startedAt = nowMs();
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      timer.mark("auth", nowMs() - startedAt);
      const auth = c.get("auth");
      const id = c.req.param("id");
      const row = await timer.step("read", () => deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]));
      if (!row) {
        // A normal save must never quietly pull a trashed note back out of the trash: say which
        // state the note is in so the UI can offer "restore first" instead of a bare 404.
        const trashed = await deps.storage.first<{ version: number }>(
          "SELECT version FROM memos WHERE id = ? AND status = 'trashed'",
          [id],
        );
        if (trashed) return c.text(errText("page_trashed", 409).body, 409);
        return c.text(errText("page_not_found", 404).body, 404);
      }

      const body = await readJsonBody(c, MAX_INGEST_BYTES);
      if (body.tooLarge) return c.text("ERR|payload_too_large", 413);
      const parsedBody = body.value as {
        expected_version?: unknown;
        content?: unknown;
        content_md?: unknown;
        tags?: unknown;
        folder?: unknown;
        pinned?: unknown;
        status?: unknown;
        edit_reason?: unknown;
      } | null;
      const raw = parsedBody?.content_md ?? parsedBody?.content;
      const usedContentAlias = parsedBody?.content_md === undefined && typeof parsedBody?.content === "string";
      if (!parsedBody || typeof parsedBody.expected_version !== "number" || typeof raw !== "string" || !raw.trim()) {
        const missing: string[] = [];
        if (!parsedBody || typeof parsedBody.expected_version !== "number") missing.push("expected_version");
        if (typeof raw !== "string" || !raw.trim()) missing.push("content_md");
        return errWithHint(
          c,
          "invalid_patch_payload",
          400,
          `PUT /pages/:id requires 'content_md' (Markdown string) and 'expected_version' (number). Missing or invalid: ${missing.join(", ")}. ('content' is accepted as an alias of 'content_md'.)`,
          {
            missing,
            received_fields: receivedFields(parsedBody),
            allowed_fields: ["content_md", "expected_version", "tags", "folder", "pinned", "status", "edit_reason"],
          },
        );
      }
      const meta = parseMemoMeta(parsedBody);
      if (!meta.ok) return c.text(errText(meta.code, 400).body, 400);
      const reason = parseEditReason(parsedBody.edit_reason);
      if (!reason.ok) return c.text(errText("invalid_edit_reason", 400).body, 400);
      const explicitTags = parseExplicitTags(parsedBody.tags);
      if (!explicitTags.ok) return c.text(errText(explicitTags.code, 400).body, 400);
      const guarded = guardResponse(c, checkNoteWrite(auth, row, { targetFolder: meta.folder ?? null }));
      if (guarded) return guarded;
      if (parsedBody.expected_version !== row.version) {
        return versionConflictResponse(c, deps, row, parsedBody.expected_version, await actorSet());
      }

      const nextContent = stripFrontmatter(raw);
      // #3: a body that is *only* frontmatter strips down to nothing. Refusing it here keeps the
      // note as it was instead of writing an empty memo and bumping the version for it.
      if (!nextContent.trim()) return c.text(errText("empty_content", 400).body, 400);
      const nextTitle = extractTitle(nextContent);
      const nextVersion = row.version + 1;
      const now = new Date().toISOString();
      const nextTags =
        explicitTags.tags !== undefined
          ? mergeTags(explicitTags.tags, nextContent)
          : computeTags(row.tags_json, row.content, nextContent);
      // #1/#2: one note takes at most 40 tags, the same ceiling as ingest and import.
      if (nextTags.length > MAX_TAGS) return c.text(errText("too_many_tags", 400).body, 400);
      if (tagsTooLong(nextTags)) return c.text(errText("tag_too_long", 400).body, 400);
      const nextHash = await memoIngestHash(nextContent);
      const nextFolder = meta.folder ?? (row.folder ?? "");
      const nextPinned = meta.pinned === undefined ? Number(row.pinned ?? 0) : meta.pinned ? 1 : 0;
      const nextStatus = meta.status ?? (row.status === "archived" ? "archived" : "normal");

      // See PATCH above: the optimistic lock and its history snapshot commit together, and the
      // ingest-hash clash is decided inside the same statement instead of a second round trip.
      const putRes = await timer.step("batch", () => deps.storage.batch([
        {
          sql: `UPDATE memos SET content = ?, title = ?, summary_l0 = ?, headings_json = ?, tags_json = ?, version = ?, last_actor = ?, updated_at = ?, ingest_hash = CASE WHEN EXISTS (SELECT 1 FROM memos WHERE ingest_hash = ? AND id != ?) THEN NULL ELSE ? END, folder = ?, pinned = ?, status = ?
                WHERE id = ? AND version = ? AND status != 'trashed'`,
          params: [
            nextContent,
            nextTitle,
            extractSummaryL0(nextContent),
            JSON.stringify(extractHeadingsL1(nextContent)),
            JSON.stringify(nextTags),
            nextVersion,
            auth.agentId,
            now,
            nextHash,
            id,
            nextHash,
            nextFolder,
            nextPinned,
            nextStatus,
            id,
            Number(parsedBody.expected_version),
          ],
        },
        {
          sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at, edit_reason)
                SELECT ?, ?, ?, ?, 'edit', ?, ?, ?
                WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND status != 'trashed')
                  AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
          params: [
            crypto.randomUUID(),
            id,
            row.version,
            row.content,
            auth.agentId,
            now,
            reason.value,
            id,
            nextVersion,
            nextContent,
            id,
            row.version,
          ],
        },
      ]));
      // D-2: the snapshot above is inserted only when this transaction's own UPDATE landed (the
      // row is at `nextVersion` with exactly `nextContent`), so a lost lock never leaves a second,
      // duplicate history entry behind.
      if (batchChanges(putRes[0]) !== 1 && !(await memoWriteApplied(id, nextVersion, nextContent))) {
        return raceConflictResponse(c, deps, actorSet, id, Number(parsedBody.expected_version));
      }
      // Derived state after the commit — see PATCH above. On Workers the response leaves at
      // once and this lands behind `ctx.waitUntil`.
      await scheduleWriteTail(c, "put.page", id, timer, [
        ["tail.wikilinks", () => safeSyncWikilinkEdges(id, nextContent)],
        ["tail.wikilink_rename", nextTitle !== row.title ? () => syncRenamedWikilinks(id, nextTitle) : null],
        ["tail.mentions", () => syncNoteMentions(deps, actorSet, id, nextContent, auth.agentId)],
        [
          "tail.vector",
          deps.vector
            ? () => deps.vector!.upsert(id, `${nextTitle}\n${nextContent}`, { status: "normal" }).catch(() => undefined)
            : null,
        ],
      ]);

      await emitChange(c, "note.updated", { id, title: nextTitle, version: nextVersion }, auth.agentId, {
        via: "put",
        folder: nextFolder,
        tags: nextTags,
      });
      // Lint after the commit: the note is already saved when these are computed, so a slow read
      // here can cost the writer milliseconds but never their edit.
      const lint = await lintNote(nextContent, nextTitle);
      logWriteTiming("put.page", id, timer, { phase: "response" });
      // `title` travels back with the save: the list row, the breadcrumb and the document title
      // all read it from this answer instead of re-reading the note to find out what it became.
      return c.json({
        ok: true,
        id,
        version: nextVersion,
        title: nextTitle,
        folder: nextFolder,
        pinned: Boolean(nextPinned),
        status: nextStatus,
        tags: nextTags,
        updated_at: now,
        url: noteWebUrl(id),
        ...(usedContentAlias ? { deprecated_fields: ["content"] } : {}),
        ...(lint.warnings.length ? { warnings: lint.warnings } : {}),
      });
    });

    // 6c. Organise a note without editing its body: folder, pin, archive.
    const applyMemoFlags = async (
      id: string,
      auth: AuthIdentity,
      current: MemoRow,
      patch: { pinned?: boolean; status?: "normal" | "archived" },
    ): Promise<
      | { ok: true; id: string; pinned: boolean; status: string; version: number; updated_at: string }
      | { ok: false }
    > => {
      const pinned = patch.pinned === undefined ? Number(current.pinned ?? 0) : patch.pinned ? 1 : 0;
      const status = patch.status ?? (current.status === "archived" ? "archived" : "normal");
      const now = new Date().toISOString();
      // Audit · Consistency: pin/archive are real changes, so they bump `version` exactly like
      // `PATCH /pages/:id`. A `?since_version=` reader and the history list now see them instead
      // of a note that moved in the list while its version stood still.
      const nextVersion = Number(current.version) + 1;
      const res = await deps.storage.batch([
        {
          sql: "UPDATE memos SET pinned = ?, status = ?, last_actor = ?, updated_at = ?, version = ? WHERE id = ? AND version = ? AND status != 'trashed'",
          params: [pinned, status, auth.agentId, now, nextVersion, id, current.version],
        },
        {
          // The snapshot of the note as it was before the flag change, so `history` shows why the
          // version moved. Inserted only when this request's own guarded UPDATE landed.
          sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at)
                SELECT ?, ?, ?, ?, 'organize', ?, ?
                WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND status != 'trashed')
                  AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
          params: [
            crypto.randomUUID(),
            id,
            current.version,
            current.content,
            auth.agentId,
            now,
            id,
            nextVersion,
            current.content,
            id,
            current.version,
          ],
        },
      ]);
      if (batchChanges(res[0]) !== 1) {
        // D1 has answered an applied write with `changes: 0`; confirm by reading the row back.
        const after = await deps.storage.first<{ pinned: number; status: string; version: number }>(
          "SELECT pinned, status, version FROM memos WHERE id = ?",
          [id],
        );
        if (
          !after ||
          Number(after.version) !== nextVersion ||
          Number(after.pinned) !== pinned ||
          after.status !== status
        ) {
          return { ok: false };
        }
      }
      if (status === "archived") {
        await deps.storage.execute("UPDATE public_posts SET status = 'archived' WHERE memo_id = ?", [id]).catch(() => {});
      }
      return { ok: true, id, pinned: Boolean(pinned), status, version: nextVersion, updated_at: now };
    };

    app.patch(`${prefix}/pages/:id`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const id = c.req.param("id");
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]);
      if (!row) return c.text(errText("page_not_found", 404).body, 404);
      const read = await readJsonBody(c, MAX_INGEST_BYTES);
      if (read.tooLarge) return c.text("ERR|payload_too_large", 413);
      const body = (read.value ?? {}) as {
        folder?: unknown;
        pinned?: unknown;
        status?: unknown;
        tags?: unknown;
        expected_version?: unknown;
        superseded_by?: unknown;
      };
      const meta = parseMemoMeta(body);
      if (!meta.ok) return c.text(errText(meta.code, 400).body, 400);
      const explicitTags = parseExplicitTags(body.tags);
      if (!explicitTags.ok) return c.text(errText(explicitTags.code, 400).body, 400);
      // `superseded_by` (vooy QA #9): the canonical note that replaces this snapshot. Accepts a
      // full id or a unique short id; `null`/"" clears the pointer. It is organise metadata, so
      // it bumps `version` and `updated_at` like a folder or tag change.
      let supersededBy: string | null | undefined = undefined;
      if (body.superseded_by !== undefined) {
        if (body.superseded_by === null || body.superseded_by === "") {
          supersededBy = null;
        } else if (typeof body.superseded_by === "string") {
          const resolved = await resolveMemoId(deps.storage, body.superseded_by);
          if (resolved.ambiguous || resolved.id === id) {
            return errWithHint(c, "invalid_superseded_by", 400, "'superseded_by' must name one other live note (full id or unique short id); use null to clear.", {
              field: "superseded_by",
            });
          }
          const target = await deps.storage.first<{ id: string }>(
            "SELECT id FROM memos WHERE id = ? AND status != 'trashed'",
            [resolved.id],
          );
          if (!target) {
            return errWithHint(c, "invalid_superseded_by", 400, "'superseded_by' names no live note — check the id (a trashed note cannot be a canonical target).", {
              field: "superseded_by",
              received_fields: receivedFields(body),
            });
          }
          supersededBy = target.id;
        } else {
          return errWithHint(c, "invalid_superseded_by", 400, "'superseded_by' must be a note id string or null.", { field: "superseded_by" });
        }
      }
      if (
        meta.folder === undefined &&
        meta.pinned === undefined &&
        meta.status === undefined &&
        explicitTags.tags === undefined &&
        body.superseded_by === undefined
      ) {
        if (hintsWanted(c)) {
          return errWithHint(
            c,
            "invalid_patch_payload",
            400,
            "PATCH /pages/:id organises a note: send at least one of folder, pinned, status, tags, superseded_by (plus optional expected_version).",
            {
              allowed_fields: ["folder", "pinned", "status", "tags", "superseded_by", "expected_version"],
              received_fields: receivedFields(body),
            },
          );
        }
        return c.text(errText("invalid_patch_payload", 400).body, 400);
      }
      const guarded = guardResponse(c, checkNoteWrite(c.get("auth"), row, { targetFolder: meta.folder ?? null }));
      if (guarded) return guarded;
      if (body.expected_version !== undefined) {
        if (typeof body.expected_version !== "number") return c.text(errText("invalid_patch_payload", 400).body, 400);
        if (body.expected_version !== row.version) {
          return versionConflictResponse(c, deps, row, body.expected_version, await actorSet());
        }
      }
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
      if (explicitTags.tags !== undefined) {
        // An explicit list replaces the caller-chosen tags while the body's hashtags always count.
        tags = mergeTags(explicitTags.tags, row.content);
        if (tags.length > MAX_TAGS) return c.text(errText("too_many_tags", 400).body, 400);
        if (tagsTooLong(tags)) return c.text(errText("tag_too_long", 400).body, 400);
      }
      // R1 + #14 + #15: organising a note is a real change, so it bumps the version. An editor
      // holding the old version then gets a clean 409 (folder/pin/status conflict) instead of
      // silently overwriting a move that happened after they opened the note.
      const nextVersion = row.version + 1;
      const nextSupersededBy = supersededBy === undefined ? (row.superseded_by ?? null) : supersededBy;
      const organizeRes = await deps.storage.batch([
        {
          sql: "UPDATE memos SET folder = ?, pinned = ?, status = ?, tags_json = ?, superseded_by = ?, last_actor = ?, updated_at = ?, version = ? WHERE id = ? AND version = ? AND status != 'trashed'",
          params: [folder, pinned, status, JSON.stringify(tags), nextSupersededBy, c.get("auth").agentId, now, nextVersion, id, row.version],
        },
        {
          sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at)
                SELECT ?, ?, ?, ?, 'organize', ?, ?
                WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND status != 'trashed')
                  AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
          params: [
            crypto.randomUUID(),
            id,
            row.version,
            row.content,
            c.get("auth").agentId,
            now,
            id,
            nextVersion,
            row.content,
            id,
            row.version,
          ],
        },
      ]);
      if (batchChanges(organizeRes[0]) !== 1) {
        // Same D1 caveat: verify the row really is at `nextVersion` with these flags.
        const after = await deps.storage.first<{ version: number; folder: string; pinned: number; status: string }>(
          "SELECT version, folder, pinned, status FROM memos WHERE id = ?",
          [id],
        );
        if (
          !after ||
          Number(after.version) !== nextVersion ||
          (after.folder ?? "") !== (folder ?? "") ||
          Number(after.pinned) !== pinned ||
          after.status !== status
        ) {
          return raceConflictResponse(c, deps, actorSet, id, typeof body.expected_version === "number" ? body.expected_version : row.version);
        }
      }
      await emitChange(c, "note.organized", { id, title: row.title, version: nextVersion }, c.get("auth").agentId, {
        folder,
        pinned: Boolean(pinned),
        status,
      });
      return c.json({
        ok: true,
        id,
        version: nextVersion,
        folder: meta.folder === undefined ? undefined : folder,
        pinned: Boolean(pinned),
        status,
        tags,
        superseded_by: nextSupersededBy,
        updated_at: now,
        url: noteWebUrl(id),
      });
    });

    // Pin / archive shortcuts: POST with no body (the note id decides the target state).
    const flagRoutes: Array<{ suffix: string; patch: { pinned?: boolean; status?: "normal" | "archived" } }> = [
      { suffix: ":id/pin", patch: { pinned: true } },
      { suffix: ":id/unpin", patch: { pinned: false } },
      { suffix: ":id/archive", patch: { status: "archived" } },
      { suffix: ":id/unarchive", patch: { status: "normal" } },
    ];
    for (const route of flagRoutes) {
      app.post(`${prefix}/pages/${route.suffix}`, async (c) => {
        const authErr = await authenticate(c, true);
        if (authErr) return authErr;
        const id = c.req.param("id") ?? "";
        const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]);
        if (!row) return c.text(errText("page_not_found", 404).body, 404);
        // Pin/archive is still a write: a locked or out-of-scope note is refused the same way.
        const guarded = guardResponse(c, checkNoteWrite(c.get("auth"), row));
        if (guarded) return guarded;
        const out = await applyMemoFlags(id, c.get("auth"), row, route.patch);
        if (!out.ok) return raceConflictResponse(c, deps, actorSet, id, row.version);
        await emitChange(c, "note.organized", { id, title: row.title, version: out.version }, c.get("auth").agentId, {
          via: route.suffix.replace(":id/", ""),
          pinned: out.pinned,
          status: out.status,
        });
        return c.json({ ...out, url: noteWebUrl(id) });
      });
    }

}

export function registerNoteDeleteRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, safeSyncWikilinkEdges, syncInboundWikilinks, computeTags, memoStatusApplied, authenticate, emitChange } = ctx;

    // 7. Soft Delete (hard=true allowed only for owner/admin) & Restore
    app.delete(`${prefix}/pages/:id`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const id = c.req.param("id");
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
          { sql: "DELETE FROM comments WHERE memo_id = ?", params: [id] },
          { sql: "DELETE FROM edges WHERE memo_id = ? OR src_id = ? OR dst_id = ?", params: [id, id, id] },
          // A purged note must not keep a public share link alive or stay a wikilink target.
          { sql: "DELETE FROM public_shares WHERE memo_id = ?", params: [id] },
          { sql: "DELETE FROM mentions WHERE memo_id = ?", params: [id] },
          { sql: "DELETE FROM wikilink_refs WHERE src_id = ?", params: [id] },
          { sql: "DELETE FROM memos WHERE id = ?", params: [id] },
        ]);
        await deps.storage.execute("DELETE FROM public_posts WHERE memo_id = ?", [id]).catch(() => {});
        if (deps.vector) await deps.vector.delete(id).catch(() => {});
        // Only purge blobs no other note still references (trashed notes count: they can come back).
        let filesDeleted = 0;
        if (deps.blob && fileKeys.size > 0) {
          for (const key of fileKeys) {
            // Only purge a blob no other note still embeds — and only on an exact reference.
            const candidates = await deps.storage.query<{ content: string }>(
              "SELECT content FROM memos WHERE instr(content, ?) > 0",
              [key],
            );
            if (candidates.some((row) => embedsFileKey(row.content, key))) continue;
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
      await clearMentions(deps, "note", id);
      const now = new Date().toISOString();
      const nextVersion = row.version + 1;
      // A delete is a write: it bumps `version` under the same optimistic guard as an edit, so an
      // editor holding the old version gets a 409 instead of saving into a note that moved to the
      // trash behind their back.
      const delRes = await deps.storage.batch([
        {
          sql: "UPDATE memos SET status = 'trashed', deleted_at = ?, last_actor = ?, updated_at = ?, version = ? WHERE id = ? AND version = ? AND status != 'trashed'",
          params: [now, auth.agentId, now, nextVersion, id, row.version],
        },
        {
          sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at)
                SELECT ?, ?, ?, ?, 'delete', ?, ?
                WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND status = 'trashed')
                  AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
          params: [crypto.randomUUID(), id, row.version, row.content, auth.agentId, now, id, nextVersion, id, row.version],
        },
      ]);
      if (batchChanges(delRes[0]) !== 1 && !(await memoStatusApplied(id, "trashed", nextVersion))) {
        return raceConflictResponse(c, deps, actorSet, id, row.version);
      }
      await deps.storage.execute("UPDATE public_posts SET status = 'deleted' WHERE memo_id = ?", [id]).catch(() => {});
      await emitChange(c, "note.deleted", { id, title: row.title, version: nextVersion }, auth.agentId, { soft: true });
      return c.json({ ok: true, id, status: "trashed", version: nextVersion, deleted_at: now });
    });

    app.post(`${prefix}/pages/:id/restore`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      const id = c.req.param("id");
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status = 'trashed'", [id]);
      if (!row) return c.text(errText("trashed_page_not_found", 404).body, 404);
      // Restoring is a write like trashing: the same lock and folder scope decide it, so a scoped
      // token cannot pull a note out of the trash outside its folders (QA muse P2).
      const restoreGuard = guardResponse(c, checkNoteWrite(auth, row));
      if (restoreGuard) return restoreGuard;

      const now = new Date().toISOString();
      const nextVersion = row.version + 1;
      // Restoring is a write too: another device that restored (or purged) the same note first
      // wins, and this call reports a conflict rather than double-writing the state.
      const restored = await deps.storage.execute(
        "UPDATE memos SET status = 'normal', deleted_at = NULL, last_actor = ?, updated_at = ?, version = ? WHERE id = ? AND version = ? AND status = 'trashed'",
        [auth.agentId, now, nextVersion, id, row.version],
      );
      if (restored.changes !== 1 && !(await memoStatusApplied(id, "normal", nextVersion))) {
        return raceConflictResponse(c, deps, actorSet, id, row.version);
      }
      // Trashing a published note marks its public post `deleted`; restoring it puts the post
      // back, so the author does not find a dead link and a republish that answers 409
      // `ERR|already_published` (QA muse P2). A post the author unpublished is a deleted row,
      // not this one, so a deliberate unpublish is never revived.
      await deps.storage
        .execute("UPDATE public_posts SET status = 'normal', last_synced_at = ? WHERE memo_id = ? AND status = 'deleted'", [now, id])
        .catch(() => {});
      await safeSyncWikilinkEdges(id, row.content);
      await syncInboundWikilinks(row.title, id).catch(() => 0);
      await syncNoteMentions(deps, actorSet, id, row.content, auth.agentId);
      await emitChange(c, "note.restored", { id, title: row.title, version: nextVersion }, auth.agentId, { via: "restore" });
      return c.json({ ok: true, id, status: "normal", version: nextVersion, updated_at: now, url: noteWebUrl(id) });
    });

    // 8. Reindex (skip snapshot when unchanged)
    app.post(`${prefix}/pages/:id/reindex`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const id = c.req.param("id");
      const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status = 'normal'", [id]);
      if (!row) return c.text(errText("page_not_found", 404).body, 404);
      // Reindex rewrites title/summary/headings/tags and bumps `version`, so it is a write: a
      // locked note stays and an agent may only reindex inside its folders (QA keyring P2).
      const reindexGuard = guardResponse(c, checkNoteWrite(c.get("auth"), row));
      if (reindexGuard) return reindexGuard;

      const clean = stripFrontmatter(row.content);
      const nextTitle = extractTitle(clean);
      const nextL0 = extractSummaryL0(clean);
      const nextHeadings = JSON.stringify(extractHeadingsL1(clean));
      const nextTags = JSON.stringify(computeTags(row.tags_json, row.content, clean));

      if (nextTitle === row.title && nextL0 === row.summary_l0 && nextHeadings === row.headings_json && nextTags === row.tags_json) {
        return c.json({ ok: true, id, version: row.version, unchanged: 1 });
      }
      const nextVersion = row.version + 1;
      await deps.storage.execute(
        "UPDATE memos SET title = ?, summary_l0 = ?, headings_json = ?, tags_json = ?, version = ?, updated_at = ? WHERE id = ?",
        [nextTitle, nextL0, nextHeadings, nextTags, nextVersion, new Date().toISOString(), id],
      );
      if (deps.vector) {
        await deps.vector.upsert(id, `${nextTitle}\n${clean}`, { status: "normal" }).catch(() => {});
      }
      return c.json({ ok: true, id, version: nextVersion, unchanged: 0 });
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
        const id = c.req.param("id");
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
