/**
 * The edit body for a note that holds standalone `![alt](url)` image lines (2026-12-29).
 *
 * A textarea can only show the Markdown syntax, so a note with a diagram looked like
 * `![구성도](/api/v1/files/…)` in the middle of the text while editing. This editor splits the
 * draft into text chunks (auto-height textareas) and image lines (real picture cards at the
 * exact place the line sits: thumbnail, caption, replace, delete, raw-source toggle).
 *
 * The saved Markdown does not change at all: the draft in `lib/draft-store` is still one string
 * and every change joins the blocks back (`joinBlocks`), so an untouched line is byte-for-byte
 * the original. A note without image lines never mounts this component — `NoteDetail` keeps the
 * single textarea as before.
 */

import type {
  ChangeEvent,
  ClipboardEvent as ReactClipboardEvent,
  DragEvent as ReactDragEvent,
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Code2, RefreshCw, Trash2 } from "lucide-react";
import type { createTranslator } from "../i18n";
import { isEditableTarget } from "../lib/draft-images";
import { redoDraftText, undoDraftText, type DraftWriteMode } from "../lib/draft-store";
import type { EditorKind } from "../lib/editor";
import { undoRedoAction } from "../lib/editor-history";
import { registerSelectionController, unregisterSelectionController, type EditSelectionController } from "../lib/edit-selection-bridge";
import { proxiedImageSrc } from "../lib/image-src";
import {
  isExternalImageSrc,
  joinBlocks,
  locateCaret,
  parseBlocks,
  removeImageBlock,
  replaceImageCaption,
  replaceImageRaw,
  replaceImageSrc,
  replaceTextBlock,
  type ImageBlock,
} from "../lib/inline-image-blocks";

type Translator = ReturnType<typeof createTranslator>;

export interface InlineImageEditorProps {
  t: Translator;
  kind?: EditorKind;
  /** The whole edit draft, subscribed by the parent from `lib/draft-store`. */
  draft: string;
  setDraft: (next: string, mode?: DraftWriteMode) => void;
  onPaste: (kind: EditorKind, event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  onDrop: (kind: EditorKind, event: ReactDragEvent<HTMLTextAreaElement>) => void;
  onImageClick?: (src: string, alt: string) => void;
  /** Upload a replacement picture and return its URL (null when it could not be stored). */
  replaceImage?: (file: File) => Promise<string | null>;
}

/** A text chunk of the draft: the same auto-height textarea a plain note is edited in. */
function BlockTextarea({
  value,
  dataSn2 = "inline-block-text",
  ariaLabel,
  onChange,
  onFocus,
  onSelect,
  onPaste,
  onDrop,
  onBeforeInput,
  registerEl,
}: {
  value: string;
  dataSn2?: string;
  ariaLabel: string;
  onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  onFocus: () => void;
  onSelect: () => void;
  onPaste: (event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  onDrop: (event: ReactDragEvent<HTMLTextAreaElement>) => void;
  onBeforeInput: (event: FormEvent<HTMLTextAreaElement>) => void;
  registerEl: (el: HTMLTextAreaElement | null) => void;
}) {
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  // The keyed tail can move to another index when an earlier card is inserted or removed.
  useLayoutEffect(() => {
    registerEl(localRef.current);
    return () => registerEl(null);
  }, [registerEl]);

  // Exactly as tall as its chunk: measured after height:auto so shrinking works too. The block
  // editor owns the scrolling (inline: the page; full screen: the fixed overlay).
  useLayoutEffect(() => {
    const el = localRef.current;
    if (!el) return;
    el.style.height = "auto";
    const border = Math.max(0, el.offsetHeight - el.clientHeight);
    const content = el.scrollHeight + border;
    el.style.height = content > 0 ? `${content}px` : "";
  }, [value]);

  return (
    <textarea
      ref={localRef}
      data-sn2={dataSn2}
      rows={1}
      value={value}
      aria-label={ariaLabel}
      onChange={onChange}
      onFocus={onFocus}
      onSelect={onSelect}
      onPaste={onPaste}
      onDrop={onDrop}
      onBeforeInput={onBeforeInput}
      className="w-full resize-none overflow-hidden rounded-xl border p-3 font-mono text-[13px] leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)", minHeight: 44 }}
    />
  );
}

