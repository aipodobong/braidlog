import { prepareLifecycle } from "../notes/lifecycle.js";
import { withReadTiming } from "../http/timing.js";
import { noteShareState } from "../notes/status.js";
import { indexedHeadings, outlineHeadings } from "../notes/incremental.js";
import { parseReadOptionsFromQuery } from "../notes/read-options.js";
import { readNoteCore, readColumns } from "../notes/read.js";
import { blogTransition } from "../../lib/blog-lifecycle.js";
// One note: read, block patch, full replace, organise, delete and restore.
import { MAX_INGEST_BYTES, FILE_REF_RE } from "../constants.js";
import { errText, errWithHint, hintsWanted, receivedFields, batchChanges } from "../errors.js";
import { readJsonBody } from "../http/body.js";
import { noteWebUrl } from "../http/note-url.js";
import { etagMatches, weakEtagOf } from "../http/respond.js";
import { fileReferences } from "../files/access.js";
import { sharePiiCount } from "../../lib/public-share.js";
import { parseExplicitTags, parseMemoMeta } from "../notes/meta.js";
import { canonicalIdPrefix } from "../../lib/note-id.js";
import { extractSummaryL0, extractTitle, stripFrontmatter } from "../../lib/note-utils.js";
import { BLOCK_OPS, applyBlockOps, type BlockOp } from "../../lib/note-edit.js";
import { isAgentActor, carriesScope, checkNoteWrite, clearMentions, type GuardFailure } from "../notes/guardrails.js";
import { createWriteTimer, logWriteTiming, nowMs } from "../notes/after-write.js";
import { organizeNote } from "../notes/organize.js";
import { validMutationId } from "../notes/write.js";
import { commitNoteContent, parseEditReason, raceConflictResponse, scheduleNoteTail, versionConflictResponse } from "../notes/commit.js";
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

export { outlineHeadings };

