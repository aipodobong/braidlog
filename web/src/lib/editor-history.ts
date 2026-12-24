/**
 * Undo / redo history for the two Markdown textareas (composer draft + inline editor).
 *
 * Why this exists: the textareas are controlled React inputs whose text lives in `draft-store`.
 * Every programmatic edit — pasting an image (pending placeholder → uploaded Markdown), the
 * toolbar, a rich-HTML clip — writes the new text through the store, and React assigns
 * `textarea.value = next`. In Chromium that assignment wipes the browser's native undo stack, so
 * Ctrl+Z right after a paste or an image insert did nothing at all. The browser's own undo also
 * groups typing by its own rules, which differ per browser.
 *
 * So the editor keeps its own small stack of snapshots and answers Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y
 * itself (and the `historyUndo` / `historyRedo` beforeinput a context-menu undo sends). Kept free
 * of DOM and React so the behaviour is unit-testable under Node.
 */

export const HISTORY_LIMIT = 200;
/** Typing bursts within this window coalesce into a single undo step (like a native editor). */
export const TYPE_COALESCE_MS = 1000;

export interface EditorHistory {
  past: string[];
  future: string[];
  current: string;
  /** Timestamp of the last recorded change (ms). */
  lastAt: number;
  /** True when the last recorded change was single-character typing. */
  lastTyping: boolean;
  /** Operation id of the last recorded change (a paste + its async upload share one). */
  lastGroup: string | null;
}

export function createHistory(initial = ""): EditorHistory {
  return { past: [], future: [], current: initial, lastAt: 0, lastTyping: false, lastGroup: null };
}

/** Throw away every undo step and start over from `text` (opened another note, cancelled, reset). */
export function resetHistory(history: EditorHistory, text: string): void {
  history.past = [];
  history.future = [];
  history.current = text;
  history.lastAt = 0;
  history.lastTyping = false;
  history.lastGroup = null;
}

/**
 * The changed span between two texts: common prefix dropped, common suffix dropped. Anything left
 * in the middle is what the edit replaced.
 */
export function changedSpan(before: string, after: string): { start: number; removed: number; inserted: number } {
  const min = Math.min(before.length, after.length);
  let start = 0;
  while (start < min && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before.charCodeAt(endBefore - 1) === after.charCodeAt(endAfter - 1)) {
    endBefore -= 1;
    endAfter -= 1;
  }
  return { start, removed: endBefore - start, inserted: endAfter - start };
}

/**
 * A single-character edit (typing, Backspace, or an IME syllable being composed / committed).
 * Multi-character inserts (a native paste) and bulk replacements are always their own step.
 */
export function isSimpleTypingChange(before: string, after: string): boolean {
  if (before === after) return false;
  const span = changedSpan(before, after);
  return span.removed <= 1 && span.inserted <= 1;
}

export interface RecordOptions {
  /** Clock override for tests. */
  now?: number;
  /** Changes sharing an operation id (a paste and its async upload) collapse into one undo step. */
  group?: string | null;
}

export type RecordMode = "typing" | "edit";

/**
 * Record a new text state. Returns true when the history changed.
 *
 * - `typing`: a single-character edit within `TYPE_COALESCE_MS` of the previous typing change
 *   merges into that step; multi-character inserts (native paste, cut) start a new one.
 * - `edit`: a programmatic change. Two edits with the same `group` merge, so an image paste
 *   (placeholder inserted, then swapped for the uploaded Markdown) is undone in one Ctrl+Z.
 */
export function recordChange(history: EditorHistory, next: string, mode: RecordMode, options: RecordOptions = {}): boolean {
  if (next === history.current) return false;
  const now = options.now ?? Date.now();
  const group = options.group ?? null;
  let coalesce = false;
  if (mode === "typing") {
    coalesce = history.lastTyping && now - history.lastAt <= TYPE_COALESCE_MS && isSimpleTypingChange(history.current, next);
  } else if (group !== null && history.lastGroup === group) {
    coalesce = true;
  }
  if (!coalesce) {
    history.past.push(history.current);
    if (history.past.length > HISTORY_LIMIT) history.past.shift();
  }
  history.future = [];
  history.current = next;
  history.lastAt = now;
  history.lastTyping = mode === "typing";
  history.lastGroup = mode === "typing" ? null : group;
  return true;
}

/** Step back one snapshot; returns the restored text or null when there is nothing to undo. */
export function undoChange(history: EditorHistory): string | null {
  const previous = history.past.pop();
  if (previous === undefined) return null;
  history.future.push(history.current);
  history.current = previous;
  history.lastAt = 0;
  history.lastTyping = false;
  history.lastGroup = null;
  return previous;
}

/** Step forward one snapshot; returns the restored text or null when there is nothing to redo. */
export function redoChange(history: EditorHistory): string | null {
  const next = history.future.pop();
  if (next === undefined) return null;
  history.past.push(history.current);
  history.current = next;
  history.lastAt = 0;
  history.lastTyping = false;
  history.lastGroup = null;
  return next;
}

/**
 * Where the caret belongs after `before` became `after`: the end of the span that changed.
 * An undo of "abcX" → "abc" puts it at 3; typing it back puts it at 4.
 */
export function caretAfterChange(before: string, after: string): number {
  const span = changedSpan(before, after);
  return span.start + span.inserted;
}

export interface ShortcutLike {
  key?: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

/**
 * Map a keydown to an undo/redo action.
 *
 * `code` is checked as well as `key`: with a Korean IME active the browser can report `key` as
 * the Hangul letter ("ㅋ") while `code` is still `KeyZ`, so a `key === "z"` test misses Ctrl+Z for
 * exactly the people typing Korean.
 */
export function undoRedoAction(event: ShortcutLike): "undo" | "redo" | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  const code = event.code ?? "";
  const key = (event.key ?? "").toLowerCase();
  const isZ = code === "KeyZ" || key === "z";
  const isY = code === "KeyY" || key === "y";
  if (isZ) return event.shiftKey ? "redo" : "undo";
  if (isY && !event.shiftKey) return "redo";
  return null;
}
