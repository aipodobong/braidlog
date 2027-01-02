import { ensureFileReferences } from "../files/references.js";
import { buildNoteStatus, cell, metaCounts, noteShareState, noteTags, shareToon } from "./status.js";
import { computeIncrementalRead, outlineHeadings } from "./incremental.js";
import { diffToon, outlineToon, readJson, readToon } from "./read-format.js";
import { noteWebUrl } from "../http/note-url.js";
import { projectFields } from "../../lib/search.js";
import { classifyActor, foldLargeBlocks, markdownToBlocks, publicBlocks } from "../../lib/note-utils.js";
import { blockWindow, extractSection } from "../../lib/note-section.js";
import { filterTodos, parseTodos } from "../../lib/note-todos.js";
import { workFromRow, workToonCell } from "../../lib/note-work.js";
import type { AppContext } from "../context.js";
import type { MemoRow } from "../types.js";
import type { ReadOptions } from "./read-options.js";

// All selectors that override view (including a missing diff snapshot) need Markdown.
export function readColumns(options: ReadOptions) {
  const { regularMode, sinceVersion, maxBytes } = options;
  const mode = sinceVersion === null ? regularMode : "diff";
  const needsBody = !["summary", "outline", "status"].includes(mode);
  const columns = ["id", "title", "version", "status", "updated_at", "last_actor", "superseded_by",
    "work_state", "work_actor", "work_until", "work_at", "work_note", "locked", "locked_at", "insight_updated_at"];
  if (needsBody) columns.push("content");
  if (["status", "meta", "full", "diff"].includes(mode)) columns.push("folder", "pinned", "tags_json");
  if (["meta", "full", "diff"].includes(mode)) columns.push("created_at", "locked_by", "insight_version");
  if (mode === "full" || mode === "diff") columns.push("insight_md");
  if (mode === "summary") columns.push("summary_l0");
  // Any bounded non-status read may fall back to a compact outline.
  if (mode === "outline" || mode === "diff" || (mode !== "status" && maxBytes !== undefined)) columns.push("headings_json");
  if (!needsBody && (mode === "status" || maxBytes !== undefined)) columns.push("length(CAST(content AS BLOB)) AS content_bytes");
  return columns.join(", ");
}

type ReadMode = ReadOptions["regularMode"] | "diff";

type ReadResult =
  | { ok: true; wire: string; mode: ReadMode }
  | { ok: false; code: string; status: 400 | 404; hint: string; extra: Record<string, unknown> };

export function readShareState({ deps }: AppContext, row: MemoRow, { withShare, regularMode, sinceVersion }: ReadOptions) {
  if (withShare || (sinceVersion === null && (regularMode === "status" || regularMode === "meta"))) {
    return noteShareState(deps.storage, row, Date.now(), withShare);
  }
}

