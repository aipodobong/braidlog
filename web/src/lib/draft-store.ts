import { noteStorage } from "./session-store";
/**
 * The two pieces of text a reader types: the composer's draft and the inline editor's body.
 *
 * They used to be `useState` in `hooks/useWorkspace`, which is called at the `App` root — so
 * every keystroke, and every chunk of a long paste, re-rendered the whole shell: the sidebar's
 * folder tree, the 40-card note list, the modals. A 20 KB memo arriving a character at a time
 * is a few thousand full-tree renders, which is exactly the "글이 긴거 올리니 랙" report.
 *
 * The text now lives in this module-level store. Only the textarea (and the handful of controls
 * that read it — the preview, the submit button, the "keep original image" toggle) subscribe;
 * the handlers in `useWorkspace` read it with `getDraftText` at the moment they run, so an async
 * reply always writes over what the reader has typed by then.
 *
 * The composer is also kept for the next visit, written at most every half second instead of
 * synchronously on every character.
 */

import { useCallback, useSyncExternalStore } from "react";
import type { EditorKind } from "./editor";
import {
  caretAfterChange,
  createHistory,
  recordChange,
  redoChange,
  resetHistory,
  undoChange,
  type EditorHistory,
} from "./editor-history";

export type DraftKind = EditorKind;

/**
 * How a write to the store should meet the undo history:
 * - `record` (default): a programmatic edit — its own undo step (toolbar, clip, settled upload).
 * - `typing`: a keystroke from `onChange`; bursts coalesce into one step.
 * - `reset`: new baseline (another note opened, cancelled, cleared) — history is emptied.
 * - `silent`: write without touching the history (undo/redo applying a snapshot).
 */
export type DraftWriteMode = "record" | "typing" | "reset" | "silent";

const STORE_KEY: Record<DraftKind, string> = {
  draft: "sn2.composerDraft.v1",
  // The inline editor is a view of one note; it is never restored into another one.
  edit: "",
};
const PERSIST_DELAY_MS = 500;
/** A phone's localStorage is small: a draft past this size is simply not kept. */
const PERSIST_MAX_CHARS = 200_000;

const listeners: Record<DraftKind, Set<() => void>> = { draft: new Set(), edit: new Set() };
const persistTimers: Partial<Record<DraftKind, number>> = {};
const values: Record<DraftKind, string> = { draft: "", edit: "" };

/** A share_target entry (`/?share=1&title=&text=&url=`) lands with the text already in the URL. */
function readInitialComposer(): string {
  if (typeof window === "undefined") return "";
  const params = new URLSearchParams(window.location.search);
  const shared = [params.get("title"), params.get("text"), params.get("url")].filter(Boolean).join("\n");
  if (shared) return shared;
  try {
    const saved = noteStorage()?.getItem(STORE_KEY.draft);
    if (saved && saved.length <= PERSIST_MAX_CHARS) return saved;
  } catch {
    // Storage disabled: the composer simply starts empty.
  }
  return "";
}

values.draft = readInitialComposer();

const histories: Record<DraftKind, EditorHistory> = {
  draft: createHistory(values.draft),
  edit: createHistory(values.edit),
};
/** Operation ids in flight per textarea: every write inside one collapses into one undo step. */
const activeGroups: Record<DraftKind, string | null> = { draft: null, edit: null };
let groupSeq = 0;

// Never lose the last half second of typing to a reload or a tab close.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => persist("draft", true));
}

function persist(kind: DraftKind, immediate: boolean): void {
  const key = STORE_KEY[kind];
  if (!key || typeof window === "undefined") return;
  const write = () => {
    delete persistTimers[kind];
    try {
      const value = values[kind];
      if (!value) noteStorage()?.removeItem(key);
      else if (value.length <= PERSIST_MAX_CHARS) noteStorage()?.setItem(key, value);
    } catch {
      // QuotaExceeded or storage disabled: the in-memory draft is still the draft.
    }
  };
  const timer = persistTimers[kind];
  if (timer !== undefined) window.clearTimeout(timer);
  if (immediate) write();
  else persistTimers[kind] = window.setTimeout(write, PERSIST_DELAY_MS);
}

export function getDraftText(kind: DraftKind): string {
  return values[kind];
}

function writeValue(kind: DraftKind, value: string): void {
  if (value === values[kind]) return;
  values[kind] = value;
  // Off the keystroke path: a long paste no longer runs a synchronous localStorage write per
  // character, and an emptied composer forgets the saved copy at once.
  persist(kind, value === "");
  for (const listener of listeners[kind]) listener();
}

export function setDraftText(
  kind: DraftKind,
  next: string | ((prev: string) => string),
  mode: DraftWriteMode = "record",
): void {
  const value = typeof next === "function" ? (next as (prev: string) => string)(values[kind]) : next;
  const history = histories[kind];
  if (mode === "reset") {
    // Even when the text is unchanged, opening the same note again starts a fresh history.
    resetHistory(history, value);
    writeValue(kind, value);
    return;
  }
  if (value === values[kind]) return;
  if (mode !== "silent") {
    recordChange(history, value, mode === "typing" ? "typing" : "edit", {
      group: mode === "typing" ? null : activeGroups[kind],
    });
  } else {
    history.current = value;
  }
  writeValue(kind, value);
}

/**
 * Open a history group: every programmatic change until `endDraftGroup(kind, id)` (including ones
 * that land after an await, like an image upload settling) is undone together in one Ctrl+Z.
 */
export function beginDraftGroup(kind: DraftKind): string {
  groupSeq += 1;
  const id = `g${groupSeq}`;
  activeGroups[kind] = id;
  return id;
}

export function endDraftGroup(kind: DraftKind, id: string): void {
  if (activeGroups[kind] === id) activeGroups[kind] = null;
}

/** Step this textarea back one undo snapshot. Returns the restored text + caret, or null. */
export function undoDraftText(kind: DraftKind): { text: string; caret: number } | null {
  const before = values[kind];
  const next = undoChange(histories[kind]);
  if (next === null) return null;
  writeValue(kind, next);
  return { text: next, caret: caretAfterChange(before, next) };
}

/** Step this textarea forward one redo snapshot. Returns the restored text + caret, or null. */
export function redoDraftText(kind: DraftKind): { text: string; caret: number } | null {
  const before = values[kind];
  const next = redoChange(histories[kind]);
  if (next === null) return null;
  writeValue(kind, next);
  return { text: next, caret: caretAfterChange(before, next) };
}

/** Test/diagnostic view of one textarea's history depth. */
export function draftHistoryDepth(kind: DraftKind): { past: number; future: number } {
  return { past: histories[kind].past.length, future: histories[kind].future.length };
}

/**
 * Subscribe one component to a text. The tuple is `[value, setValue]`, the same shape as
 * `useState`, so a textarea swaps over without any other change.
 */
export function useDraftText(
  kind: DraftKind,
): [string, (next: string | ((prev: string) => string), mode?: DraftWriteMode) => void] {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      listeners[kind].add(onStoreChange);
      return () => {
        listeners[kind].delete(onStoreChange);
      };
    },
    [kind],
  );
  const read = useCallback(() => values[kind], [kind]);
  const value = useSyncExternalStore(subscribe, read, read);
  const setValue = useCallback(
    (next: string | ((prev: string) => string), mode?: DraftWriteMode) => setDraftText(kind, next, mode),
    [kind],
  );
  return [value, setValue];
}
