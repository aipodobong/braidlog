import { blogTransition } from "../../lib/blog-lifecycle.js";
import { MAX_INGEST_BYTES } from "../constants.js";
import { errText, errWithHint, hintsWanted, receivedFields, batchChanges } from "../errors.js";
import { readJsonBody } from "../http/body.js";
import { noteWebUrl } from "../http/note-url.js";
import { parseExplicitTags, parseMemoMeta } from "../notes/meta.js";
import { snapshotMeta, stripFrontmatter } from "../../lib/note-utils.js";
import { BLOCK_OPS, applyBlockOps, type BlockOp } from "../../lib/note-edit.js";
import { isAgentActor, checkNoteWrite } from "../notes/guardrails.js";
import { createWriteTimer, logWriteTiming, nowMs } from "../notes/after-write.js";
import { parseExpiry } from "../notes/validity.js";
import { organizeNote } from "../notes/organize.js";
import { validMutationId } from "../notes/write.js";
import { commitNoteContent, parseEditReason, raceConflictResponse, versionConflictResponse } from "../notes/commit.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, AuthIdentity, MemoRow } from "../types.js";
import { guardResponse, resolveMemoId } from "./notes.js";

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
          sql: `INSERT INTO memo_snapshots (id, memo_id, version, content, reason, actor, created_at, title, content_bytes, lines_added, lines_removed, session_id)
                SELECT ?, ?, ?, ?, 'organize', ?, ?, ?, ?, ?, ?, ?
                WHERE EXISTS (SELECT 1 FROM memos WHERE id = ? AND version = ? AND content = ? AND mutation_id = ? AND status != 'trashed')
                  AND NOT EXISTS (SELECT 1 FROM memo_snapshots WHERE memo_id = ? AND version = ?)`,
          params: [
            crypto.randomUUID(),
            id,
            current.version,
            current.content,
            auth.agentId,
            now,
            ...snapshotMeta(current.content), auth.writeSessionId ?? mutationId,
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
        expired_at?: unknown;
      };
      if (!validMutationId(body.mutation_id)) return c.text(errText("invalid_mutation_id", 400).body, 400);
      const meta = parseMemoMeta(body);
      if (!meta.ok) return c.text(errText(meta.code, 400).body, 400);
      const explicitTags = parseExplicitTags(body.tags);
      if (!explicitTags.ok) return c.text(errText(explicitTags.code, 400).body, 400);
      const expiredAt = parseExpiry(body.expired_at);
      if (expiredAt === false) return c.text("ERR|invalid_expired_at", 400);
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
        body.superseded_by === undefined && expiredAt === undefined
      ) {
        if (hintsWanted(c)) {
          return errWithHint(
            c,
            "invalid_patch_payload",
            400,
            "PATCH /pages/:id organises a note: send at least one of folder, pinned, status, tags, superseded_by, expired_at (plus optional expected_version and mutation_id).",
            {
              allowed_fields: ["folder", "pinned", "status", "tags", "superseded_by", "expired_at", "expected_version", "mutation_id"],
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
        supersededBy, expiredAt, mutationId: body.mutation_id, via: "rest",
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