export function registerNoteReadRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate } = ctx;

  /** A short, quote-free token for a representation part of the ETag. */
  const repToken = (value: string) => weakEtagOf(value).replace(/^W\/"/, "").replace(/"$/, "");

  // The work marker (0017) changes what a page read returns without bumping `version`, so its
  // state + actor + expiry enter the ETag as a short ASCII token (the actor id may be Hangul).
  const workTag = (row: MemoRow) =>
    row.work_state
      ? `-W${weakEtagOf(`${row.work_state}|${row.work_actor ?? ""}|${row.work_until ?? ""}|${row.work_at ?? ""}|${row.work_note ?? ""}`).replace(/^W\/"/, "").replace(/"$/, "")}`
      : "";
  const pageEtag = (row: MemoRow, representation: string, format: string) =>
    `"v${row.version}-${row.updated_at}-${row.insight_updated_at ?? ""}${row.locked ? `-L${row.locked_at ?? ""}` : ""}${workTag(row)}-${representation}-${format}"`;

  // HEAD /pages/:id — metadata only: ETag + X-Current-Version, no body (item #9).
  app.on("HEAD", `${prefix}/pages/:id`, async (c) => {
    const resolved = await resolveMemoId(deps.storage, c.req.param("id") ?? "");
    const [authErr, row] = await Promise.all([
      authenticate(c, false),
      deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ?", [resolved.id]),
    ]);
    if (authErr) return authErr;
    if (!row) return c.body(null, 404);
    if (row.status === "trashed") return c.body(null, 404);
    const etag = pageEtag(row, "full", "json");
    const headers: Record<string, string> = {
      ETag: etag,
      "Cache-Control": "private, no-cache",
      Vary: "Authorization, If-None-Match, Accept-Encoding",
      "X-Current-Version": String(row.version),
      "X-Updated-At": String(row.updated_at),
      "Content-Type": "application/json; charset=utf-8",
    };
    if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304, headers);
    return c.body(null, 200, headers);
  });

    // 5. Read Page (ETag/304 per view+format, view=summary|outline|full|meta|status,
    // include=content_md|blocks|all|none, ?format=toon compact wire format,
    // ?since_version=<N> incremental diff, ?section=<heading>&depth&occurrence / ?from=bN&count=M
    // section/window read, ?todos=open|done|all, ?fields= projection)
    app.get(`${prefix}/pages/:id`, withReadTiming, async (c) => {
      // A short id prefix (`a897fccc`) resolves to its one note before the read below.
      const resolved = await resolveMemoId(deps.storage, c.req.param("id"));
      const id = resolved.id;
      const parsed = parseReadOptionsFromQuery(new URL(c.req.url).searchParams);
      // The token check and the row read do not depend on each other, and the staging D1 sits a
      // continent away from the edge: running the two together turns what used to be sequential
      // round trips into one. Nothing is returned unless the caller passes the check below.
      const [authErr, row] = await Promise.all([
        authenticate(c, false),
        deps.storage.first<MemoRow>(`SELECT ${parsed.ok ? readColumns(parsed.options) : "id, status"} FROM memos WHERE id = ?`, [id]),
      ]);
      if (authErr) return authErr;

      // M1: trashed notes are never served by a read endpoint. (`?reason=delete` used to
      // bypass this and leaked deleted notes to any reader.) Restore is the only way back.
      if (!row) return c.text(errText("page_not_found", 404).body, 404);
      if (row.status === "trashed") return c.text(errText("page_trashed", 404).body, 404);

      if (!parsed.ok) return c.text("ERR|" + parsed.code, 400);
      const { view, format, sinceVersion, fallback, maxBytes, foldRequested, foldRaw, hasSection,
        sectionParam, depth, occurrence, hasFrom, fromParam, countParam, hasTodos, todoFilter,
        regularMode, fieldsParam, include, withShare } = parsed.options;
      c.set("readMode", sinceVersion !== null ? "diff" : regularMode);

      // The ETag names the representation a caller is asking for, not just the row: `view`
      // (summary/outline/full/meta/status), the `since_version` of a diff, a section/window/todo slice,
      // a field projection and the wire `format` are all part of it, so a summary ETag can never
      // answer 304 to a full read that was never sent.
      // The insight and lock markers stay too: neither bumps `version`, and both change the read.
      let representation: string;
      if (sinceVersion !== null) representation = `d${sinceVersion}`;
      else if (hasSection) representation = `sec-${repToken(`${sectionParam}|${depth ?? "all"}|${occurrence}`)}`;
      else if (hasFrom) representation = `win-${fromParam || "start"}-${countParam}`;
      else if (hasTodos) representation = `todos-${todoFilter}`;
      else representation = view;
      if (fieldsParam) representation += `-f${repToken(fieldsParam.join(","))}`;
      if ((sinceVersion !== null || regularMode !== "status") && include !== "content_md") representation += `-inc${include}`;
      if (foldRequested) representation += `-fold${foldRaw.replace(/[^a-z0-9]/g, "")}`;
      if (fallback) representation += `-fb${fallback}`;
      if (maxBytes !== undefined) representation += `-mb${maxBytes}`;
      // Link and publication changes do not bump the memo version.
      const hasState = sinceVersion === null && (regularMode === "status" || regularMode === "meta");
      const state = hasState || withShare ? await noteShareState(deps.storage, row, Date.now(), withShare && !hasState) : undefined;
      if (state) {
        representation += `-ws-${repToken(JSON.stringify(state))}`;
      }
      const etag = pageEtag(row, representation, format);
      const baseHeaders: Record<string, string> = {
        ETag: etag,
        "Cache-Control": "private, no-cache",
        Vary: "Authorization, If-None-Match, Accept-Encoding",
        "X-Current-Version": String(row.version),
      };
      if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304, baseHeaders);
      const result = await readNoteCore(ctx, row, { ...parsed.options, state });
      if (!result.ok) {
        const { code, hint, status, extra } = result;
        const error = "ERR|" + code;
        if (code === "invalid_max_bytes") return c.text(error, 400);
        if (maxBytes !== undefined) {
          const json = hintsWanted(c);
          const wire = json ? JSON.stringify({ ok: false, error, hint, ...extra }) : `${error}\n${hint}`;
          if (new TextEncoder().encode(wire).byteLength > maxBytes) {
            return json ? c.json({ ok: false, error }, status) : c.text(error, status);
          }
        }
        return errWithHint(c, code, status, hint, extra);
      }
      c.set("readMode", result.mode);
      return c.body(result.wire, 200, {
        ...baseHeaders, "Content-Type": format === "toon" ? "text/plain; charset=utf-8" : "application/json",
      });
    });

}

