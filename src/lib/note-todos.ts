// Checklist (`- [ ]` / `- [x]`) discovery and one-box toggling.
//
// A run of checklist lines is ONE `list` block in the block model, so editing a single box used
// to mean rewriting the whole note. This module reads boxes per line and flips exactly one box,
// leaving every other byte of the source untouched.
import { blockSpans } from "./note-section.js";

export interface TodoItem {
  /** The block (`bN`) that holds the checklist line. */
  block_id: string;
  /** 0-based position of the checkbox inside its block. */
  index: number;
  /** 1-based line number in the note body. */
  line: number;
  text: string;
  done: boolean;
}

export type TodoFilter = "open" | "done" | "all";

const CHECKBOX_LINE = /^(\s*)(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.*)$/;

export function normalizeTodoFilter(raw: string | undefined | null): TodoFilter {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "done" || value === "completed" || value === "closed") return "done";
  if (value === "all" || value === "1" || value === "true") return "all";
  return "open";
}

/** Every checkbox line in the note, with its block id and position. */
export function parseTodos(md: string): { todos: TodoItem[]; open: number; done: number; total: number } {
  const lines = md.split("\n");
  const all: TodoItem[] = [];
  for (const span of blockSpans(md)) {
    let index = 0;
    for (let i = span.start; i < span.end; i += 1) {
      const m = CHECKBOX_LINE.exec(lines[i]);
      if (!m) continue;
      all.push({
        block_id: span.block.id,
        index,
        line: i + 1,
        text: m[3].trim(),
        done: m[2].toLowerCase() === "x",
      });
      index += 1;
    }
  }
  const done = all.filter((t) => t.done).length;
  return { todos: all, open: all.length - done, done, total: all.length };
}

export function filterTodos(todos: TodoItem[], filter: TodoFilter): TodoItem[] {
  if (filter === "open") return todos.filter((t) => !t.done);
  if (filter === "done") return todos.filter((t) => t.done);
  return todos;
}

function flipCheckbox(line: string): string | null {
  const m = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]/.exec(line);
  if (!m) return null;
  return `${m[1]}[${m[2] === " " ? "x" : " "}]${line.slice(m[0].length)}`;
}

/**
 * Flip one checkbox in a note body. `index` defaults to 0 (the first box of the block).
 * Returns the new note body; nothing else changes.
 */
export function toggleTodoInContent(
  md: string,
  opts: { block_id: string; index?: number },
):
  | { ok: true; content: string; todo: TodoItem; previous_done: boolean }
  | { ok: false; code: "todo_not_found" | "invalid_target"; block_checkboxes?: number } {
  const targetIndex = Math.max(0, Math.trunc(opts.index ?? 0));
  const spans = blockSpans(md);
  const span = spans.find((s) => s.block.id === opts.block_id);
  if (!span) return { ok: false, code: "invalid_target" };
  const lines = md.split("\n");
  let index = 0;
  for (let i = span.start; i < span.end; i += 1) {
    const m = CHECKBOX_LINE.exec(lines[i]);
    if (!m) continue;
    if (index === targetIndex) {
      const flipped = flipCheckbox(lines[i]);
      if (!flipped) break;
      const previousDone = m[2].toLowerCase() === "x";
      lines[i] = flipped;
      return {
        ok: true,
        content: lines.join("\n"),
        previous_done: previousDone,
        todo: {
          block_id: span.block.id,
          index,
          line: i + 1,
          text: m[3].trim(),
          done: !previousDone,
        },
      };
    }
    index += 1;
  }
  return { ok: false, code: "todo_not_found", block_checkboxes: index };
}

/** Flip one checkbox inside a block's raw text (used by PATCH /blocks `toggle_todo`). */
export function toggleCheckboxInRaw(
  raw: string,
  index = 0,
): { ok: true; raw: string; done: boolean } | { ok: false; block_checkboxes: number } {
  const lines = raw.split("\n");
  let seen = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const m = CHECKBOX_LINE.exec(lines[i]);
    if (!m) continue;
    if (seen === index) {
      const flipped = flipCheckbox(lines[i]);
      if (!flipped) break;
      lines[i] = flipped;
      return { ok: true, raw: lines.join("\n"), done: m[2].toLowerCase() !== "x" };
    }
    seen += 1;
  }
  return { ok: false, block_checkboxes: seen };
}
