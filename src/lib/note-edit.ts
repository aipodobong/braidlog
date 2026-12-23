// Block-level edit operations for `PATCH /api/v1/pages/:id/blocks` (REST) and MCP `patch_note`.
//
// The original three ops (`replace`, `insert`, `delete`) are kept byte-for-byte in behaviour.
// The 2026-12-23 round adds the "change one spot" ops:
//   - `replace_text`        literal find→replace inside a block (optionally across all blocks)
//   - `replace_list_item`   replace one list item line, keeping its marker and checkbox
//   - `replace_table_cell`  replace one table cell, keeping the table's pipes
//   - `toggle_todo`         flip one `- [ ]` / `- [x]` checkbox in a block
//   - `append`/`prepend`/`replace` with `target_type:"heading"` — addressed by heading text
import { applySectionEdit } from "./note-section.js";
import { toggleCheckboxInRaw } from "./note-todos.js";
import { blocksToMarkdown, markdownToBlocks, replaceCodeBlockText, type BlockItem } from "./note-utils.js";

export const BLOCK_OPS = new Set([
  "replace",
  "insert",
  "delete",
  "replace_text",
  "replace_list_item",
  "replace_table_cell",
  "toggle_todo",
  "append",
  "prepend",
]);

export interface BlockOp {
  op: string;
  target?: unknown;
  target_type?: unknown;
  position?: unknown;
  text?: unknown;
  find?: unknown;
  replace?: unknown;
  all?: unknown;
  match?: unknown;
  occurrence?: unknown;
  create_if_missing?: unknown;
  level?: unknown;
  item_index?: unknown;
  row?: unknown;
  col?: unknown;
  index?: unknown;
}

export interface SectionInfo {
  level: number;
  text: string;
  block_id: string | null;
  line_start: number;
  line_end: number;
  created?: true;
}

export type BlockOpsResult =
  | {
      ok: true;
      content: string;
      replaced: number;
      blocks: string[];
      toggled?: Array<{ block_id: string; index: number; done: boolean }>;
      section?: SectionInfo;
    }
  | { ok: false; code: string; extra?: Record<string, unknown> };

function occurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) break;
    count += 1;
    from = at + needle.length;
  }
  return count;
}

function snippetAround(haystack: string, needle: string, before = 40, after = 60): string {
  const at = haystack.indexOf(needle);
  if (at === -1) return haystack.slice(0, before + after).replace(/\s+/g, " ").trim();
  const start = Math.max(0, at - before);
  const end = Math.min(haystack.length, at + needle.length + after);
  const text = haystack.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${text}${end < haystack.length ? "…" : ""}`;
}

function replaceFirst(haystack: string, needle: string, replacement: string): string {
  const at = haystack.indexOf(needle);
  if (at === -1) return haystack;
  return haystack.slice(0, at) + replacement + haystack.slice(at + needle.length);
}

/** Split one GFM table row into trimmed cells (`\|` and pipes inside inline code stay content). */
export function splitTableCells(line: string): string[] {
  let inner = line.trim();
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|") && !inner.endsWith("\\|")) inner = inner.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  let codeTicks = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "\\" && inner[i + 1] === "|") {
      current += "\\|";
      i += 1;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (inner[i + run] === "`") run += 1;
      if (codeTicks === 0) codeTicks = run;
      else if (codeTicks === run) codeTicks = 0;
      current += inner.slice(i, i + run);
      i += run - 1;
      continue;
    }
    if (ch === "|" && codeTicks === 0) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function updateBlockText(block: BlockItem, nextText: string): BlockItem {
  // Code/table/list carry their full source in `text`; re-render others from `text`.
  if (block.type === "code" || block.type === "table" || block.type === "list") {
    return { ...block, text: nextText, raw: nextText };
  }
  return { ...block, text: nextText, raw: undefined };
}

function searchableText(block: BlockItem): string {
  // For every block type `text` is what the reader sees (for table/list/code it is the raw source).
  return block.type === "code" || block.type === "table" || block.type === "list"
    ? (block.raw ?? block.text)
    : block.text;
}

/**
 * Apply a list of operations to a note body.
 *
 * Operations run in order on the same block list; block ids are the ids of the note the caller
 * read (`GET ?include=blocks` or `?view=outline`). A heading-targeted op re-parses the blocks
 * after the source changes, because inserting above a heading shifts what `bN` points to (the
 * same rule the original insert/delete ops always had).
 */
