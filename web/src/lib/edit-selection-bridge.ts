import type { EditorKind } from "./editor";

/** Each mounted block editor translates local textarea offsets to whole-draft offsets. */
export interface EditSelection {
  start: number;
  end: number;
}

export interface EditSelectionController {
  /** The selection in whole-body offsets of the active textarea, or null when there is none. */
  getSelection(): EditSelection | null;
  /** Put the caret (or selection) at whole-body offsets, focusing the textarea that holds it. */
  setSelection(start: number, end: number): void;
  /** Focus the active textarea again without moving the caret. */
  focus(): void;
}

const controllers: Record<EditorKind, EditSelectionController | null> = { draft: null, edit: null };

export function registerSelectionController(kind: EditorKind, next: EditSelectionController): void {
  controllers[kind] = next;
}

/** An older instance may unmount after its successor has already registered. */
export function unregisterSelectionController(kind: EditorKind, owner: EditSelectionController): void {
  if (controllers[kind] === owner) controllers[kind] = null;
}

export function getSelectionGlobal(kind: EditorKind): EditSelection | null {
  return controllers[kind]?.getSelection() ?? null;
}

export function setSelectionGlobal(kind: EditorKind, start: number, end: number): boolean {
  const controller = controllers[kind];
  if (!controller) return false;
  controller.setSelection(start, end);
  return true;
}

export function focusSelectionGlobal(kind: EditorKind): boolean {
  const controller = controllers[kind];
  if (!controller) return false;
  controller.focus();
  return true;
}

export function getDraftSelectionGlobal(): EditSelection | null {
  return getSelectionGlobal("draft");
}

export function setDraftSelectionGlobal(start: number, end: number): boolean {
  return setSelectionGlobal("draft", start, end);
}

export function registerEditSelectionController(next: EditSelectionController | null): void {
  controllers.edit = next;
}

export function hasEditSelectionController(): boolean {
  return controllers.edit !== null;
}

export function getEditSelectionGlobal(): EditSelection | null {
  return getSelectionGlobal("edit");
}

export function setEditSelectionGlobal(start: number, end: number): boolean {
  return setSelectionGlobal("edit", start, end);
}

export function focusEditGlobal(): boolean {
  return focusSelectionGlobal("edit");
}
