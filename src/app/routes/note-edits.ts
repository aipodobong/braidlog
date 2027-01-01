// Spot-edit routes on one note (2026-12-23 API gap round):
//   POST /pages/:id/append · POST /pages/:id/prepend      one-call body add (optional heading)
//   POST /pages/:id/todos/:block/toggle                   flip one checkbox
//   GET  /pages/:id/meta/:key · /frontmatter/:key         one metadata / frontmatter field
import { MAX_INGEST_BYTES } from "../constants.js";
import { errText, errWithHint, hintsWanted, receivedFields } from "../errors.js";
import { readJsonBody } from "../http/body.js";
import { noteWebUrl } from "../http/note-url.js";
import { parseExplicitTags, parseMemoMeta } from "../notes/meta.js";
import { checkNoteWrite } from "../notes/guardrails.js";
import { createWriteTimer, logWriteTiming, nowMs } from "../notes/after-write.js";
import { validMutationId } from "../notes/write.js";
import { commitNoteContent, parseEditReason, raceConflictResponse, versionConflictResponse } from "../notes/commit.js";
import { applyDocumentEdge } from "../../lib/note-section.js";
import { toggleTodoInContent } from "../../lib/note-todos.js";
import { diffBlocks, extractHeadingsL1, markdownToBlocks, publicBlocks, stripFrontmatter } from "../../lib/note-utils.js";
import { intParam } from "../../lib/params.js";
import { resolveMemoId } from "./notes.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, MemoRow } from "../types.js";

const META_KEYS = [
  "title",
  "version",
  "status",
  "folder",
  "pinned",
  "locked",
  "locked_by",
  "locked_at",
  "updated_at",
  "created_at",
  "last_actor",
  "tags",
  "superseded_by",
  "superseded_by_title",
  "superseded_by_url",
  "insight_version",
  "insight_updated_at",
  "content_bytes",
  "line_count",
  "block_count",
  "headings",
  "todos_open",
  "todos_done",
] as const;

function parseTagsJson(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw || "[]") as unknown;
    if (Array.isArray(parsed)) return parsed.filter((t): t is string => typeof t === "string");
  } catch {
    // malformed tags_json reads as no tags
  }
  return [];
}

/** Read a leading YAML frontmatter block as a flat key → value map (strings, lists, booleans). */
export function parseFrontmatterFields(md: string): Record<string, unknown> {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(md.replace(/^\uFEFF/, ""));
  if (!m) return {};
  const out: Record<string, unknown> = {};
  const clean = (raw: string) => raw.trim().replace(/^["']|["']$/g, "");
  const coerce = (raw: string): unknown => {
    const value = clean(raw);
    if (/^\[.*\]$/.test(value)) {
      return value
        .slice(1, -1)
        .split(",")
        .map((part) => clean(part))
        .filter(Boolean);
    }
    if (/^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
    if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
    return value;
  };
  let currentKey: string | null = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_.-][A-Za-z0-9_ .-]*):[ \t]*(.*)$/.exec(line);
    if (kv) {
      currentKey = kv[1].trim();
      out[currentKey] = kv[2].trim() === "" ? [] : coerce(kv[2]);
      continue;
    }
    const item = /^[ \t]*-[ \t]+(.+)$/.exec(line);
    if (item && currentKey) {
      const existing = Array.isArray(out[currentKey]) ? (out[currentKey] as unknown[]) : [];
      existing.push(coerce(item[1]));
      out[currentKey] = existing;
    }
  }
  return out;
}

