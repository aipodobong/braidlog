import { indexedHeadings } from "../../notes/incremental.js";
import { applyDedup } from "../../notes/lifecycle.js";
import { MAX_TAGS, MAX_TAG_LEN } from "../../constants.js";
import { noteWebUrl } from "../../http/note-url.js";
import { diffBlocks, extractSummaryL0, extractTags, extractTitle, normalizeFolder, normalizeTags, publicBlocks, sha256Hex, stripFrontmatter } from "../../../lib/note-utils.js";
import { checkNoteScope, checkNoteWrite, checkTokenWrite } from "../../notes/guardrails.js";
import { parseWorkInput, workFromRow } from "../../../lib/note-work.js";
import { parseExplicitTags, parseMemoMeta } from "../../notes/meta.js";
import { parseExpiry } from "../../notes/validity.js";
import { organizeNote } from "../../notes/organize.js";
import { validMutationId } from "../../notes/write.js";
import { commitNoteContent, parseEditReason, scheduleNoteTail } from "../../notes/commit.js";
import { createWriteTimer } from "../../notes/after-write.js";
import { BLOCK_OPS, applyBlockOps, type BlockOp } from "../../../lib/note-edit.js";
import { applyDocumentEdge } from "../../../lib/note-section.js";
import { toggleTodoInContent } from "../../../lib/note-todos.js";
import { resolveMemoId } from "../notes.js";
import type { MemoRow } from "../../types.js";

import type { ToolCall } from "./call.js";

