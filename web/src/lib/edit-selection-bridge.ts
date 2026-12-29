/**
 * The single point the workspace toolbar/paste handlers ask for "where is the caret in the
 * `edit` draft?" while the inline-image editor is on screen.
 *
 * A plain note is one <textarea> and `editRef` answers everything directly. A note with a
 * standalone image line opens the block editor (several textareas + picture cards), where a
 * textarea's own `selectionStart` is only relative to its block. The block editor registers a
 * controller here while it is mounted; the handlers then read and write offsets in the whole
 * body instead of one textarea's local index. With no controller registered (a plain note, or
 * the composer), nothing changes.
 */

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

let controller: EditSelectionController | null = null;

export function registerEditSelectionController(next: EditSelectionController | null): void {
  controller = next;
}

export function hasEditSelectionController(): boolean {
  return controller !== null;
}

export function getEditSelectionGlobal(): EditSelection | null {
  return controller ? controller.getSelection() : null;
}

/** Returns true when the block editor took the request; false means "use the plain textarea". */
export function setEditSelectionGlobal(start: number, end: number): boolean {
  if (!controller) return false;
  controller.setSelection(start, end);
  return true;
}

export function focusEditGlobal(): boolean {
  if (!controller) return false;
  controller.focus();
  return true;
}