export function applyBlockOps(markdown: string, ops: BlockOp[]): BlockOpsResult {
  let blocks = markdownToBlocks(markdown);
  let replaced = 0;
  const touched = new Set<string>();
  const toggled: Array<{ block_id: string; index: number; done: boolean }> = [];
  let section: SectionInfo | undefined;

  const findBlockIndex = (target: unknown): number => {
    if (typeof target !== "string") return -1;
    return blocks.findIndex((b) => b.id === target);
  };

  for (const op of ops) {
    if (!op || typeof op !== "object" || typeof op.op !== "string") {
      return { ok: false, code: "invalid_patch_payload" };
    }
    const targetType = typeof op.target_type === "string" ? op.target_type.trim().toLowerCase() : "block";

    if (targetType === "heading") {
      if (op.op !== "append" && op.op !== "prepend" && op.op !== "replace") {
        return { ok: false, code: "invalid_patch_payload" };
      }
      if (typeof op.target !== "string" || !op.target.trim()) {
        return { ok: false, code: "invalid_target" };
      }
      if (typeof op.text !== "string") return { ok: false, code: "invalid_patch_payload" };
      const out = applySectionEdit(blocksToMarkdown(blocks), {
        heading: op.target,
        occurrence: op.occurrence === undefined ? undefined : Number(op.occurrence),
        op: op.op,
        contentMd: op.text,
        createIfMissing: op.create_if_missing === true,
        level: op.level === undefined ? undefined : Number(op.level),
      });
      if (!out.ok) return { ok: false, code: out.code, extra: { available_headings: out.available } };
      section = out.section;
      blocks = markdownToBlocks(out.content);
      if (out.section.block_id) touched.add(out.section.block_id);
      replaced += 1;
      continue;
    }

    if (op.op === "replace" || op.op === "delete" || op.op === "insert") {
      const idx = findBlockIndex(op.target);
      if (idx === -1) return { ok: false, code: "invalid_target" };
      if (op.op === "replace") {
        const current = blocks[idx];
        // A table or a nested list has no single-safe text form, so a whole-block replace must
        // go through PUT (or the newer spot ops: replace_text / replace_list_item / replace_table_cell).
        if (current.type === "table" || current.type === "list") {
          return { ok: false, code: "unsupported_block_edit" };
        }
        if (current.type === "code") {
          blocks[idx] = { ...current, text: replaceCodeBlockText(current.raw, String(op.text ?? "")), raw: undefined };
        } else {
          blocks[idx] = { ...current, text: String(op.text ?? ""), raw: undefined };
        }
        touched.add(current.id);
        replaced += 1;
      } else if (op.op === "delete") {
        touched.add(blocks[idx].id);
        blocks.splice(idx, 1);
        replaced += 1;
      } else {
        const newBlocks = markdownToBlocks(String(op.text ?? ""));
        // Fresh ids start after every existing id: `b0` from the snippet must never collide.
        const maxId = blocks.reduce((max, b) => {
          const n = Number(b.id.slice(1));
          return Number.isFinite(n) ? Math.max(max, n) : max;
        }, -1);
        const pos = op.position === "before" ? idx : idx + 1;
        const inserted = newBlocks.map((b, i) => ({ ...b, id: `b${maxId + 1 + i}` }));
        for (const b of inserted) touched.add(b.id);
        blocks.splice(pos, 0, ...inserted);
        replaced += inserted.length;
      }
      continue;
    }

    if (op.op === "replace_text") {
      if (typeof op.find !== "string" || op.find === "" || typeof op.replace !== "string") {
        return { ok: false, code: "invalid_patch_payload", extra: { op: "replace_text", note: "find (non-empty string) and replace (string) are required" } };
      }
      const find = op.find;
      const replacement = op.replace;
      let match: "unique" | "first" | "all";
      if (op.match !== undefined) {
        if (op.match !== "unique" && op.match !== "first" && op.match !== "all") {
          return { ok: false, code: "invalid_patch_payload", extra: { field: "match", allowed: ["unique", "first", "all"] } };
        }
        match = op.match;
      } else {
        match = op.all === true ? "all" : "unique";
      }
      let candidateIdx: number[];
      if (op.target !== undefined && op.target !== null) {
        const idx = findBlockIndex(op.target);
        if (idx === -1) return { ok: false, code: "invalid_target" };
        candidateIdx = [idx];
      } else {
        candidateIdx = blocks.map((_, i) => i);
      }
      const hits: Array<{ idx: number; count: number }> = [];
      let total = 0;
      for (const idx of candidateIdx) {
        const count = occurrences(searchableText(blocks[idx]), find);
        if (count > 0) {
          hits.push({ idx, count });
          total += count;
        }
      }
      if (total === 0) return { ok: false, code: "text_not_found", extra: { find } };
      if (match === "unique" && total > 1) {
        return {
          ok: false,
          code: "text_ambiguous",
          extra: {
            find,
            match_count: total,
            candidates: hits.map((h) => ({
              block_id: blocks[h.idx].id,
              type: blocks[h.idx].type,
              count: h.count,
              snippet: snippetAround(searchableText(blocks[h.idx]), find),
            })),
            next_action: "Re-send with a longer, unique find string, or pass match:'first' / match:'all'.",
          },
        };
      }
      let remaining = match === "first" ? 1 : Number.POSITIVE_INFINITY;
      for (const hit of hits) {
        if (remaining <= 0) break;
        const block = blocks[hit.idx];
        const hay = searchableText(block);
        let next: string;
        let applied: number;
        if (remaining === 1 && hit.count > 1) {
          next = replaceFirst(hay, find, replacement);
          applied = 1;
        } else if (remaining === 1 && hit.count === 1) {
          next = replaceFirst(hay, find, replacement);
          applied = 1;
        } else {
          next = hay.split(find).join(replacement);
          applied = hit.count;
        }
        blocks[hit.idx] = updateBlockText(block, next);
        touched.add(block.id);
        replaced += applied;
        remaining -= applied;
      }
      continue;
    }

    if (op.op === "replace_list_item") {
      const idx = findBlockIndex(op.target);
      if (idx === -1) return { ok: false, code: "invalid_target" };
      const block = blocks[idx];
      if (block.type !== "list" && block.type !== "bullet") {
        return { ok: false, code: "unsupported_block_edit", extra: { block_id: block.id, block_type: block.type } };
      }
      if (typeof op.text !== "string") return { ok: false, code: "invalid_patch_payload" };
      const itemIndex = op.item_index === undefined ? 0 : Math.trunc(Number(op.item_index));
      if (!Number.isFinite(itemIndex) || itemIndex < 0) return { ok: false, code: "invalid_target" };
      const raw = block.raw ?? block.text;
      const lines = raw.split("\n");
      const ITEM_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
      let seen = 0;
      let done = false;
      for (let i = 0; i < lines.length; i += 1) {
        const m = ITEM_RE.exec(lines[i]);
        if (!m) continue;
        if (seen === itemIndex) {
          const oldContent = m[3];
          const cb = /^(\[[ xX]\]\s+)/.exec(oldContent);
          const newContent = cb && !/^\[[ xX]\]/.test(op.text) ? `${cb[1]}${op.text}` : op.text;
          lines[i] = `${m[1]}${m[2]} ${newContent}`;
          done = true;
          break;
        }
        seen += 1;
      }
      if (!done) return { ok: false, code: "invalid_target", extra: { item_count: seen, field: "item_index" } };
      const nextRaw = lines.join("\n");
      blocks[idx] = { ...block, raw: nextRaw, text: nextRaw };
      touched.add(block.id);
      replaced += 1;
      continue;
    }

    if (op.op === "replace_table_cell") {
      const idx = findBlockIndex(op.target);
      if (idx === -1) return { ok: false, code: "invalid_target" };
      const block = blocks[idx];
      if (block.type !== "table") {
        return { ok: false, code: "unsupported_block_edit", extra: { block_id: block.id, block_type: block.type } };
      }
      if (typeof op.text !== "string") return { ok: false, code: "invalid_patch_payload" };
      const rowIndex = Math.trunc(Number(op.row ?? -1));
      const colIndex = Math.trunc(Number(op.col ?? -1));
      const lines = (block.raw ?? block.text).split("\n");
      if (!Number.isFinite(rowIndex) || rowIndex < 0 || rowIndex >= lines.length) {
        return { ok: false, code: "invalid_target", extra: { rows: lines.length, field: "row" } };
      }
      const cells = splitTableCells(lines[rowIndex]);
      if (!Number.isFinite(colIndex) || colIndex < 0 || colIndex >= cells.length) {
        return { ok: false, code: "invalid_target", extra: { cols: cells.length, field: "col" } };
      }
      cells[colIndex] = op.text.trim();
      const indent = /^(\s*)/.exec(lines[rowIndex])?.[1] ?? "";
      lines[rowIndex] = `${indent}| ${cells.join(" | ")} |`;
      const nextRaw = lines.join("\n");
      blocks[idx] = { ...block, raw: nextRaw, text: nextRaw };
      touched.add(block.id);
      replaced += 1;
      continue;
    }

    if (op.op === "toggle_todo") {
      const idx = findBlockIndex(op.target);
      if (idx === -1) return { ok: false, code: "invalid_target" };
      const block = blocks[idx];
      const index = op.index === undefined ? 0 : Math.trunc(Number(op.index));
      if (!Number.isFinite(index) || index < 0) return { ok: false, code: "invalid_target" };
      const raw = block.raw ?? block.text;
      const out = toggleCheckboxInRaw(raw, index);
      if (!out.ok) return { ok: false, code: "todo_not_found", extra: { block_id: block.id, block_checkboxes: out.block_checkboxes } };
      const nextText = block.type === "bullet" ? out.raw.replace(/^\s*[-*+]\s+/, "") : out.raw;
      blocks[idx] = { ...block, raw: out.raw, text: nextText };
      touched.add(block.id);
      toggled.push({ block_id: block.id, index, done: out.done });
      replaced += 1;
      continue;
    }

    return { ok: false, code: "invalid_patch_payload" };
  }

  return {
    ok: true,
    content: blocksToMarkdown(blocks),
    replaced,
    blocks: [...touched],
    ...(toggled.length ? { toggled } : {}),
    ...(section ? { section } : {}),
  };
}