export async function readNoteCore(
  ctx: AppContext, row: MemoRow,
  options: ReadOptions & { state?: Awaited<ReturnType<typeof noteShareState>>; contentAlias?: boolean },
): Promise<ReadResult> {
  const { deps, actorSet } = ctx;
  const { format, fallback, sinceVersion, maxBytes, include, regularMode, withShare,
    foldRequested, foldSvg, foldCode, fieldsParam, unknownParams, sectionParam, depth, occurrence,
    fromParam, countParam, todoFilter } = options;
  // A legacy database can serve its first outline before the cold-start migration finishes.
  if (row.content === undefined && row.headings_json && row.headings_json !== "[]" && !row.headings_json.includes('"block_id":')) {
    await ensureFileReferences(deps.storage);
    const migrated = await deps.storage.first<{ headings_json: string }>(
      "SELECT headings_json FROM memos WHERE id = ? AND version = ?", [row.id, row.version]);
    if (migrated) row.headings_json = migrated.headings_json;
  }
  const view = sinceVersion === null ? options.view : "full";
  const hasState = sinceVersion === null && (regularMode === "status" || regularMode === "meta");
  const state = options.state ?? await readShareState(ctx, row, options);
  const share = withShare && !hasState ? state : undefined;
  let mode: ReadMode = sinceVersion === null ? regularMode : "diff";
  const readError = (code: string, status: 400 | 404, hint: string, extra: Record<string, unknown>): ReadResult =>
    ({ ok: false, code, status, hint, extra });
  const send = (wire: string | null): ReadResult => wire === null
    ? readError("invalid_max_bytes", 400, "Required metadata exceeds max_bytes", {})
    : { ok: true, wire, mode };
  let diffFallback: string | undefined;
  const ignoredFields = unknownParams.length ? { ignored_params: unknownParams } : {};
  const project = (body: Record<string, unknown>) =>
    fieldsParam ? (projectFields([body], fieldsParam)[0] as Record<string, unknown>) : body;
  const ignoredToon = unknownParams.length ? `|ignored=${unknownParams.join(",")}` : "";

  // Canonical pointer (vooy QA #9): `superseded_by` travels with every read so an agent can
  // tell a superseded snapshot from the note that replaced it.
  const supersededBy = row.superseded_by ?? null;
  let supersededByTitle: string | null = null;
  if (supersededBy && mode !== "status") {
    const canonical = await deps.storage
      .first<{ title: string }>("SELECT title FROM memos WHERE id = ?", [supersededBy])
      .catch(() => null);
    supersededByTitle = canonical?.title ?? null;
  }
  // Per-note agent work marker (0017): `work` is null on a note nobody claimed.
  const work = workFromRow(row);
  const canonicalFields = {
    superseded_by: supersededBy,
    superseded_by_title: supersededByTitle,
    superseded_by_url: supersededBy ? noteWebUrl(supersededBy) : null,
    work,
  };
  const tags = noteTags(row);
  const contentBytes = row.content_bytes ?? (row.content ? new TextEncoder().encode(row.content).byteLength : 0);

  const jsonRead = (body: Record<string, unknown>, mode?: "status" | "meta") =>
    send(readJson(row, body, maxBytes, mode ? undefined : share, mode));
  const shareHeader = share
    ? `|shared=${share.shared === null ? "null" : Number(share.shared)}|share_state=${share.share_state}|blog=${share.visibility?.blog ?? "unknown"}`
    : "";
  // Reserve the ASCII suffix before fitting the body, including truncated outlines.
  const toonLimit = maxBytes === undefined ? undefined : maxBytes - shareHeader.length;
  const sendToon = (wire: string | null) => send(wire && shareHeader ? wire.replace(/$/m, shareHeader) : wire);
  const toonText = (body: string, mode?: "status" | "meta") => mode
    ? send(readToon(row, body, maxBytes, diffFallback, mode))
    : sendToon(readToon(row, body, toonLimit, diffFallback));

  if (sinceVersion !== null) {
    const result = await computeIncrementalRead(deps.storage, row, { sinceVersion, fallback });
    if (result.kind !== "fallback_full") {
      mode = result.kind;
      if (format === "json") return jsonRead({ ...result.body, ...ignoredFields });
      return sendToon(result.kind === "diff" ? diffToon(result.body, toonLimit) : outlineToon(row, toonLimit, result.body));
    }
    mode = "full";
    diffFallback = "snapshot_not_found";
  }

  // #2 섹션(헤딩) 단위 읽기: only the subtree under the named heading.
  if (mode === "section") {
    const slice = extractSection(row.content, { heading: sectionParam, occurrence, depth });
    if (!slice.found) {
      return readError(
        "section_not_found",
        404,
        `No heading matches '${sectionParam}'. Pass the heading text (without '#') or one of available_headings; add occurrence=<k> for duplicates.`,
        { available_headings: slice.available },
      );
    }
    if (format === "toon") {
      return toonText(
        [
          `OK|mode=section|id=${row.id}|version=${row.version}|title=${cell(row.title)}|level=${slice.level}|heading=${cell(slice.text)}|block_id=${slice.block_id ?? ""}|lines=${slice.line_end - slice.line_start}${ignoredToon}`,
          slice.content_md,
        ].join("\n"),
      );
    }
    return jsonRead(
      project({
        ok: true,
        mode: "section",
        id: row.id,
        title: row.title,
        version: row.version,
        section: {
          level: slice.level,
          text: slice.text,
          block_id: slice.block_id,
          line_start: slice.line_start + 1,
          line_end: slice.line_end,
        },
        content_md: slice.content_md,
        body_md: slice.body_md,
        bytes: new TextEncoder().encode(slice.content_md).byteLength,
        ...canonicalFields,
        ...ignoredFields,
      }),
    );
  }

  // Block window read: `?from=b12&count=20` (no block id = the first `count` blocks).
  if (mode === "blocks") {
    const win = blockWindow(row.content, fromParam || null, countParam);
    if (!win.found) {
      return readError("invalid_target", 400, `No block '${fromParam}' in this note (blocks are b0..b${Math.max(0, win.total_blocks - 1)}). Get ids from ?view=outline or ?include=blocks.`, { total_blocks: win.total_blocks });
    }
    if (format === "toon") {
      return toonText(
        [
          `OK|mode=blocks|id=${row.id}|version=${row.version}|title=${cell(row.title)}|from=${win.from_block_id ?? ""}|next=${win.next_block_id ?? ""}|total=${win.total_blocks}${ignoredToon}`,
          win.content_md,
        ].join("\n"),
      );
    }
    return jsonRead(
      project({
        ok: true,
        mode: "blocks",
        id: row.id,
        title: row.title,
        version: row.version,
        from_block_id: win.from_block_id,
        next_block_id: win.next_block_id,
        total_blocks: win.total_blocks,
        count: win.blocks.length,
        blocks: win.blocks,
        content_md: win.content_md,
        ...canonicalFields,
        ...ignoredFields,
      }),
    );
  }

  // #7 Todo list read: `?todos=open|done|all` (~1 KB instead of the whole body).
  if (mode === "todos") {
    const parsed = parseTodos(row.content);
    const filtered = filterTodos(parsed.todos, todoFilter);
    if (format === "toon") {
      const lines = [
        `OK|mode=todos|id=${row.id}|version=${row.version}|title=${cell(row.title)}|filter=${todoFilter}|total=${parsed.total}|open=${parsed.open}|done=${parsed.done}|shown=${filtered.length}${ignoredToon}`,
        ...filtered.map((t) => `${t.block_id}|${t.index}|${t.done ? 1 : 0}|${t.line}|${cell(t.text)}`),
      ];
      return toonText(lines.join("\n"));
    }
    return jsonRead(
      project({
        ok: true,
        mode: "todos",
        id: row.id,
        title: row.title,
        version: row.version,
        filter: todoFilter,
        total: filtered.length,
        open: parsed.open,
        done: parsed.done,
        all: parsed.total,
        todos: filtered,
        ...canonicalFields,
        ...ignoredFields,
      }),
    );
  }

  if (view === "summary") {
    if (format === "toon") {
      return toonText(
        `OK|mode=page|view=summary|id=${row.id}|version=${row.version}|title=${cell(row.title)}|summary_l0=${cell(row.summary_l0)}${ignoredToon}`,
      );
    }
    return jsonRead(
      project({ id: row.id, title: row.title, summary_l0: row.summary_l0, version: row.version, last_actor: row.last_actor, ...canonicalFields, ...ignoredFields }),
    );
  }
  if (view === "outline") {
    const headings = outlineHeadings(row);
    if (format === "toon") {
      const lines = [
        `OK|mode=page|view=outline|id=${row.id}|version=${row.version}|title=${cell(row.title)}|headings=${headings.length}${ignoredToon}`,
        ...headings.map((heading) => `${heading.level}|${cell(heading.text)}|${heading.block_id ?? ""}`),
      ];
      return toonText(lines.join("\n"));
    }
    return jsonRead(project({ id: row.id, title: row.title, headings, version: row.version, ...canonicalFields, ...ignoredFields }));
  }

  if (view === "status" && state) {
    const status = buildNoteStatus(row, await actorSet(), state, tags, contentBytes, work);
    if (format === "toon") return toonText(status.toon() + ignoredToon, view);
    return jsonRead(project({ ...status.body, ...ignoredFields }), view);
  }

  // #9 Meta-only read: every organise field + counts, no body.
  if (view === "meta" && state) {
    const counts = metaCounts(row.content, contentBytes);
    const actorKind = classifyActor(row.last_actor, await actorSet());
    if (format === "toon") {
      return toonText(
        `OK|mode=page|view=meta|id=${row.id}|version=${row.version}|title=${cell(row.title)}|status=${row.status}|folder=${cell(row.folder ?? "")}|pinned=${row.pinned ? 1 : 0}|tags=${cell(tags.join(","))}|locked=${row.locked ? 1 : 0}|updated_at=${row.updated_at}|bytes=${contentBytes}|blocks=${counts.blocks}|todos_open=${counts.todos_open}|todos_done=${counts.todos_done}|superseded_by=${supersededBy ?? ""}|work=${workToonCell(work)}${shareToon(state)}${ignoredToon}`, view,
      );
    }
    const metaBody: Record<string, unknown> = {
      ok: true,
      id: row.id,
      title: row.title,
      version: row.version,
      last_actor: row.last_actor,
      actor_kind: actorKind,
      status: row.status,
      folder: row.folder ?? "",
      pinned: Boolean(row.pinned),
      tags,
      created_at: row.created_at,
      updated_at: row.updated_at,
      locked: Boolean(row.locked),
      locked_by: row.locked_by ?? null,
      locked_at: row.locked_at ?? null,
      content_bytes: contentBytes,
      counts,
      ...state,
      ...canonicalFields,
      ...(include === "none" ? {} : {
        insight_version: row.insight_version ?? null,
        insight_updated_at: row.insight_updated_at ?? null,
      }),
      ...ignoredFields,
    };
    return jsonRead(project(metaBody), view);
  }

  // #2/#6: the read view now carries the note's tag list, so an agent can see what it is
  // about to edit (and what PUT/PATCH would keep) without re-parsing `content_md`.
  const foldResult = foldRequested && (include === "content_md" || include === "all")
    ? foldLargeBlocks(row.content, { svg: foldSvg, code: foldCode })
    : { content: row.content, folded: [] as Array<{ lang: string; bytes: number; placeholder: string }> };
  if (format === "toon") {
    const header = `OK|mode=page|view=full|id=${row.id}|version=${row.version}|status=${row.status}|folder=${cell(row.folder ?? "")}|pinned=${row.pinned ? 1 : 0}|tags=${cell(tags.join(","))}|title=${cell(row.title)}|work=${workToonCell(work)}${include === "none" ? `|bytes=${contentBytes}` : ""}${diffFallback ? `|diff_fallback=${diffFallback}` : ""}${ignoredToon}`;
    return toonText(include === "none" ? header : `${header}\n${foldResult.content}`);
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
  // `include=none` is the metadata-only read: no body, no blocks and no insight (940 chars
  // that used to ride along on every full read regardless of what was asked for).
  if (include === "none") {
    res.content_bytes = contentBytes;
    res.include = "none";
  } else {
    // The insight belongs to this note, so it travels with it: a reader who reopens the note
    // (or another device that opens it) sees the last generated insight instead of an empty
    // panel, and `insight_version < version` is what marks it stale.
    res.insight_md = row.insight_md ?? null;
    res.insight_version = row.insight_version ?? null;
    res.insight_updated_at = row.insight_updated_at ?? null;
  }
  if (include === "content_md" || include === "all") res.content_md = foldResult.content;
  if (foldRequested && include !== "none") res.folded_blocks = foldResult.folded;
  if (include === "blocks" || include === "all") res.blocks = publicBlocks(markdownToBlocks(row.content));
  // MCP uses "content" for a full read. Keep just one copy of the Markdown so
  // the legacy field does not double token cost or trigger an earlier truncation.
  if (options.contentAlias && res.content_md !== undefined) {
    res.content = res.content_md;
    if (!fieldsParam?.includes("content_md")) delete res.content_md;
  }
  if (unknownParams.length) res.ignored_params = unknownParams;
  const projected = project(res);
  if (diffFallback) projected.diff_fallback = diffFallback;
  return jsonRead(projected);
}
