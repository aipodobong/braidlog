/**
 * The markdown toolbar shared by the composer and the inline editor: wrapping the selection,
 * inserting a stamp, and attaching a file as an image or a link. The drafts themselves live
 * outside React (`lib/draft-store`), so these are plain actions over the two textareas.
 */
import type { Dispatch, RefObject, SetStateAction } from "react";
import { insertBlockText, insertText, localStamp, prefixLines, toggleHeading, wrapSelection, type EditorKind } from "../../lib/editor";
import { getDraftText, setDraftText } from "../../lib/draft-store";
import { getEditSelectionGlobal, setEditSelectionGlobal } from "../../lib/edit-selection-bridge";
import { compressImage, compressedName } from "../../lib/image-compress";
import type { createTranslator } from "../../i18n";

export interface EditorDeps {
  blobEnabled: boolean;
  demoMode: boolean;
  draftRef: RefObject<HTMLTextAreaElement>;
  editRef: RefObject<HTMLTextAreaElement>;
  setToolbarTarget: Dispatch<SetStateAction<EditorKind>>;
  showToast: (message: string, action?: { label: string; run: () => void }) => void;
  t: ReturnType<typeof createTranslator>;
  token: string;
  toolbarFileRef: RefObject<HTMLInputElement>;
  toolbarTarget: EditorKind;
}

export function useEditorActions(deps: EditorDeps) {
  const {
    blobEnabled, demoMode, draftRef, editRef, setToolbarTarget, showToast, t, token,
    toolbarFileRef, toolbarTarget,
  } = deps;

  const editorValue = (kind: EditorKind) => getDraftText(kind);
  const setEditorValue = (kind: EditorKind, next: string) => setDraftText(kind, next);
  const editorEl = (kind: EditorKind) => (kind === "draft" ? draftRef.current : editRef.current);

  /** The caret in whole-draft offsets: the inline-image block editor reports it via the bridge. */
  const selectionOf = (kind: EditorKind): { start: number; end: number } => {
    if (kind === "edit") {
      const bridged = getEditSelectionGlobal();
      if (bridged) return bridged;
    }
    const el = editorEl(kind);
    const value = editorValue(kind);
    return { start: el?.selectionStart ?? value.length, end: el?.selectionEnd ?? value.length };
  };

  const applyEditorResult = (kind: EditorKind, result: { text: string; selStart: number; selEnd: number }) => {
    setEditorValue(kind, result.text);
    if (kind === "edit") {
      requestAnimationFrame(() => {
        // Block editor mounted: place the whole-body selection in whichever textarea holds it.
        if (setEditSelectionGlobal(result.selStart, result.selEnd)) return;
        const el = editorEl(kind);
        if (!el) return;
        el.focus();
        el.setSelectionRange(result.selStart, result.selEnd);
      });
      return;
    }
    const el = editorEl(kind);
    if (!el) return;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(result.selStart, result.selEnd);
    });
  };

  const runToolbarAction = (kind: EditorKind, action: "heading" | "bold" | "bullet" | "numbered" | "check" | "stamp") => {
    const value = editorValue(kind);
    const { start, end } = selectionOf(kind);
    const result =
      action === "heading"
        ? toggleHeading(value, start, end)
        : action === "bold"
          ? wrapSelection(value, start, end, "**", "**", t("editor.bold"))
          : action === "bullet"
            ? prefixLines(value, start, end, () => "- ")
            : action === "numbered"
              ? prefixLines(value, start, end, (i) => `${i + 1}. `)
              : action === "check"
                ? prefixLines(value, start, end, () => "- [ ] ")
                : insertText(value, start, end, localStamp());
    applyEditorResult(kind, result);
  };

  const pickEditorFile = (kind: EditorKind) => {
    if (demoMode) {
      showToast(t("attach.disabledDemo"));
      return;
    }
    if (!blobEnabled) {
      showToast(t("attach.unavailable"));
      return;
    }
    setToolbarTarget(kind);
    toolbarFileRef.current?.click();
  };

  const handleEditorFile = async (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (toolbarFileRef.current) toolbarFileRef.current.value = "";
    if (!file) return;
    // The caret is read before any await (compression + upload), so the picture lands where the
    // user was typing, as its own paragraph rather than mid-word.
    const kind = toolbarTarget;
    const startValue = editorValue(kind);
    const { start, end } = selectionOf(kind);
    try {
      const result = await compressImage(file, { keepOriginal: false });
      const uploadName = result.compressed ? compressedName(file.name) : file.name;
      const form = new FormData();
      form.set("file", result.blob, uploadName);
      const res = await fetch("/api/v1/files", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!res.ok) throw new Error(await res.text());
      const uploaded = (await res.json()) as { url: string; content_type: string };
      const safeName = file.name.replace(/[[\]]/g, "");
      const markdown = /^image\//.test(uploaded.content_type)
        ? `![${safeName}](${uploaded.url})`
        : `[${safeName}](${uploaded.url})`;
      const value = editorValue(kind);
      applyEditorResult(kind, insertBlockText(value, Math.min(start, value.length), Math.min(end, value.length), markdown));
      showToast(t("attach.done"));
    } catch {
      showToast(t("attach.failed"));
    }
  };

  return { editorValue, setEditorValue, editorEl, applyEditorResult, runToolbarAction, pickEditorFile, handleEditorFile };
}