/** One image line drawn as a card: the picture, its caption, replace/delete/source controls. */
function ImageCard({
  t,
  block,
  rawOpen,
  onToggleRaw,
  onCaption,
  onRaw,
  onReplace,
  onDelete,
  onImageClick,
  replaceImage,
}: {
  t: Translator;
  block: ImageBlock;
  rawOpen: boolean;
  onToggleRaw: () => void;
  onCaption: (alt: string) => void;
  onRaw: (raw: string) => void;
  onReplace: (url: string) => void;
  onDelete: () => void;
  onImageClick?: (src: string, alt: string) => void;
  replaceImage?: (file: File) => Promise<string | null>;
}) {
  const [failed, setFailed] = useState(false);
  // #18: a third-party picture is fetched only after the reader asks for it.
  const [allowExternal, setAllowExternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const external = isExternalImageSrc(block.src);

  useEffect(() => {
    setFailed(false);
    setAllowExternal(false);
  }, [block.src]);

  const pickReplacement = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    try {
      event.target.value = "";
    } catch {
      // Some browsers refuse a programmatic reset of a file input; the picker still reopens.
    }
    if (!file || !replaceImage) return;
    setBusy(true);
    try {
      const url = await replaceImage(file);
      if (url) onReplace(url);
    } finally {
      setBusy(false);
    }
  };

  const showPicture = !external || allowExternal;
  const shown = proxiedImageSrc(block.src);

  return (
    <div
      data-sn2="inline-image-card"
      data-image-src={block.src}
      className="overflow-hidden rounded-xl border"
      style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)" }}
    >
      <div className="flex items-center justify-center" style={{ backgroundColor: "var(--bg)" }}>
        {!showPicture ? (
          <button
            type="button"
            onClick={() => setAllowExternal(true)}
            title={block.src}
            className="my-3 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-dashed px-2.5 py-1.5 text-left text-xs"
            style={{ borderColor: "var(--border)", color: "var(--muted)", backgroundColor: "var(--surface-2)" }}
          >
            <span aria-hidden="true">🖼</span>
            <span className="min-w-0 truncate">{block.alt || t("image.loadExternal")}</span>
            <span className="shrink-0 opacity-70">· {t("image.loadExternal")}</span>
          </button>
        ) : failed ? (
          <div role="status" data-state="broken" className="px-3 py-6 text-center text-xs" style={{ color: "var(--muted)" }}>
            <div>⚠ {t("inlineImage.broken")}</div>
            <div className="mt-1 break-all text-[11px] opacity-75">{block.src}</div>
          </div>
        ) : (
          <img
            src={shown}
            alt={block.alt}
            loading="lazy"
            referrerPolicy="no-referrer"
            onClick={() => onImageClick?.(block.src, block.alt)}
            onError={() => setFailed(true)}
            className={`block max-h-[420px] w-auto max-w-full object-contain ${onImageClick ? "cursor-zoom-in" : ""}`}
          />
        )}
      </div>
      <div
        className="flex flex-wrap items-center gap-1.5 border-t p-2"
        style={{ borderColor: "var(--border)" }}
      >
        <input
          data-sn2="inline-image-caption"
          value={block.alt}
          onChange={(event) => onCaption(event.target.value)}
          placeholder={t("inlineImage.captionPlaceholder")}
          aria-label={t("inlineImage.caption")}
          className="h-8 w-full min-w-0 rounded-lg border px-2 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:w-auto sm:min-w-[110px] sm:flex-1"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
        />
        {replaceImage && (
          <>
            <input
              ref={fileRef}
              data-sn2="inline-image-replace-input"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
              onChange={(event) => void pickReplacement(event)}
            />
            <button
              type="button"
              data-sn2="inline-image-replace"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              aria-label={t("inlineImage.replace")}
              title={t("inlineImage.replace")}
              className="stitch-btn h-8 shrink-0 px-2.5 text-[12px] disabled:opacity-45"
              style={{ backgroundColor: "var(--bg)" }}
            >
              <RefreshCw className="size-3.5" />
              {busy ? t("inlineImage.replacing") : t("inlineImage.replace")}
            </button>
          </>
        )}
        <button
          type="button"
          data-sn2="inline-image-source"
          aria-pressed={rawOpen}
          onClick={onToggleRaw}
          aria-label={t("inlineImage.source")}
          title={t("inlineImage.source")}
          className="stitch-btn h-8 shrink-0 px-2.5 text-[12px]"
          style={
            rawOpen
              ? { backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)" }
              : { backgroundColor: "var(--bg)" }
          }
        >
          <Code2 className="size-3.5" />
          {t("inlineImage.source")}
        </button>
        <button
          type="button"
          data-sn2="inline-image-delete"
          onClick={onDelete}
          aria-label={t("inlineImage.delete")}
          title={t("inlineImage.delete")}
          className="stitch-btn h-8 shrink-0 px-2.5 text-[12px] text-[var(--error-text)]"
          style={{ backgroundColor: "var(--bg)" }}
        >
          <Trash2 className="size-3.5" />
          {t("inlineImage.delete")}
        </button>
      </div>
      {rawOpen && (
        <div className="border-t p-2" style={{ borderColor: "var(--border)" }}>
          <textarea
            data-sn2="inline-image-raw"
            value={block.raw}
            rows={2}
            aria-label={t("inlineImage.source")}
            onChange={(event) => onRaw(event.target.value)}
            className="w-full resize-y rounded-lg border p-2 font-mono text-[12px] leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}
          />
        </div>
      )}
    </div>
  );
}