export function registerNoteBlockRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, authenticate } = ctx;

    // 6. Patch Blocks (optimistic locking)
    // Ops: replace | insert | delete (block target bN) · replace_text | replace_list_item |
    // replace_table_cell | toggle_todo (spot edits inside a block) · append | prepend | replace
    // with target_type:"heading" (section-addressed edits).
    app.patch(`${prefix}/pages/:id/blocks`, async (c) => {
      const timer = createWriteTimer();
      const startedAt = nowMs();
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      timer.mark("auth", nowMs() - startedAt);
      const auth = c.get("auth");
      const resolved = await resolveMemoId(deps.storage, c.req.param("id"));
      const id = resolved.id;
      const row = await timer.step("read", () => deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]));
      if (!row) return c.text(errText("page_not_found", 404).body, 404);

      // A block patch replaces body text, so it gets the same 1 MiB ceiling as PUT/ingest
      // instead of reading whatever the caller sent into memory first.
      const read = await readJsonBody(c, MAX_INGEST_BYTES);
      if (read.tooLarge) return c.text("ERR|payload_too_large", 413);
      const body = read.value as {
        expected_version?: number;
        ops?: BlockOp[];
        tags?: unknown;
        folder?: unknown;
        pinned?: unknown;
        status?: unknown;
        mutation_id?: unknown;
        edit_reason?: unknown;
      } | null;
      if (!body || typeof body.expected_version !== "number" || !Array.isArray(body.ops)) {
        return c.text(errText("invalid_patch_payload", 400).body, 400);
      }
      const meta = parseMemoMeta(body);
      if (!meta.ok) return c.text(errText(meta.code, 400).body, 400);
      if (!validMutationId(body.mutation_id)) return c.text(errText("invalid_mutation_id", 400).body, 400);
      const reason = parseEditReason(body.edit_reason);
      if (!reason.ok) return c.text(errText("invalid_edit_reason", 400).body, 400);
      // A lock, a comment-only token and the folder allow-list are checked before any work is
      // done: a refused write must not parse, diff or reindex a note first.
      const guarded = guardResponse(c, checkNoteWrite(auth, row, { targetFolder: meta.folder ?? null }));
      if (guarded) return guarded;
      const explicitTags = parseExplicitTags(body.tags);
      if (!explicitTags.ok) return c.text(errText(explicitTags.code, 400).body, 400);
      // An empty op list or an unknown op used to bump the version with no visible change.
      if (body.ops.length === 0 || !body.ops.every((op) => op && typeof op.op === "string" && BLOCK_OPS.has(op.op))) {
        return c.text(errText("invalid_patch_payload", 400).body, 400);
      }
      if (body.expected_version !== row.version) {
        return versionConflictResponse(c, deps, row, body.expected_version, await actorSet());
      }

      const applied = applyBlockOps(row.content, body.ops);
      if (!applied.ok) {
        const extra = applied.extra ?? {};
        const fail = (code: string, hint: string) => {
          if (hintsWanted(c)) return errWithHint(c, code, 400, hint, extra);
          return c.text(errText(code, 400).body, 400);
        };
        if (applied.code === "text_ambiguous") {
          const candidates = Array.isArray(extra.candidates)
            ? (extra.candidates as Array<{ block_id: string; count: number }>)
            : [];
          return fail(
            "text_ambiguous",
            `'${String(extra.find ?? "")}' matches ${String(extra.match_count ?? candidates.length)} times (blocks: ${candidates.map((x) => x.block_id).join(", ")}). Use a longer, unique find string, or match:"first" | "all".`,
          );
        }
        if (applied.code === "text_not_found") {
          return fail("text_not_found", `'${String(extra.find ?? "")}' was not found in any block. Check the exact substring (case-sensitive) in ?view=full&include=blocks.`);
        }
        if (applied.code === "section_not_found") {
          const headings = Array.isArray(extra.available_headings)
            ? (extra.available_headings as Array<{ text: string }>)
            : [];
          return fail(
            "section_not_found",
            `No heading matches. add "create_if_missing": true, or use one of: ${headings.map((h) => h.text).join(" | ")}.`,
          );
        }
        if (applied.code === "todo_not_found") {
          return fail("todo_not_found", `No checkbox at index ${String(extra.index ?? 0)} in block ${String(extra.block_id ?? "")} (found ${String(extra.block_checkboxes ?? 0)} checkboxes). Read GET /pages/${id}?todos=all.`);
        }
        return c.text(errText(applied.code as Parameters<typeof errText>[0], 400).body, 400);
      }

      const committed = await commitNoteContent({
        c,
        ctx,
        row,
        auth,
        nextContent: applied.content,
        mutationId: body.mutation_id,
        expectedVersion: Number(body.expected_version),
        reason: "patch",
        route: "patch.blocks",
        via: "blocks",
        editReason: reason.value,
        timer,
        meta: { folder: meta.folder, pinned: meta.pinned, status: meta.status },
        explicitTags: explicitTags.tags,
      });
      if (!committed.ok) {
        if (committed.code === "conflict") {
          return raceConflictResponse(c, deps, actorSet, id, Number(body.expected_version));
        }
        return c.text(errText(committed.code, 400).body, 400);
      }
      logWriteTiming("patch.blocks", id, timer, { phase: "response" });
      return c.json({
        ok: true,
        id,
        version: committed.version,
        mutation_id: committed.mutation_id,
        title: committed.title,
        url: noteWebUrl(id),
        replaced: applied.replaced,
        blocks: applied.blocks,
        ...(applied.toggled ? { toggled: applied.toggled } : {}),
        ...(applied.section ? { section: applied.section } : {}),
      });
    });

}

