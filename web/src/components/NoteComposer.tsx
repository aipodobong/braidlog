/**
 * The composer: write/preview switch, folder, image paste/drop, markdown toolbar and send.
 *
 * It is its own component because the draft text is the one thing on this screen that changes at
 * typing speed. The text lives in `lib/draft-store`, which only this component subscribes to, so
 * a long paste re-renders this card — not the sidebar tree or the note list beside it. That was
 * the "글이 긴거 올리니 랙" report: `draft` used to be state at the `App` root.
 *
 * The workspace still owns the handlers (upload, toolbar, submit) because they share the token,
 * the toast and the list reload; they read the draft from the store when they run.
 */

import type { ClipboardEvent as ReactClipboardEvent, Dispatch, DragEvent as ReactDragEvent, RefObject, SetStateAction } from "react";
import { useMemo, useState } from "react";
import { Send } from "lucide-react";
import type { createTranslator } from "../i18n";
import { useDraftText } from "../lib/draft-store";
import { useEditorHistoryKeys } from "../lib/use-editor-history";
import type { EditorKind } from "../lib/editor";
import { MarkdownView } from "../lib/markdown";
import { MarkdownToolbar, type ToolbarAction } from "../lib/markdown-toolbar";
import { InlineImageEditor } from "./InlineImageEditor";
import { blocksHaveImages, parseBlocks } from "../lib/inline-image-blocks";
import { DraftImageStrip } from "./ImageStrip";
import { useBackLayer } from "../lib/back-stack";