export function InlineImageEditor({
  t,
  kind = "edit",
  draft,
  setDraft,
  onPaste,
  onDrop,
  onImageClick,
  replaceImage,
}: InlineImageEditorProps) {
  const blocks = useMemo(() => parseBlocks(draft), [draft]);
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  /** Mounted textarea per text-block index (offsets in the whole draft live in `blocksRef`). */
  const elsRef = useRef(new Map<number, HTMLTextAreaElement>());
  /** The text block the caret was last in — what the toolbar and paste handlers act on. */
  const activeRef = useRef(-1);
  /** Whole-body caret to place after the draft re-renders (undo/redo, deleting a picture). */
  const pendingCaretRef = useRef<number | null>(null);
  const [rawIndex, setRawIndex] = useState<number | null>(null);

  const controllerRef = useRef<EditSelectionController>({
    getSelection: () => {
      const now = blocksRef.current;
      let idx = activeRef.current;
      if (idx === now.length) return null; // Synthetic tail uses the end-of-draft fallback.
      let block = now[idx];
      let el = elsRef.current.get(idx);
      if (!block || block.type !== "text" || !el) {
        idx = now.findIndex((b) => b.type === "text");
        if (idx === -1) return null;
        block = now[idx];
        el = elsRef.current.get(idx);
        if (!block || block.type !== "text" || !el) return null;
      }
      return { start: block.start + (el.selectionStart ?? 0), end: block.start + (el.selectionEnd ?? 0) };
    },
    setSelection: (start, end) => {
      const now = blocksRef.current;
      const loc = locateCaret(now, start);
      if (!loc) return;
      const el = elsRef.current.get(loc.blockIndex);
      if (!el) return;
      const block = now[loc.blockIndex];
      let localEnd = loc.local;
      if (block && block.type === "text" && end > start) {
        localEnd = Math.max(loc.local, Math.min(block.text.length, end - block.start));
      }
      activeRef.current = loc.blockIndex;
      try {
        el.focus();
        el.setSelectionRange(loc.local, localEnd);
      } catch {
        // A detached textarea keeps its position.
      }
    },
    focus: () => {
      let idx = activeRef.current;
      if (!elsRef.current.get(idx)) {
        idx = blocksRef.current.findIndex((b) => b.type === "text");
      }
      elsRef.current.get(idx)?.focus();
    },
  });

  useLayoutEffect(() => {
    const controller = controllerRef.current;
    registerSelectionController(kind, controller);
    return () => unregisterSelectionController(kind, controller);
  }, [kind]);

  // Undo / redo restores the whole body; the caret it reports is a whole-body offset, so it is
  // placed once the new blocks have rendered (the textarea that holds it may have moved).
  const step = useCallback((action: "undo" | "redo") => {
    const result = action === "undo" ? undoDraftText(kind) : redoDraftText(kind);
    if (!result) return;
    pendingCaretRef.current = result.caret;
  }, [kind]);

  useLayoutEffect(() => {
    const pending = pendingCaretRef.current;
    if (pending === null) return;
    pendingCaretRef.current = null;
    const loc = locateCaret(blocks, pending);
    if (!loc) return;
    const el = elsRef.current.get(loc.blockIndex);
    if (!el) return;
    activeRef.current = loc.blockIndex;
    try {
      el.focus();
      el.setSelectionRange(loc.local, loc.local);
    } catch {
      // Detached: nothing to place the caret in.
    }
  }, [blocks]);

  // Ctrl+Z / Ctrl+Y while nothing is focused (e.g. right after the last picture was deleted) —
  // the focused textarea and the card buttons answer through the container's onKeyDown below.
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const action = undoRedoAction(event);
      if (!action) return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      step(action);
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [step]);

  const changeText = (index: number, text: string) => {
    setDraft(joinBlocks(replaceTextBlock(blocks, index, text)), "typing");
  };
  const changeCaption = (index: number, alt: string) => {
    setDraft(joinBlocks(replaceImageCaption(blocks, index, alt)), "typing");
  };
  const changeRaw = (index: number, raw: string) => {
    setDraft(joinBlocks(replaceImageRaw(blocks, index, raw)), "typing");
  };
  const swapImage = (index: number, url: string) => {
    const current = blocksRef.current;
    const target = current[index];
    const original = blocks[index];
    if (target?.type !== "image" || original?.type !== "image" || target.src !== original.src) return;
    setDraft(joinBlocks(replaceImageSrc(current, index, url)), "record");
  };
  const deleteImage = (index: number) => {
    const target = blocks[index];
    if (!target || target.type !== "image") return;
    // The caret lands where the picture was (the nearest text chunk), so Ctrl+Z right after a
    // delete undoes it without clicking back into the text first.
    pendingCaretRef.current = target.start;
    if (rawIndex === index) setRawIndex(null);
    setDraft(joinBlocks(removeImageBlock(blocks, index)), "record");
  };

  const onEditorKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    const action = undoRedoAction(event);
    if (!action) return;
    event.preventDefault();
    step(action);
  };

  // Keep the empty tail in the same keyed list as the paragraph it becomes on first input.
  const rows = blocks[blocks.length - 1]?.type === "image" ? [...blocks, null] : blocks;
  return (
    <div data-sn2="inline-image-editor" data-kind={kind} className="flex flex-col gap-2" onKeyDown={onEditorKeyDown}>
      {rows.map((block, index) => {
        if (!block || block.type === "text") {
          const tail = index === rows.length - 1 && rows[index - 1]?.type === "image";
          return (
            <BlockTextarea
              key={tail ? "t-tail" : `t-${index}`}
              dataSn2={block ? "inline-block-text" : "inline-block-tail"}
              ariaLabel={t("editor.body")}
              value={block?.text ?? ""}
              registerEl={(el) => {
                if (el) elsRef.current.set(index, el);
                else elsRef.current.delete(index);
              }}
              onFocus={() => {
                activeRef.current = index;
              }}
              onSelect={() => {
                activeRef.current = index;
              }}
              onChange={(event) => {
                const value = event.target.value;
                if (block) return changeText(index, value);
                const base = draft;
                const sep = base === "" || base.endsWith("\n\n") ? "" : base.endsWith("\n") ? "\n" : "\n\n";
                setDraft(base + sep + value, "typing");
              }}
              onPaste={(event) => onPaste(kind, event)}
              onDrop={(event) => onDrop(kind, event)}
              onBeforeInput={(event) => {
                const inputType = (event.nativeEvent as InputEvent | undefined)?.inputType;
                if (inputType !== "historyUndo" && inputType !== "historyRedo") return;
                event.preventDefault();
                step(inputType === "historyUndo" ? "undo" : "redo");
              }}
            />
          );
        }
        return (
          <ImageCard
            key={`i-${index}`}
            t={t}
            block={block}
            rawOpen={rawIndex === index}
            onToggleRaw={() => setRawIndex((cur) => (cur === index ? null : index))}
            onCaption={(alt) => changeCaption(index, alt)}
            onRaw={(raw) => changeRaw(index, raw)}
            onReplace={(url) => swapImage(index, url)}
            onDelete={() => deleteImage(index)}
            onImageClick={onImageClick}
            replaceImage={replaceImage}
          />
        );
      })}
    </div>
  );
}
