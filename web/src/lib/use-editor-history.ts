/**
 * Keyboard wiring for the editor undo history: Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y (Cmd on macOS)
 * and the `historyUndo` / `historyRedo` beforeinput a browser context-menu undo sends.
 *
 * Shared by the composer textarea and the inline editor textarea so both answer the same way.
 */
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { redoDraftText, undoDraftText, type DraftKind } from "./draft-store";
import { undoRedoAction } from "./editor-history";

export interface EditorHistoryKeys<T extends HTMLTextAreaElement> {
  onKeyDown: (event: ReactKeyboardEvent<T>) => void;
  onBeforeInput: (event: React.FormEvent<T>) => void;
}

function placeCaret(el: HTMLTextAreaElement | null, caret: number): void {
  if (!el) return;
  const apply = () => {
    try {
      el.focus();
      el.setSelectionRange(caret, caret);
    } catch {
      // A detached or read-only element simply keeps its position.
    }
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(apply);
  else apply();
}

export function useEditorHistoryKeys<T extends HTMLTextAreaElement>(
  kind: DraftKind,
  ref: RefObject<T | null>,
): EditorHistoryKeys<T> {
  const step = (action: "undo" | "redo", el: HTMLTextAreaElement | null) => {
    const result = action === "undo" ? undoDraftText(kind) : redoDraftText(kind);
    if (!result) return;
    placeCaret(el ?? ref.current, result.caret);
  };

  return {
    onKeyDown: (event) => {
      const action = undoRedoAction(event);
      if (!action) return;
      // Stop the browser's own undo: the textarea is controlled by draft-store, and the native
      // stack was wiped by the last programmatic write anyway.
      event.preventDefault();
      step(action, event.currentTarget);
    },
    onBeforeInput: (event) => {
      const inputType = (event.nativeEvent as InputEvent | undefined)?.inputType;
      if (inputType !== "historyUndo" && inputType !== "historyRedo") return;
      event.preventDefault();
      step(inputType === "historyUndo" ? "undo" : "redo", event.currentTarget);
    },
  };
}