export interface NoteComposerProps {
  t: ReturnType<typeof createTranslator>;
  readOnly: boolean;
  demoMode: boolean;
  blobEnabled: boolean;
  uploading: boolean;
  replaceImage?: (file: File) => Promise<string | null>;
  submitting: boolean;
  composerFolder: string;
  setComposerFolder: Dispatch<SetStateAction<string>>;
  /** Every folder path in the workspace, offered as autocomplete. */
  folderPaths: string[];
  composerTab: "write" | "preview";
  setComposerTab: Dispatch<SetStateAction<"write" | "preview">>;
  composerFull: boolean;
  setComposerFull: Dispatch<SetStateAction<boolean>>;
  draftRef: RefObject<HTMLTextAreaElement>;
  keepOriginal: boolean;
  setKeepOriginal: Dispatch<SetStateAction<boolean>>;
  handleCreate: () => void;
  handleEditorPaste: (kind: EditorKind, event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  handleEditorDrop: (kind: EditorKind, event: ReactDragEvent<HTMLTextAreaElement>) => void;
  runToolbarAction: (kind: EditorKind, action: ToolbarAction) => void;
  pickEditorFile: (kind: EditorKind) => void;
  handleWikiClick: (title: string) => void;
  setLightbox: Dispatch<SetStateAction<{ src: string; alt: string } | null>>;
}

export function NoteComposer({
  t,
  readOnly,
  demoMode,
  blobEnabled,
  uploading,
  replaceImage,
  submitting,
  composerFolder,
  setComposerFolder,
  folderPaths,
  composerTab,
  setComposerTab,
  composerFull,
  setComposerFull,
  draftRef,
  keepOriginal,
  setKeepOriginal,
  handleCreate,
  handleEditorPaste,
  handleEditorDrop,
  runToolbarAction,
  pickEditorFile,
  handleWikiClick,
  setLightbox,
}: NoteComposerProps) {
  const [draft, setDraft] = useDraftText("draft");
  const hasInlineImages = useMemo(() => blocksHaveImages(parseBlocks(draft)), [draft]);
  const historyKeys = useEditorHistoryKeys("draft", draftRef);
  const [focused, setFocused] = useState(false);
  // While the cursor is in the composer (FAB 「새 글」 or a tap), the phone's Back button drops
  // focus and keeps the draft instead of leaving the app mid-sentence. The text itself lives in
  // draft-store (and localStorage), so nothing typed is lost by the blur.
  const [backProtected, setBackProtected] = useState(false);
  useBackLayer("composer-focus", backProtected, () => {
    setBackProtected(false);
    draftRef.current?.blur();
  });
  // Read once per change instead of once per keystroke: the picture toggle only cares whether
  // the draft holds an image, not where it is.
  const hasImage = useMemo(() => /!\[[^\]]*\]\(/.test(draft), [draft]);
  // 1-line compact height (40px) when idle & empty; expands to fixed 180px on focus/input/preview
  // so typing never jumps the layout, and both write/preview use block box sizing (0px switch jump).
  const isExpanded = focused || draft.length > 0 || composerTab === "preview";
  const inlineHeight = isExpanded ? 180 : 40;

  return (
    <fieldset disabled={readOnly} className={readOnly ? "hidden" : "contents"}>
      <div
        className={
          composerFull
            ? "stitch-card fixed inset-0 z-40 flex flex-col gap-2 rounded-none p-3 sm:p-4"
            : "stitch-card mx-3 p-3.5 sm:mx-0"
        }
      >
        <div className="mb-2 flex min-w-0 items-center justify-between gap-1.5">
          <div
            role="group"
            aria-label={t("editor.mode")}
            className="flex shrink-0 items-center gap-0.5 rounded-lg p-0.5"
            style={{ backgroundColor: "var(--surface-2)" }}
          >
            {(["write", "preview"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                aria-pressed={composerTab === tab}
                onClick={() => setComposerTab(tab)}
                // A filled pill, not `stitch-accent-soft`: that class brings its own
                // border, which drew a box inside a box on the segmented control.
                className="min-h-11 rounded-md px-2 text-[12px] sm:px-3 font-medium transition-colors"
                style={
                  composerTab === tab
                    ? { backgroundColor: "var(--surface)", color: "var(--accent-soft-text)", boxShadow: "0 1px 2px rgba(0,0,0,0.18)" }
                    : { color: "var(--muted)" }
                }
              >
                {tab === "write" ? t("editor.write") : t("editor.preview")}
              </button>
            ))}
          </div>
          <input
            value={composerFolder}
            onChange={(e) => setComposerFolder(e.target.value)}
            placeholder={t("note.folderPlaceholder")}
            aria-label={t("note.folderPlaceholder")}
            list={folderPaths.length > 0 ? "sn2-folder-suggestions" : undefined}
            autoComplete="off"
            className="h-11 min-w-0 flex-1 rounded-lg border px-2.5 text-[12px] outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
          />
          {folderPaths.length > 0 && (
            <datalist id="sn2-folder-suggestions">
              {folderPaths.filter(Boolean).map((path) => (
                <option key={path} value={path} />
              ))}
            </datalist>
          )}
          {/* Only meaningful once this draft carries a picture: a permanent checkbox on
              the top bar read as a setting the reader had to understand up front. */}
          {hasImage && (
            <label
              className="ml-auto flex min-h-11 shrink-0 cursor-pointer items-center gap-1 text-[12px]"
              style={{ color: "var(--muted)" }}
              title={t("img.keepOriginalHint")}
            >
              <input
                type="checkbox"
                checked={keepOriginal}
                onChange={(e) => setKeepOriginal(e.target.checked)}
                className="size-3.5 cursor-pointer accent-[var(--accent)]"
              />
              {t("img.keepOriginal")}
            </label>
          )}
        </div>
        {composerTab === "write" && hasInlineImages ? (
          <div
            data-sn2="composer-inline"
            style={{
              display: "block",
              border: "1px solid transparent",
              ...(composerFull ? {} : { minHeight: 120, maxHeight: "55vh", padding: "8px 10px", overflowY: "auto" }),
            }}
            className={`w-full rounded-lg ${composerFull ? "min-h-0 flex-1 overflow-y-auto" : ""}`}
          >
            <InlineImageEditor
              t={t}
              kind="draft"
              draft={draft}
              setDraft={setDraft}
              onPaste={handleEditorPaste}
              onDrop={handleEditorDrop}
              onImageClick={(src, alt) => setLightbox({ src, alt })}
              replaceImage={replaceImage}
            />
          </div>
        ) : composerTab === "write" ? (
          <textarea
            ref={draftRef}
            rows={composerFull ? 20 : 1}
            value={draft}
            onChange={(e) => setDraft(e.target.value, "typing")}
            onKeyDown={historyKeys.onKeyDown}
            onBeforeInput={historyKeys.onBeforeInput}
            onFocus={() => {
              setFocused(true);
              setBackProtected(true);
            }}
            onBlur={() => {
              setBackProtected(false);
              if (!draft.trim()) setFocused(false);
            }}
            onPaste={(e) => void handleEditorPaste("draft", e)}
            onDrop={(e) => void handleEditorDrop("draft", e)}
            placeholder={t("composer.placeholder")}
            style={{
              display: "block",
              wordBreak: "keep-all",
              overflowWrap: "break-word",
              ...(composerFull
                ? {}
                : {
                    height: inlineHeight,
                    padding: "8px 10px",
                    border: "1px solid transparent",
                    overflowY: isExpanded ? "auto" : "hidden",
                    transition: "height 140ms ease",
                  }),
            }}
            className={`w-full resize-none rounded-lg bg-transparent text-[14px] leading-[1.5] outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
              composerFull ? "min-h-0 flex-1 overflow-y-auto" : ""
            }`}
          />
        ) : (
          <div
            style={{
              display: "block",
              borderColor: "var(--border)",
              backgroundColor: "var(--bg)",
              ...(composerFull
                ? {}
                : {
                    height: inlineHeight,
                    padding: "8px 10px",
                    overflowY: "auto",
                  }),
            }}
            className={`rounded-lg border ${
              composerFull ? "min-h-0 flex-1 overflow-y-auto p-2.5" : ""
            }`}
          >
            {draft.trim() ? (
              <MarkdownView
                content={draft}
                onWikiClick={handleWikiClick}
                onImageClick={(src, alt) => setLightbox({ src, alt })}
                codeLabels={{ copy: t("code.copy"), copied: t("code.copied"), failed: t("code.copyFailed") }}
              />
            ) : (
              <span className="text-xs" style={{ color: "var(--muted)" }}>
                {t("editor.previewEmpty")}
              </span>
            )}
          </div>
        )}
        {composerTab === "write" && (
          <DraftImageStrip
            t={t}
            kind="draft"
            onImageClick={(src, alt) => setLightbox({ src, alt })}
            className="mt-1.5"
          />
        )}
        <div className="mt-1.5 flex flex-nowrap items-center justify-between gap-1 sm:mt-2">
          <div className="min-w-0 flex-1">
            <MarkdownToolbar
              t={t}
              kind="draft"
              full={composerFull}
              demoMode={demoMode}
              blobEnabled={blobEnabled}
              onToggleFull={() => setComposerFull((v) => !v)}
              onAction={(action) => runToolbarAction("draft", action)}
              onPickFile={() => pickEditorFile("draft")}
            />
          </div>
          <span className="hidden min-w-0 truncate text-xs lg:inline" style={{ color: "var(--muted)" }}>
            {uploading
              ? t("attach.uploading")
              : demoMode
                ? t("attach.disabledDemo")
                : !blobEnabled
                  ? t("attach.unavailable")
                  : t("editor.pasteHint")}
          </span>
          <button
            type="button"
            disabled={submitting || uploading || !draft.trim()}
            onClick={handleCreate}
            aria-label={t("composer.submit")}
            title={t("composer.submit")}
            className="ml-0.5 grid h-11 w-11 shrink-0 cursor-pointer place-items-center rounded-full text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            style={{ backgroundColor: "var(--accent)" }}
          >
            {uploading ? (
              <span aria-hidden="true" data-sn2="composer-uploading" className="inline-block size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
            ) : (
              <Send className="size-4" />
            )}
          </button>
        </div>
      </div>
    </fieldset>
  );
}