export function registerNoteEditRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, authenticate, lintNote } = ctx;

  const handleEdge = (direction: "append" | "prepend") => async (c: any) => {
    const timer = createWriteTimer();
    const startedAt = nowMs();
    const authErr = await authenticate(c, true);
    if (authErr) return authErr;
    timer.mark("auth", nowMs() - startedAt);
    const auth = c.get("auth");
    const resolved = await resolveMemoId(deps.storage, c.req.param("id"));
    const id = resolved.id;
    const row = await timer.step("read", () =>
      deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]),
    );
    if (!row) return c.text(errText("page_not_found", 404).body, 404);

    const read = await readJsonBody(c, MAX_INGEST_BYTES);
    if (read.tooLarge) return c.text("ERR|payload_too_large", 413);
    const body = read.value as {
      content_md?: unknown;
      content?: unknown;
      expected_version?: unknown;
      heading?: unknown;
      position?: unknown;
      mutation_id?: unknown;
      edit_reason?: unknown;
      folder?: unknown;
      pinned?: unknown;
      status?: unknown;
      tags?: unknown;
      occurrence?: unknown;
      create_if_missing?: unknown;
      level?: unknown;
    } | null;
    const raw = body?.content_md ?? body?.content;
    const usedContentAlias = body?.content_md === undefined && typeof body?.content === "string";
    if (!body || typeof body.expected_version !== "number" || typeof raw !== "string" || !raw.trim()) {
      const missing: string[] = [];
      if (!body || typeof body.expected_version !== "number") missing.push("expected_version");
      if (typeof raw !== "string" || !raw.trim()) missing.push("content_md");
      if (hintsWanted(c)) {
        return errWithHint(
          c,
          "invalid_patch_payload",
          400,
          `POST /pages/:id/${direction} requires 'content_md' (Markdown string) and 'expected_version' (number). Missing or invalid: ${missing.join(", ")}.`,
          {
            missing,
            received_fields: receivedFields(body),
            allowed_fields: ["content_md", "expected_version", "heading", "position", "occurrence", "create_if_missing", "level", "edit_reason", "folder", "pinned", "status", "tags", "mutation_id"],
          },
        );
      }
      return c.text(errText("invalid_patch_payload", 400).body, 400);
    }
    if (body.heading !== undefined && body.heading !== null && typeof body.heading !== "string") {
      return c.text(errText("invalid_patch_payload", 400).body, 400);
    }
    const meta = parseMemoMeta(body);
    if (!meta.ok) return c.text(errText(meta.code, 400).body, 400);
    if (!validMutationId(body.mutation_id)) return c.text(errText("invalid_mutation_id", 400).body, 400);
    const reason = parseEditReason(body.edit_reason);
    if (!reason.ok) return c.text(errText("invalid_edit_reason", 400).body, 400);
    const guarded = checkNoteWrite(auth, row, { targetFolder: meta.folder ?? null });
    if (guarded) return guarded.json ? c.json(guarded.json, guarded.status) : c.text(guarded.body, guarded.status);
    const explicitTags = parseExplicitTags(body.tags);
    if (!explicitTags.ok) return c.text(errText(explicitTags.code, 400).body, 400);
    if (body.expected_version !== row.version) {
      return versionConflictResponse(c, deps, row, Number(body.expected_version), await actorSet());
    }

    const position =
      body.position === "start" || body.position === "end"
        ? body.position
        : direction === "prepend"
          ? "start"
          : "end";
    const heading = typeof body.heading === "string" && body.heading.trim() ? body.heading : undefined;
    const composed = applyDocumentEdge(row.content, {
      contentMd: stripFrontmatter(raw),
      position,
      heading,
      occurrence: body.occurrence === undefined ? undefined : intParam(String(body.occurrence), 1, 1, 1000),
      createIfMissing: body.create_if_missing === true,
      level: body.level === undefined ? undefined : intParam(String(body.level), 2, 1, 6),
    });
    if (!composed.ok) {
      return errWithHint(
        c,
        "section_not_found",
        400,
        `No heading matches '${String(heading ?? "")}'. Add "create_if_missing": true, or use one of: ${composed.available.map((h) => h.text).join(" | ")}.`,
        { available_headings: composed.available },
      );
    }

    const committed = await commitNoteContent({
      c,
      ctx,
      row,
      auth,
      nextContent: composed.content,
      mutationId: body.mutation_id,
      expectedVersion: Number(body.expected_version),
      reason: direction,
      route: `${direction}.page`,
      via: direction,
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
    const added = publicBlocks(diffBlocks(row.content, composed.content).changed_blocks);
    const lint = await lintNote(composed.content, committed.title);
    logWriteTiming(`${direction}.page`, id, timer, { phase: "response" });
    return c.json({
      ok: true,
      id,
      version: committed.version,
      mutation_id: committed.mutation_id,
      title: committed.title,
      folder: committed.folder,
      pinned: committed.pinned,
      status: committed.status,
      tags: committed.tags,
      updated_at: committed.updated_at,
      url: noteWebUrl(id),
      [direction === "append" ? "appended_blocks" : "prepended_blocks"]: added,
      ...(composed.section ? { section: composed.section } : {}),
      ...(usedContentAlias ? { deprecated_fields: ["content"] } : {}),
      ...(lint.warnings.length ? { warnings: lint.warnings } : {}),
    });
  };

  // #1 One-call append / prepend.
  app.post(`${prefix}/pages/:id/append`, handleEdge("append"));
  app.post(`${prefix}/pages/:id/prepend`, handleEdge("prepend"));

  // #7 One checkbox toggle: `{ expected_version, index? }` (index = box within its block, 0-based).
  app.post(`${prefix}/pages/:id/todos/:block/toggle`, async (c) => {
    const timer = createWriteTimer();
    const startedAt = nowMs();
    const authErr = await authenticate(c, true);
    if (authErr) return authErr;
    timer.mark("auth", nowMs() - startedAt);
    const auth = c.get("auth");
    const resolved = await resolveMemoId(deps.storage, c.req.param("id"));
    const id = resolved.id;
    const row = await timer.step("read", () =>
      deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ? AND status != 'trashed'", [id]),
    );
    if (!row) return c.text(errText("page_not_found", 404).body, 404);
    const read = await readJsonBody(c, MAX_INGEST_BYTES);
    if (read.tooLarge) return c.text("ERR|payload_too_large", 413);
    const body = read.value as { expected_version?: unknown; index?: unknown; mutation_id?: unknown; edit_reason?: unknown } | null;
    if (!body || typeof body.expected_version !== "number") {
      if (hintsWanted(c)) {
        return errWithHint(c, "invalid_patch_payload", 400, "POST /pages/:id/todos/:block/toggle requires { expected_version: <number>, index?: <0-based checkbox index in the block> }.", {
          missing: "expected_version",
          received_fields: receivedFields(body),
          allowed_fields: ["expected_version", "index", "edit_reason", "mutation_id"],
        });
      }
      return c.text(errText("invalid_patch_payload", 400).body, 400);
    }
    if (body.index !== undefined && (typeof body.index !== "number" || !Number.isInteger(body.index) || body.index < 0)) {
      return c.text(errText("invalid_patch_payload", 400).body, 400);
    }
    if (!validMutationId(body.mutation_id)) return c.text(errText("invalid_mutation_id", 400).body, 400);
    const reason = parseEditReason(body.edit_reason);
    if (!reason.ok) return c.text(errText("invalid_edit_reason", 400).body, 400);
    const guarded = checkNoteWrite(auth, row);
    if (guarded) return guarded.json ? c.json(guarded.json, guarded.status) : c.text(guarded.body, guarded.status);
    if (body.expected_version !== row.version) {
      return versionConflictResponse(c, deps, row, Number(body.expected_version), await actorSet());
    }
    const blockId = c.req.param("block");
    const out = toggleTodoInContent(row.content, {
      block_id: blockId,
      index: body.index === undefined ? undefined : Number(body.index),
    });
    if (!out.ok) {
      if (out.code === "invalid_target") return c.text(errText("invalid_target", 400).body, 400);
      if (hintsWanted(c)) {
        return errWithHint(
          c,
          "todo_not_found",
          400,
          `No checkbox at index ${String(body.index ?? 0)} in block ${blockId} (block has ${out.block_checkboxes ?? 0} checkboxes). Read GET /pages/${id}?todos=all for block_id + index.`,
          { block_id: blockId, index: body.index ?? 0, block_checkboxes: out.block_checkboxes ?? 0 },
        );
      }
      return c.text(errText("todo_not_found", 400).body, 400);
    }
    const committed = await commitNoteContent({
      c,
      ctx,
      row,
      auth,
      nextContent: out.content,
      mutationId: body.mutation_id,
      expectedVersion: Number(body.expected_version),
      reason: "patch",
      route: "toggle.todo",
      via: "todos",
      editReason: reason.value,
      timer,
    });
    if (!committed.ok) {
      if (committed.code === "conflict") {
        return raceConflictResponse(c, deps, actorSet, id, Number(body.expected_version));
      }
      return c.text(errText(committed.code, 400).body, 400);
    }
    logWriteTiming("toggle.todo", id, timer, { phase: "response" });
    return c.json({
      ok: true,
      id,
      version: committed.version,
      mutation_id: committed.mutation_id,
      title: committed.title,
      url: noteWebUrl(id),
      block_id: out.todo.block_id,
      index: out.todo.index,
      done: out.todo.done,
      previous_done: out.previous_done,
      todo: out.todo,
    });
  });

  // #15 One metadata / frontmatter field: GET /pages/:id/meta/:key (and /frontmatter/:key alias).
  const metaKeyHandler = (frontmatterFirst: boolean) => async (c: any) => {
    const authErr = await authenticate(c, false);
    if (authErr) return authErr;
    const resolved = await resolveMemoId(deps.storage, c.req.param("id"));
    const id = resolved.id;
    const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ?", [id]);
    if (!row) return c.text(errText("page_not_found", 404).body, 404);
    if (row.status === "trashed") return c.text(errText("page_trashed", 404).body, 404);
    const key = String(c.req.param("key") ?? "").trim();
    if (!key || key.length > 80) return c.text(errText("invalid_meta_key", 400).body, 400);

    const frontmatter = parseFrontmatterFields(row.content);
    const metaValues: Record<string, () => unknown> = {
      title: () => row.title,
      version: () => row.version,
      status: () => row.status,
      folder: () => row.folder ?? "",
      pinned: () => Boolean(row.pinned),
      locked: () => Boolean(row.locked),
      locked_by: () => row.locked_by ?? null,
      locked_at: () => row.locked_at ?? null,
      updated_at: () => row.updated_at,
      created_at: () => row.created_at,
      last_actor: () => row.last_actor,
      tags: () => parseTagsJson(row.tags_json),
      superseded_by: () => row.superseded_by ?? null,
      superseded_by_title: async () =>
        row.superseded_by
          ? ((await deps.storage.first<{ title: string }>("SELECT title FROM memos WHERE id = ?", [row.superseded_by]).catch(() => null))?.title ?? null)
          : null,
      superseded_by_url: () => (row.superseded_by ? noteWebUrl(row.superseded_by) : null),
      insight_version: () => row.insight_version ?? null,
      insight_updated_at: () => row.insight_updated_at ?? null,
      content_bytes: () => new TextEncoder().encode(row.content).byteLength,
      line_count: () => row.content.split("\n").length,
      block_count: () => markdownToBlocks(row.content).length,
      headings: () => extractHeadingsL1(row.content),
      todos_open: () => (row.content.match(/^\s*(?:[-*+]|\d+[.)])\s+\[ \]/gm) ?? []).length,
      todos_done: () => (row.content.match(/^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]/gm) ?? []).length,
    };

    const hasMeta = Object.hasOwn(metaValues, key);
    const hasFront = Object.hasOwn(frontmatter, key);
    let source: "meta" | "frontmatter" | null = null;
    let value: unknown;
    if (frontmatterFirst) {
      if (hasFront) {
        source = "frontmatter";
        value = frontmatter[key];
      } else if (hasMeta) {
        source = "meta";
        value = await metaValues[key]();
      }
    } else {
      if (hasMeta) {
        source = "meta";
        value = await metaValues[key]();
      } else if (hasFront) {
        source = "frontmatter";
        value = frontmatter[key];
      }
    }
    if (!source) {
      return errWithHint(
        c,
        "invalid_meta_key",
        400,
        `Unknown metadata key '${key}'. Available: ${META_KEYS.join(", ")}${Object.keys(frontmatter).length ? `, frontmatter keys: ${Object.keys(frontmatter).join(", ")}` : ""}.`,
        { key, available_keys: [...META_KEYS], frontmatter_keys: Object.keys(frontmatter) },
      );
    }
    c.header("Cache-Control", "private, no-cache");
    c.header("X-Current-Version", String(row.version));
    return c.json({ ok: true, id: row.id, key, value, source, version: row.version });
  };
  app.get(`${prefix}/pages/:id/meta/:key`, metaKeyHandler(false));
  app.get(`${prefix}/pages/:id/frontmatter/:key`, metaKeyHandler(true));
}