export function registerNoteWriteRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, lintNote, authenticate, emitChange } = ctx;

    // 6b. Replace Full Markdown (optimistic locking)
    app.put(`${prefix}/pages/:id`, async (c) => {
      const timer = createWriteTimer();
      const startedAt = nowMs();
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      timer.mark("auth", nowMs() - startedAt);
      const auth = c.get("auth");
      const id = (await resolveMemoId(deps.storage, c.req.param("id"))).id;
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
        mutation_id?: unknown;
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
            allowed_fields: ["content_md", "expected_version", "tags", "folder", "pinned", "status", "edit_reason", "mutation_id"],
          },
        );
      }
      const meta = parseMemoMeta(parsedBody);
      if (!meta.ok) return c.text(errText(meta.code, 400).body, 400);
      if (!validMutationId(parsedBody.mutation_id)) return c.text(errText("invalid_mutation_id", 400).body, 400);
      const reason = parseEditReason(parsedBody.edit_reason);
      if (!reason.ok) return c.text(errText("invalid_edit_reason", 400).body, 400);
      const explicitTags = parseExplicitTags(parsedBody.tags);
      if (!explicitTags.ok) return c.text(errText(explicitTags.code, 400).body, 400);
      const nextContent = stripFrontmatter(raw);
      const committed = await commitNoteContent({
        c, ctx, row, auth, nextContent, expectedVersion: parsedBody.expected_version,
        reason: "edit", route: "put.page", via: "put", editReason: reason.value, timer,
        mutationId: parsedBody.mutation_id, meta, explicitTags: explicitTags.tags,
      });
      if (!committed.ok) {
        if (committed.code === "guard") return guardResponse(c, committed.guard)!;
        if (committed.code === "conflict") {
          return raceConflictResponse(c, deps, actorSet, id, parsedBody.expected_version);
        }
        return c.text(errText(committed.code, 400).body, 400);
      }
      const lint = await lintNote(nextContent, committed.title);
      logWriteTiming("put.page", id, timer, { phase: "response" });
      return c.json({
        ...committed,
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
      const mutationId = crypto.randomUUID();
      const res = await deps.storage.batch([
        {
          sql: "UPDATE memos SET pinned = ?, status = ?, last_actor = ?, updated_at = ?, version = ?, mutation_id = ? WHERE id = ? AND version = ? AND status != 'trashed'" + (isAgentActor(auth) ? " AND locked = 0" : ""),
          params: [pinned, status, auth.agentId, now, nextVersion, mutationId, id, current.version],
        },
        ...(status === "archived" ? await blogTransition(deps.storage, id, "archived", nextVersion) : []),
        {
          // The snapshot of the note as it was before the flag change, so `history` shows why the
          // version moved. Inserted only when this request's own guarded UPDATE landed.
          sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at)
                SELECT ?, ?, ?, ?, 'organize', ?, ?
                WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND mutation_id = ? AND status != 'trashed')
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
            mutationId,
            id,
            current.version,
          ],
        },
      ]);
      if (batchChanges(res[0]) !== 1) {
        // D1 has answered an applied write with `changes: 0`; confirm by reading the row back.
        const after = await deps.storage.first<{ pinned: number; status: string; version: number; mutation_id: string | null }>(
          "SELECT pinned, status, version, mutation_id FROM memos WHERE id = ?",
          [id],
        );
        if (
          !after ||
          Number(after.version) !== nextVersion ||
          Number(after.pinned) !== pinned ||
          after.mutation_id !== mutationId ||
          after.status !== status
        ) {
          return { ok: false };
        }
      }
      return { ok: true, id, pinned: Boolean(pinned), status, version: nextVersion, updated_at: now };
    };

    app.patch(`${prefix}/pages/:id`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const id = (await resolveMemoId(deps.storage, c.req.param("id"))).id;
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
        mutation_id?: unknown;
        superseded_by?: unknown;
      };
      if (!validMutationId(body.mutation_id)) return c.text(errText("invalid_mutation_id", 400).body, 400);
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
            "PATCH /pages/:id organises a note: send at least one of folder, pinned, status, tags, superseded_by (plus optional expected_version and mutation_id).",
            {
              allowed_fields: ["folder", "pinned", "status", "tags", "superseded_by", "expected_version", "mutation_id"],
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
      const result = await organizeNote({
        c, ctx, auth: c.get("auth"), row, meta, explicitTags: explicitTags.tags,
        supersededBy, mutationId: body.mutation_id, via: "rest",
      });
      if (result.ok) return c.json(result);
      if (result.code === "conflict") return raceConflictResponse(c, deps, actorSet, id, row.version);
      return c.text(errText(result.code, 400).body, 400);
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
        const id = (await resolveMemoId(deps.storage, c.req.param("id") ?? "")).id;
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
      // Restoring is a write like trashing: the same lock and folder scope decide it, so a scoped
      // token cannot pull a note out of the trash outside its folders (QA muse P2).
      const restoreGuard = guardResponse(c, checkNoteWrite(auth, row));
      if (restoreGuard) return restoreGuard;

      const body = await c.req.json<unknown>().catch(() => null);
      const options = body && typeof body === "object" ? body as Record<string, unknown> : {};
      const { republish_link: link = false, republish_blog: blog = false } = options;
      if (typeof link !== "boolean" || typeof blog !== "boolean") return c.text("ERR|invalid_republish", 400);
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
        ...row, title: nextTitle, content: clean, version: result.version,
      }, true);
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