export async function callWriteTool(call: ToolCall): Promise<Response | undefined> {
  const { ctx, name, args, c, rpcId, rpcError, textResult } = call;
  const { deps, lintNote, emitChange } = ctx;
  const writeConflict = async (before: MemoRow, errorCode = "version_conflict") => {
    const latest = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ?", [before.id]);
    if (latest?.version === before.version && checkNoteWrite(c.get("auth"), latest)?.status === 423) {
      return rpcError(-32003, "ERR|note_locked", "note_locked");
    }
    return rpcError(-32009, "Version conflict", errorCode);
  };

  if (name === "ingest_note") {
    const auth = c.get("auth");
    if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
    if (auth.role === "read") return rpcError(-32003, "Read-only token cannot create notes", "forbidden_read_only_token");
    if (typeof args.content !== "string") {
      return rpcError(-32602, "Invalid params: content must be a string", "invalid_content");
    }
    // Optional folder and tags, validated exactly like REST ingest.
    let folder = "";
    if (args.folder !== undefined) {
      if (typeof args.folder !== "string") return rpcError(-32602, "Invalid params: folder must be a string", "invalid_folder");
      const normalized = normalizeFolder(args.folder);
      if (normalized === null) return rpcError(-32602, "Invalid params: invalid folder", "invalid_folder");
      folder = normalized;
    }
    let explicitTags: string[] = [];
    if (args.tags !== undefined) {
      if (!Array.isArray(args.tags) || !args.tags.every((tag) => typeof tag === "string")) {
        return rpcError(-32602, "Invalid params: tags must be an array of strings", "invalid_tags");
      }
      explicitTags = normalizeTags(args.tags);
    }
    // The same guard as REST ingest: a comment-only token creates nothing, and a scoped
    // token may only create inside its folders (the folder it asked for, or the root for
    // an unscoped token).
    const guard = checkTokenWrite(auth, { targetFolder: folder, bodyWrite: true });
    if (guard) return rpcError(-32003, guard.body, guard.body.replace(/^ERR\|/, ""));
    const content = stripFrontmatter(args.content);
    if (!content.trim()) return rpcError(-32602, "Empty content", "empty_content");
    const tags = [...new Set([...normalizeTags(explicitTags), ...extractTags(content)])];
    if (tags.some((tag) => tag.length > MAX_TAG_LEN)) return rpcError(-32602, "Tag is too long", "tag_too_long");
    if (tags.length > MAX_TAGS) return rpcError(-32602, "Too many tags", "too_many_tags");
    const hash = await sha256Hex(content);
    const existing = await deps.storage.first<MemoRow>(
      "SELECT * FROM memos WHERE ingest_hash = ?",
      [hash],
    );
    const dedupResponse = async (existing: MemoRow) => {
      const dedupGuard = checkTokenWrite(auth, { targetFolder: existing.folder ?? "", bodyWrite: false });
      if (dedupGuard) return rpcError(-32003, dedupGuard.body, dedupGuard.body.replace(/^ERR\|/, ""));
      // The same non-blocking warnings REST ingest gives (lint + unknown mentions), on a
      // dedup hit too: a repeated body with a typo'd @handle still deserves the warning.
      const dedupLint = await lintNote(content, extractTitle(content));
      const dedupWarnings = dedupLint.warnings.length ? { warnings: dedupLint.warnings } : {};
      const change = await applyDedup(ctx, c, auth, existing, explicitTags, "mcp_dedup_restore");
      if (change === "too_many_tags") return rpcError(-32602, "Too many tags", "too_many_tags");
      if (change === "conflict") return writeConflict(existing);
      return textResult({ ok: true, id: existing.id, dedup: 1, ...change, ...dedupWarnings });
    };
    if (existing) return dedupResponse(existing);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const title = extractTitle(content);
    try {
      await deps.storage.execute(
        "INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, ingest_hash, created_at, updated_at, folder, pinned) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'normal', ?, ?, ?, ?, 0)",
        [id, content, title, extractSummaryL0(content), JSON.stringify(indexedHeadings(content)), JSON.stringify(tags), auth.agentId, hash, now, now, folder],
      );
    } catch {
      const race = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE ingest_hash = ?", [hash]);
      if (race) return dedupResponse(race);
      return rpcError(-32603, "Could not create the note", "ingest_failed");
    }
    await scheduleNoteTail(c, ctx, "ingest_note", createWriteTimer(), {
      id, version: 1, title, content, status: "normal", last_actor: auth.agentId,
    }, false);
    const newLint = await lintNote(content, title);
    await emitChange(c, "note.created", { id, title, version: 1 }, auth.agentId, { via: "mcp", folder, tags });
    return textResult({
      ok: true,
      id,
      version: 1,
      dedup: 0,
      actor: auth.agentId,
      folder,
      tags,
      ...(newLint.warnings.length ? { warnings: newLint.warnings } : {}),
    });
  }

  if (name === "update_note") {
    const auth = c.get("auth");
    if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
    if (auth.role === "read") return rpcError(-32003, "Read-only token cannot edit notes", "forbidden_read_only_token");
    if (typeof args.id !== "string" || !args.id.trim()) {
      return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
    }
    if (typeof args.content !== "string") {
      return rpcError(-32602, "Invalid params: content must be a string", "invalid_content");
    }
    if (!validMutationId(args.mutation_id)) return rpcError(-32602, "Invalid params: mutation_id", "invalid_mutation_id");
    if (typeof args.expected_version !== "number" || !Number.isInteger(args.expected_version) || args.expected_version < 1) {
      return rpcError(-32602, "Invalid params: expected_version must be a positive integer", "invalid_expected_version");
    }
    const id = (await resolveMemoId(deps.storage, args.id)).id;
    const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]);
    if (!row) return rpcError(-32004, "Note not found");
    const reason = parseEditReason(args.edit_reason);
    if (!reason.ok) return rpcError(-32602, "Invalid edit reason", "invalid_edit_reason");
    const tags = parseExplicitTags(args.tags);
    if (!tags.ok) return rpcError(-32602, "Invalid tags", tags.code);
    const committed = await commitNoteContent({
      c, ctx, row, auth, nextContent: stripFrontmatter(args.content), expectedVersion: args.expected_version,
      reason: "edit", route: "update_note", via: "mcp", editReason: reason.value, timer: createWriteTimer(),
      mutationId: args.mutation_id, explicitTags: tags.tags,
    });
    if (!committed.ok) {
      if (committed.code === "guard") return rpcError(-32003, committed.guard.body, committed.guard.body.slice(4));
      if (committed.code === "conflict") {
        const latest = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ?", [id]);
        if (latest && checkNoteWrite(auth, latest)?.status === 423) return rpcError(-32003, "ERR|note_locked", "note_locked");
        const current = latest?.version ?? row.version;
        return c.json({ jsonrpc: "2.0", id: rpcId, error: {
          code: -32009, message: "Version conflict", data: "ERR|version_conflict current_version=" + current,
          current_version: current, next_action: "Read the latest note, merge changes and retry with expected_version=" + current,
        } });
      }
      return rpcError(-32602, "Edit refused: " + committed.code, committed.code);
    }
    return textResult(committed);
  }
  if (name === "append_note") {
    const auth = c.get("auth");
    if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
    if (auth.role === "read") return rpcError(-32003, "Read-only token cannot edit notes", "forbidden_read_only_token");
    if (typeof args.id !== "string" || !args.id.trim()) return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
    if (typeof args.content !== "string" || !args.content.trim()) return rpcError(-32602, "Invalid params: content must be a non-empty string", "empty_content");
    if (!validMutationId(args.mutation_id)) return rpcError(-32602, "Invalid params: mutation_id", "invalid_mutation_id");
    if (typeof args.expected_version !== "number" || !Number.isInteger(args.expected_version) || args.expected_version < 1) {
      return rpcError(-32602, "Invalid params: expected_version must be a positive integer", "invalid_expected_version");
    }
    if (args.heading !== undefined && typeof args.heading !== "string") return rpcError(-32602, "Invalid params: heading must be a string", "invalid_payload");
    if (args.position !== undefined && args.position !== "end" && args.position !== "start") {
      return rpcError(-32602, "Invalid params: position must be end or start", "invalid_payload");
    }
    if (args.occurrence !== undefined && (typeof args.occurrence !== "number" || !Number.isInteger(args.occurrence) || args.occurrence < 1)) {
      return rpcError(-32602, "Invalid params: occurrence must be a positive integer", "invalid_payload");
    }
    if (args.create_if_missing !== undefined && typeof args.create_if_missing !== "boolean") {
      return rpcError(-32602, "Invalid params: create_if_missing must be a boolean", "invalid_payload");
    }
    const reason = parseEditReason(args.edit_reason);
    if (!reason.ok) return rpcError(-32602, "Invalid params: edit_reason must be at most 160 characters", "invalid_edit_reason");
    const resolved = await resolveMemoId(deps.storage, args.id.trim());
    const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [resolved.id]);
    if (!row) return rpcError(-32004, "Note not found");
    const guard = checkNoteWrite(auth, row, { targetFolder: row.folder ?? null });
    if (guard) return rpcError(-32003, guard.body, guard.body.replace(/^ERR\|/, ""));
    if (args.expected_version !== row.version) {
      return rpcError(-32009, "Version conflict", `ERR|version_conflict current_version=${row.version}`);
    }
    const position = args.position === "start" ? "start" : "end";
    const composed = applyDocumentEdge(row.content, {
      contentMd: stripFrontmatter(args.content),
      position,
      heading: typeof args.heading === "string" && args.heading.trim() ? args.heading : undefined,
      occurrence: args.occurrence as number | undefined,
      createIfMissing: args.create_if_missing === true,
    });
    if (!composed.ok) {
      return rpcError(-32602, `Section not found: ${composed.available.map((h) => h.text).join(" | ")}`, "section_not_found");
    }
    const committed = await commitNoteContent({
      c,
      ctx,
      row,
      auth,
      nextContent: composed.content,
      mutationId: args.mutation_id,
      expectedVersion: Number(args.expected_version),
      reason: position === "start" ? "prepend" : "append",
      route: "mcp.append_note",
      via: "mcp",
      editReason: reason.value,
      timer: createWriteTimer(),
      meta: {},
    });
    if (!committed.ok) {
      if (committed.code === "conflict") return writeConflict(row, "ERR|version_conflict");
      return rpcError(-32602, `Could not append: ${committed.code}`, committed.code);
    }
    return textResult({
      ok: true,
      id: committed.id,
      version: committed.version,
      mutation_id: committed.mutation_id,
      title: committed.title,
      url: noteWebUrl(committed.id),
      added_blocks: publicBlocks(diffBlocks(row.content, composed.content).changed_blocks),
      ...(composed.section ? { section: composed.section } : {}),
    });
  }
  if (name === "patch_note") {
    const auth = c.get("auth");
    if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
    if (auth.role === "read") return rpcError(-32003, "Read-only token cannot edit notes", "forbidden_read_only_token");
    if (typeof args.id !== "string" || !args.id.trim()) return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
    if (!validMutationId(args.mutation_id)) return rpcError(-32602, "Invalid params: mutation_id", "invalid_mutation_id");
    if (typeof args.expected_version !== "number" || !Number.isInteger(args.expected_version) || args.expected_version < 1) {
      return rpcError(-32602, "Invalid params: expected_version must be a positive integer", "invalid_expected_version");
    }
    if (
      !Array.isArray(args.ops) ||
      args.ops.length === 0 ||
      !args.ops.every((op) => op && typeof op === "object" && typeof (op as { op?: unknown }).op === "string" && BLOCK_OPS.has((op as { op: string }).op))
    ) {
      return rpcError(-32602, "Invalid params: ops must be a non-empty array of known ops", "invalid_patch_payload");
    }
    const reason = parseEditReason(args.edit_reason);
    if (!reason.ok) return rpcError(-32602, "Invalid params: edit_reason must be at most 160 characters", "invalid_edit_reason");
    const meta = parseMemoMeta(args as { folder?: unknown; pinned?: unknown; status?: unknown });
    if (!meta.ok) return rpcError(-32602, `Invalid params: ${meta.code}`, meta.code);
    const explicitTags = parseExplicitTags(args.tags);
    if (!explicitTags.ok) return rpcError(-32602, `Invalid params: ${explicitTags.code}`, explicitTags.code);
    const resolved = await resolveMemoId(deps.storage, args.id.trim());
    const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [resolved.id]);
    if (!row) return rpcError(-32004, "Note not found");
    const guard = checkNoteWrite(auth, row, { targetFolder: meta.folder ?? null });
    if (guard) return rpcError(-32003, guard.body, guard.body.replace(/^ERR\|/, ""));
    if (args.expected_version !== row.version) {
      return rpcError(-32009, "Version conflict", `ERR|version_conflict current_version=${row.version}`);
    }
    const applied = applyBlockOps(row.content, args.ops as BlockOp[]);
    if (!applied.ok) {
      const detail = applied.extra ? JSON.stringify({ error: applied.code, ...applied.extra }) : applied.code;
      return rpcError(-32602, `Edit refused: ${detail}`, applied.code);
    }
    const committed = await commitNoteContent({
      c,
      ctx,
      row,
      auth,
      nextContent: applied.content,
      mutationId: args.mutation_id,
      expectedVersion: Number(args.expected_version),
      reason: "patch",
      route: "mcp.patch_note",
      via: "mcp",
      editReason: reason.value,
      timer: createWriteTimer(),
      meta: { folder: meta.folder, pinned: meta.pinned, status: meta.status },
      explicitTags: explicitTags.tags,
    });
    if (!committed.ok) {
      if (committed.code === "conflict") return writeConflict(row, "ERR|version_conflict");
      return rpcError(-32602, `Edit refused: ${committed.code}`, committed.code);
    }
    return textResult({
      ok: true,
      id: committed.id,
      version: committed.version,
      mutation_id: committed.mutation_id,
      title: committed.title,
      url: noteWebUrl(committed.id),
      replaced: applied.replaced,
      blocks: applied.blocks,
      ...(applied.toggled ? { toggled: applied.toggled } : {}),
      ...(applied.section ? { section: applied.section } : {}),
    });
  }
  if (name === "organize_note") {
    const auth = c.get("auth");
    if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
    if (auth.role === "read") return rpcError(-32003, "Read-only token cannot organise notes", "forbidden_read_only_token");
    if (typeof args.id !== "string" || !args.id.trim()) return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
    if (!validMutationId(args.mutation_id)) return rpcError(-32602, "Invalid params: mutation_id", "invalid_mutation_id");
    if (args.expected_version !== undefined && (typeof args.expected_version !== "number" || !Number.isInteger(args.expected_version) || args.expected_version < 1)) {
      return rpcError(-32602, "Invalid params: expected_version must be a positive integer", "invalid_expected_version");
    }
    const meta = parseMemoMeta(args as { folder?: unknown; pinned?: unknown; status?: unknown });
    if (!meta.ok) return rpcError(-32602, `Invalid params: ${meta.code}`, meta.code);
    const explicitTags = parseExplicitTags(args.tags);
    if (!explicitTags.ok) return rpcError(-32602, `Invalid params: ${explicitTags.code}`, explicitTags.code);
    const expiredAt = parseExpiry(args.expired_at);
    if (expiredAt === false) return rpcError(-32602, "Invalid params: expired_at", "invalid_expired_at");
    if (meta.folder === undefined && meta.pinned === undefined && meta.status === undefined && explicitTags.tags === undefined && args.superseded_by === undefined && expiredAt === undefined) {
      return rpcError(-32602, "Invalid params: send at least one of folder, pinned, status, tags, superseded_by, expired_at", "invalid_patch_payload");
    }
    const resolved = await resolveMemoId(deps.storage, args.id.trim());
    const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [resolved.id]);
    if (!row) return rpcError(-32004, "Note not found");
    let supersededBy: string | null | undefined = undefined;
    if (args.superseded_by !== undefined) {
      if (args.superseded_by === null || args.superseded_by === "") supersededBy = null;
      else if (typeof args.superseded_by === "string") {
        const target = await resolveMemoId(deps.storage, args.superseded_by);
        if (target.ambiguous || target.id === row.id) return rpcError(-32602, "Invalid params: superseded_by must name one other live note", "invalid_superseded_by");
        const live = await deps.storage.first<{ id: string }>("SELECT id FROM memos WHERE id = ? AND status != 'trashed'", [target.id]);
        if (!live) return rpcError(-32602, "Invalid params: superseded_by names no live note", "invalid_superseded_by");
        supersededBy = live.id;
      } else {
        return rpcError(-32602, "Invalid params: superseded_by must be a string or null", "invalid_superseded_by");
      }
    }
    const guard = checkNoteWrite(auth, row, { targetFolder: meta.folder ?? null });
    if (guard) return rpcError(-32003, guard.body, guard.body.replace(/^ERR\|/, ""));
    if (args.expected_version !== undefined && args.expected_version !== row.version) {
      return rpcError(-32009, "Version conflict", `ERR|version_conflict current_version=${row.version}`);
    }
    const result = await organizeNote({
      c, ctx, auth, row, meta, explicitTags: explicitTags.tags,
      supersededBy, expiredAt, mutationId: args.mutation_id, via: "mcp",
    });
    if (result.ok) return textResult(result);
    if (result.code === "conflict") return writeConflict(row, "ERR|version_conflict");
    return rpcError(-32602, result.code === "too_many_tags" ? "Too many tags" : "Tag is too long", result.code);
  }
  if (name === "toggle_todo") {
    const auth = c.get("auth");
    if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
    if (auth.role === "read") return rpcError(-32003, "Read-only token cannot edit notes", "forbidden_read_only_token");
    if (typeof args.id !== "string" || !args.id.trim()) return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
    if (typeof args.block_id !== "string" || !args.block_id.trim()) return rpcError(-32602, "Invalid params: block_id must be a non-empty string", "invalid_target");
    if (!validMutationId(args.mutation_id)) return rpcError(-32602, "Invalid params: mutation_id", "invalid_mutation_id");
    if (typeof args.expected_version !== "number" || !Number.isInteger(args.expected_version) || args.expected_version < 1) {
      return rpcError(-32602, "Invalid params: expected_version must be a positive integer", "invalid_expected_version");
    }
    if (args.index !== undefined && (typeof args.index !== "number" || !Number.isInteger(args.index) || args.index < 0)) {
      return rpcError(-32602, "Invalid params: index must be a non-negative integer", "invalid_payload");
    }
    const reason = parseEditReason(args.edit_reason);
    if (!reason.ok) return rpcError(-32602, "Invalid params: edit_reason must be at most 160 characters", "invalid_edit_reason");
    const resolved = await resolveMemoId(deps.storage, args.id.trim());
    const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [resolved.id]);
    if (!row) return rpcError(-32004, "Note not found");
    const guard = checkNoteWrite(auth, row, { targetFolder: row.folder ?? null });
    if (guard) return rpcError(-32003, guard.body, guard.body.replace(/^ERR\|/, ""));
    if (args.expected_version !== row.version) {
      return rpcError(-32009, "Version conflict", `ERR|version_conflict current_version=${row.version}`);
    }
    const toggled = toggleTodoInContent(row.content, {
      block_id: args.block_id.trim(),
      index: args.index === undefined ? undefined : Number(args.index),
    });
    if (!toggled.ok) {
      return rpcError(
        -32602,
        toggled.code === "todo_not_found"
          ? `No checkbox at index ${String(args.index ?? 0)} in block ${args.block_id} (found ${toggled.block_checkboxes ?? 0}); read the note with todos:"all" first`
          : `Block not found: ${args.block_id}`,
        toggled.code,
      );
    }
    const committed = await commitNoteContent({
      c,
      ctx,
      row,
      auth,
      nextContent: toggled.content,
      mutationId: args.mutation_id,
      expectedVersion: Number(args.expected_version),
      reason: "patch",
      route: "mcp.toggle_todo",
      via: "mcp",
      editReason: reason.value,
      timer: createWriteTimer(),
      meta: {},
    });
    if (!committed.ok) {
      if (committed.code === "conflict") return writeConflict(row, "ERR|version_conflict");
      return rpcError(-32602, `Could not toggle: ${committed.code}`, committed.code);
    }
    return textResult({
      ok: true,
      id: committed.id,
      version: committed.version,
      mutation_id: committed.mutation_id,
      title: committed.title,
      url: noteWebUrl(committed.id),
      block_id: toggled.todo.block_id,
      index: toggled.todo.index,
      done: toggled.todo.done,
      previous_done: toggled.previous_done,
      todo: toggled.todo,
    });
  }

  if (name === "set_work_status") {
    const auth = c.get("auth");
    if (deps.readOnlyDemo) return rpcError(-32003, "Read-only demo: writes are disabled", "demo_read_only");
    if (auth.role === "read") return rpcError(-32003, "Read-only token cannot set work status", "forbidden_read_only_token");
    if (auth.commentOnly) return rpcError(-32003, "Comment-only token cannot set work status", "comment_only_token");
    if (typeof args.id !== "string" || !args.id.trim()) return rpcError(-32602, "Invalid params: id must be a non-empty string", "invalid_id");
    if (typeof args.state !== "string") return rpcError(-32602, "Invalid params: state must be doing, done or clear", "invalid_work_state");
    const parsed = parseWorkInput({ state: args.state, until: args.until, note: args.note }, Date.now());
    if (!parsed.ok) return rpcError(-32602, `Invalid params: ${parsed.hint}`, parsed.error);
    const resolved = await resolveMemoId(deps.storage, args.id.trim());
    const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [resolved.id]);
    if (!row) return rpcError(-32004, "Note not found");
    const scopeGuard = checkNoteScope(auth, row.folder ?? "");
    if (scopeGuard) return rpcError(-32003, "Folder scope denied", "folder_scope_denied");
    if (parsed.state === null) {
      await deps.storage.execute(
        "UPDATE memos SET work_state = NULL, work_actor = NULL, work_until = NULL, work_at = NULL, work_note = NULL WHERE id = ?",
        [row.id],
      );
      return textResult({ ok: true, id: row.id, work: null, cleared: true, url: noteWebUrl(row.id) });
    }
    const now = new Date().toISOString();
    await deps.storage.execute(
      "UPDATE memos SET work_state = ?, work_actor = ?, work_until = ?, work_at = ?, work_note = ? WHERE id = ?",
      [parsed.state, auth.agentId, parsed.until, now, parsed.note, row.id],
    );
    const work = workFromRow({ work_state: parsed.state, work_actor: auth.agentId, work_until: parsed.until, work_at: now, work_note: parsed.note });
    return textResult({ ok: true, id: row.id, work, url: noteWebUrl(row.id), caller: auth.agentId });
  }
}
