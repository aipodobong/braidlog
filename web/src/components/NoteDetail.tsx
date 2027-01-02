/**
 * The note pane: the header strip (author, version, folder, and the five buttons a person uses
 * most), the markdown body or the editor, the conflict/diff banner, the outline rail, and the
 * discussion underneath.
 *
 * Everything that talks to the server (save, pin, archive, insight, share, history, delete) is a
 * callback: this module draws the note and reports presses, the workspace owns the state.
 */

import type {
  ClipboardEvent as ReactClipboardEvent,
  Dispatch,
  DragEvent as ReactDragEvent,
  MutableRefObject,
  RefObject,
  SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, Check, ChevronDown, Code2, Copy, Folder, History, Pencil, Pin, Share2, Sparkles, Trash2 } from "lucide-react";
import { createTranslator } from "../i18n";
import type { Locale } from "../i18n";
import { actorKind, actorName } from "../lib/actor";
import { Avatar } from "./Avatar";
import { MarkdownWarnings } from "./MarkdownWarnings";
import { clearEditRecovery, recoveryForNote, saveEditRecovery } from "../lib/edit-recovery";
import { getDraftText, setDraftText, useDraftText } from "../lib/draft-store";
import { useEditorHistoryKeys } from "../lib/use-editor-history";
import { formatStamp, localeTag } from "../lib/note-utils";
import { markdownToHtml } from "../lib/html-sandbox-core";
import { MergeReview } from "./MergeReview";
import { lineDiff } from "../lib/diff";
import type { EditorKind } from "../lib/editor";
import { MarkdownView } from "../lib/markdown";
import { MarkdownToolbar, type ToolbarAction } from "../lib/markdown-toolbar";
import { yieldToMain } from "../lib/schedule";
import {
  dragCarriesImages,
  htmlHasImage,
  imageFilesFromDataTransfer,
  imageUrlsFromUriList,
  isEditableTarget,
  isImageFile,
} from "../lib/draft-images";
import type { CommentRow, MarkdownWarning, MemoDetail, ReadUploadPreview, ShareState, ViewScope } from "../types";
import { CommentsSection } from "./CommentsSection";
import { DraftImageStrip } from "./ImageStrip";
import { InlineImageEditor } from "./InlineImageEditor";
import { blocksHaveImages, parseBlocks } from "../lib/inline-image-blocks";

/** Labels for the sandboxed HTML preview, shared by every markdown surface in this screen. */
const HTML_LABELS = (t: ReturnType<typeof createTranslator>) => ({
  label: t("html.label"),
  copy: t("html.copy"),
  copied: t("html.copied"),
  preview: t("html.preview"),
  source: t("html.source"),
});

/** Labels for the fenced code blocks' one-press copy button, shared by every body surface. */
const CODE_LABELS = (t: ReturnType<typeof createTranslator>) => ({
  copy: t("code.copy"),
  copied: t("code.copied"),
  failed: t("code.copyFailed"),
});

/** The diagram fallbacks every body surface shares: svg, d2, and the d2 engine's loading note. */
const DIAGRAM_LABELS = (t: ReturnType<typeof createTranslator>) => ({
  svgErrorLabel: t("diagram.svgError"),
  d2ErrorLabel: t("diagram.d2Error"),
  d2LoadingLabel: t("diagram.d2Loading"),
});

/** A table's names: the scrolling region and the two drag handles (batch 10-D). */
const TABLE_LABELS = (t: ReturnType<typeof createTranslator>) => ({
  tableLabel: t("table.label"),
  tableColumnResizeLabel: t("table.resizeColumn"),
  tableRowResizeLabel: t("table.resizeRow"),
});

export type EditConflict = {
  baseVersion?: number;
  draft: string;
  latest: string;
  folderMine: string;
  folderTheirs: string;
};

export interface NoteDetailProps {
  t: ReturnType<typeof createTranslator>;
  locale: Locale;
  detail: MemoDetail;
  identityId?: string;
  editFolderBase?: string;
  demoMode: boolean;
  readOnly: boolean;
  blobEnabled: boolean;
  detailBodyPending: boolean;
  detailPreview: { title: string; summary: string } | null;
  detailError: "notfound" | "error" | null;
  /** Non-blocking markdown remarks the last save (or create) of this note brought back. */
  detailWarnings: MarkdownWarning[];
  dismissDetailWarnings: () => void;

  copied: boolean;
  setCopied: Dispatch<SetStateAction<boolean>>;
  copyText: (text: string) => Promise<boolean>;
  setMemoFlag: (field: "pinned" | "status") => void;
  openDetail: (id: string) => void;
  openShare: () => void;
  detailShareState?: ShareState;
  openHistory: () => void;
  handleInsight: () => void;
  onDeleteInsight?: () => void;
  insightLoading: boolean;
  insightMd: string;
  /** The version the shown insight describes; older than `detail.version` means it is stale. */
  insightVersion: number | null;
  insightUpdatedAt: string | null;
  setDeleteOpen: Dispatch<SetStateAction<boolean>>;

  editing: boolean;
  setEditing: Dispatch<SetStateAction<boolean>>;
  // The editor's text subscribes to `lib/draft-store` itself: a keystroke in a long note must
  // not re-render the shell around it (it used to be state at the `App` root).
  editFolder: string;
  setEditFolder: Dispatch<SetStateAction<string>>;
  setEditFolderBase: Dispatch<SetStateAction<string>>;
  editSaving: boolean;
  editError: string | null;
  setEditError: Dispatch<SetStateAction<string | null>>;
  mergeToken?: string;
  editConflict: EditConflict | null;
  setEditConflict: Dispatch<SetStateAction<EditConflict | null>>;
  editorTab: "write" | "preview";
  setEditorTab: Dispatch<SetStateAction<"write" | "preview">>;
  editorFull: boolean;
  setEditorFull: Dispatch<SetStateAction<boolean>>;
  keepOriginal: boolean;
  setKeepOriginal: Dispatch<SetStateAction<boolean>>;
  /** Set when "edit" was pressed before the body landed; the editor opens when it does. */
  editAfterLoadRef: MutableRefObject<string | null>;
  handleSaveEdit: () => void;
  reloadLatestEdit: () => void;
  handleEditorPaste: (kind: EditorKind, event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  handleEditorDrop: (kind: EditorKind, event: ReactDragEvent<HTMLTextAreaElement>) => void;
  /** Pictures pasted/dropped on the read view while they upload (local previews). */
  readUploadPreviews?: ReadUploadPreview[];
  /** Read-view paste/drop: upload the pictures and append them to this note (no edit mode needed). */
  onReadImageInput?: (input: { files?: File[]; html?: string; uriList?: string }) => void;
  runToolbarAction: (kind: EditorKind, action: ToolbarAction) => void;
  pickEditorFile: (kind: EditorKind) => void;
  /** Upload a replacement picture for an inline image card and return its stored URL. */
  replaceImage?: (file: File) => Promise<string | null>;
  showToast: (message: string) => void;

  detailPaneRef: RefObject<HTMLDivElement>;
  detailContentRef: RefObject<HTMLDivElement>;
  headings: string[];
  outlineWidth: number;
  setOutlineWidth: Dispatch<SetStateAction<number>>;
  mainRef: RefObject<HTMLElement>;

  handleWikiClick: (title: string) => void;
  toggleTaskAt: (taskIndex: number) => void;
  setLightbox: Dispatch<SetStateAction<{ src: string; alt: string } | null>>;
  setDocPreview: Dispatch<SetStateAction<{ url: string; name: string } | null>>;
  setFolderFilter: (folder: string | null) => void;
  setScope: (scope: ViewScope) => void;
  closeDetail: () => void;
  loadList: (
    q?: string,
    opts?: { scope?: ViewScope; folder?: string | null; actor?: string | null; tag?: string | null },
  ) => void;
  search: string;

  detailId: string | null;
  loadComments: (memoId: string) => void;
  comments: CommentRow[];
  commentsLoading: boolean;
  commentsError: boolean;
  commentsFadeRef: RefObject<HTMLDivElement>;
  commentDraft: string;
  setCommentDraft: Dispatch<SetStateAction<string>>;
  /** The comment a reply is being written for (one-level threads), or null for a top-level comment. */
  commentReplyTo?: CommentRow | null;
  setCommentReplyTo?: Dispatch<SetStateAction<CommentRow | null>>;
  commentBusy: boolean;
  postComment: () => void;
  attachCommentFiles: (files: FileList | File[] | null | undefined) => void;
  commentAttachBusy: boolean;
  commentDropHot: boolean;
  setCommentDropHot: Dispatch<SetStateAction<boolean>>;
  commentFileRef: RefObject<HTMLInputElement>;
  commentImages: string[];
  setCommentImages: Dispatch<SetStateAction<string[]>>;
  editRef: RefObject<HTMLTextAreaElement>;
  /** The signed-in actor id and role: a comment's own author (or an admin) may edit it. */
  myActor?: string | null;
  isAdmin?: boolean;
  updateComment?: (commentId: string, content: string) => Promise<boolean>;
  deleteComment?: (commentId: string) => Promise<boolean>;
}

/**
 * The editor's text surface, and only that.
 *
 * The draft lives in `lib/draft-store`, and this component is the one subscriber inside the detail
 * pane. Before the split the whole `NoteDetail` subscribed, so every keystroke re-rendered the
 * header icons, the toolbar, the outline and the comment thread — measurable lag on a long note and
 * the reason a peek at the toolbar during typing could drop a caret.
 *
 * The box is exactly as tall as the note it holds: `scrollHeight` measured after `height:auto` (so
 * shrinking works too) while inline, and no measurement at all in full screen, where flex owns the
 * height. Keystrokes are batched into one animation frame so a long note never pays a layout per key.
 */
function EditBody({
  cleanDraft,
  persistEdit,
  t,
  editRef,
  editorTab,
  editorFull,
  onPaste,
  onDrop,
  onWikiClick,
  setLightbox,
  replaceImage,
}: {
  cleanDraft: string | null;
  persistEdit: (draft: string) => boolean;
  t: ReturnType<typeof createTranslator>;
  editRef: RefObject<HTMLTextAreaElement>;
  editorTab: "write" | "preview";
  editorFull: boolean;
  onPaste: (kind: EditorKind, event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  onDrop: (kind: EditorKind, event: ReactDragEvent<HTMLTextAreaElement>) => void;
  onWikiClick: (title: string) => void;
  setLightbox: Dispatch<SetStateAction<{ src: string; alt: string } | null>>;
  replaceImage?: (file: File) => Promise<string | null>;
}) {
  const [draft, setDraft] = useDraftText("edit");
  useLayoutEffect(() => {
    if (draft === cleanDraft) {
      persistEdit(draft);
      return;
    }
    const timer = window.setTimeout(() => persistEdit(draft), 500);
    const flush = () => {
      window.clearTimeout(timer);
      persistEdit(getDraftText("edit"));
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
    };
  }, [draft, cleanDraft, persistEdit]);
  const historyKeys = useEditorHistoryKeys("edit", editRef);
  const frameRef = useRef<number | null>(null);
  // A note with standalone `![alt](url)` lines gets the block editor so each picture shows in
  // place; every other note stays the one plain textarea it always was (zero overhead, no
  // behaviour change).
  const hasInlineImages = useMemo(() => blocksHaveImages(parseBlocks(draft)), [draft]);

  const syncHeight = () => {
    const el = editRef.current;
    if (!el) return;
    if (editorFull) {
      el.style.height = "";
      return;
    }
    const previousMin = el.style.minHeight;
    el.style.height = "auto";
    el.style.minHeight = "0px";
    const border = Math.max(0, el.offsetHeight - el.clientHeight);
    const content = el.scrollHeight + border;
    el.style.minHeight = previousMin;
    el.style.height = `${content}px`;
  };
  const queueHeight = () => {
    if (typeof requestAnimationFrame !== "function") return;
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      syncHeight();
    });
  };

  useLayoutEffect(() => {
    if (editorTab !== "write") return;
    syncHeight();
    return () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorFull, editorTab]);

  useEffect(() => {
    if (editorTab === "write") queueHeight();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  if (editorTab !== "write") {
    return (
      <div
        className={`overflow-y-auto rounded-xl border p-3 ${editorFull ? "min-h-0 flex-1" : "min-h-[160px]"}`}
        style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}
      >
        {draft.trim() ? (
          <MarkdownView
            content={draft}
            onWikiClick={onWikiClick}
            onImageClick={(src, alt) => setLightbox({ src, alt })}
            externalImageLabel={t("image.loadExternal")}
            htmlLabels={HTML_LABELS(t)}
            codeLabels={CODE_LABELS(t)}
            {...DIAGRAM_LABELS(t)}
            {...TABLE_LABELS(t)}
          />
        ) : (
          <span className="text-xs" style={{ color: "var(--muted)" }}>
            {t("editor.previewEmpty")}
          </span>
        )}
      </div>
    );
  }

  if (hasInlineImages) {
    return (
      <InlineImageEditor
        t={t}
        draft={draft}
        setDraft={setDraft}
        onPaste={onPaste}
        onDrop={onDrop}
        onImageClick={(src, alt) => setLightbox({ src, alt })}
        replaceImage={replaceImage}
      />
    );
  }

  return (
    <>
      <textarea
        ref={editRef}
        rows={editorFull ? 24 : 4}
        value={draft}
        onChange={(e) => setDraft(e.target.value, "typing")}
        onKeyDown={historyKeys.onKeyDown}
        onBeforeInput={historyKeys.onBeforeInput}
        onPaste={(e) => onPaste("edit", e)}
        onDrop={(e) => onDrop("edit", e)}
        className={`w-full rounded-xl border p-3 font-mono text-[13px] leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
          editorFull ? "min-h-0 flex-1 resize-none overflow-y-auto" : "resize-none overflow-hidden"
        }`}
        style={{
          backgroundColor: "var(--bg)",
          borderColor: "var(--border)",
          ...(editorFull ? {} : { minHeight: 140 }),
        }}
      />
      {/* Pictures in the draft, the moment they arrive — no save or preview tab needed. */}
      <DraftImageStrip
        t={t}
        kind="edit"
        onImageClick={(src, alt) => setLightbox({ src, alt })}
        className="mt-1"
      />
    </>
  );
}

/**
 * The save button, and only the save button.
 *
 * Its `disabled` state is the one other thing that depends on the text ("an empty note cannot be
 * saved"), so it subscribes on its own instead of making the whole pane re-render per keystroke.
 */
function SaveButton({
  t,
  editSaving,
  hasConflict,
  onSave,
}: {
  t: ReturnType<typeof createTranslator>;
  editSaving: boolean;
  hasConflict: boolean;
  onSave: () => void;
}) {
  const [draft] = useDraftText("edit");
  return (
    <button
      type="button"
      disabled={editSaving || !draft.trim() || hasConflict}
      onClick={() => onSave()}
      title={hasConflict ? t("note.conflictHint") : undefined}
      aria-busy={editSaving}
      className="stitch-btn min-h-11 px-3.5 text-xs text-white disabled:opacity-45"
      style={{ backgroundColor: "var(--accent)" }}
    >
      {editSaving ? t("note.editSaving") : t("note.editSave")}
    </button>
  );
}

export function NoteDetail({
  t,
  locale,
  detail,
  identityId = "local",
  editFolderBase = detail.folder ?? "",
  demoMode,
  readOnly,
  blobEnabled,
  detailBodyPending,
  detailPreview,
  detailError,
  detailWarnings,
  dismissDetailWarnings,
  copied,
  setCopied,
  copyText,
  setMemoFlag,
  openDetail,
  openShare,
  detailShareState = "unknown",
  openHistory,
  handleInsight,
  onDeleteInsight,
  insightLoading,
  insightMd,
  insightVersion,
  insightUpdatedAt,
  setDeleteOpen,
  editing,
  setEditing,
  editFolder,
  setEditFolder,
  setEditFolderBase,
  editSaving,
  editError,
  setEditError,
  editConflict, mergeToken,
  setEditConflict,
  editorTab,
  setEditorTab,
  editorFull,
  setEditorFull,
  keepOriginal,
  setKeepOriginal,
  editAfterLoadRef,
  handleSaveEdit,
  reloadLatestEdit,
  handleEditorPaste,
  handleEditorDrop,
  readUploadPreviews,
  onReadImageInput,
  runToolbarAction,
  pickEditorFile,
  replaceImage,
  showToast,
  detailPaneRef,
  detailContentRef,
  headings,
  outlineWidth,
  setOutlineWidth,
  handleWikiClick,
  toggleTaskAt,
  setLightbox,
  setDocPreview,
  setFolderFilter,
  setScope,
  closeDetail,
  loadList,
  search,
  detailId,
  loadComments,
  comments,
  commentsLoading,
  commentsError,
  commentsFadeRef,
  commentDraft,
  setCommentDraft,
  commentReplyTo,
  setCommentReplyTo,
  commentBusy,
  postComment,
  attachCommentFiles,
  commentAttachBusy,
  commentDropHot,
  setCommentDropHot,
  commentFileRef,
  commentImages,
  setCommentImages,
  editRef,
  myActor,
  isAdmin,
  updateComment,
  deleteComment,
}: NoteDetailProps) {
  // The text being typed is *not* state of this screen: `EditBody` (the textarea and its preview)
  // and `SaveButton` subscribe to `lib/draft-store` themselves. A keystroke used to re-render this
  // whole pane — header icons, toolbar, comments — for every character.
  const [outlineOpen, setOutlineOpen] = useState(false);
  useEffect(() => setOutlineOpen(false), [detail.id]);
  const [insightExpanded, setInsightExpanded] = useState(true);
  // Read-view drop: true while a picture/file drag is over the note (draws the drop highlight).
  const [dropHot, setDropHot] = useState(false);
  const dragDepthRef = useRef(0);
  const readInputRef = useRef(onReadImageInput);
  readInputRef.current = onReadImageInput;
  const readPreviews = (readUploadPreviews ?? []).filter((p) => p.noteId === detail.id);
  useEffect(() => {
    setInsightExpanded(true);
  }, [detail.id, insightUpdatedAt]);

  // The body is drawn one task after the pane's own paint.
  //
  // Opening a note used to parse and draw its whole markdown inside the click that asked for it:
  // the cost grew with the note (1.5 s for a 2 KB note, 4.3 s for 9.6 KB at CPU 4x), and the
  // press stayed "open" for all of it. The header, the title and the skeleton are what the reader
  // needs in the first frame; the body follows as soon as that frame has been shown, which ends
  // the interaction at the paint instead of at the end of the parse.
  //
  // The key is the note *and* its version and length: an edit that comes back in the same note
  // must be drawn again, and a note left for another note must not show the old body for a frame.
  // Short bodies (the cached note almost every tap opens) paint in the same commit as the pane:
  // deferring them one task is what made a cached open flash the five-line skeleton for a frame
  // after the pane appeared. Long notes (35k+ chars cost 100–230ms to parse at CPU 4x) keep the
  // one-task yield, so the press still settles at the painted pane (INP gate) and the body follows.
  const SHORT_BODY_CHARS = 8000;
  const bodyChars = (detail.content_md ?? "").length;
  const bodyKey = useMemo(() => detailBodyPending ? "" : `${detail.id}#${detail.content_md}`,
    [detailBodyPending, detail.id, detail.content_md]);
  const paintBodyImmediately = bodyKey !== "" && bodyChars <= SHORT_BODY_CHARS;
  const [paintedBodyKey, setPaintedBodyKey] = useState("");
  useEffect(() => {
    if (!bodyKey) {
      setPaintedBodyKey("");
      return;
    }
    if (paintBodyImmediately) return;
    let cancelled = false;
    void yieldToMain().then(() => {
      if (cancelled) return;
      startTransition(() => setPaintedBodyKey(bodyKey));
    });
    return () => {
      cancelled = true;
    };
  }, [bodyKey, paintBodyImmediately]);
  const bodyReady = bodyKey !== "" && (paintedBodyKey === bodyKey || paintBodyImmediately);
  // A read-only account (the demo, or a read token) sees the note and no write affordances.
  const writeLocked = demoMode || readOnly;
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [recoveryRevision, refreshRecovery] = useState(0);
  const recovery = useMemo(
    () => editing || detailBodyPending || writeLocked ? null : recoveryForNote(identityId, detail),
    [editing, detailBodyPending, writeLocked, identityId, detail, recoveryRevision],
  );
  const baseVersion = useRef(detail.version);
  useLayoutEffect(() => {
    setConfirmCancel(false);
    // Capture once per edit session, even when a cached body is revalidated later.
    if (editing) {
      baseVersion.current = editConflict
        ? recoveryForNote(identityId, detail)?.rec.baseVersion ?? detail.version
        : detail.version;
    }
  }, [editing, detail.id, identityId]);

  // A cached comparison may still receive a newer body from background revalidation.
  useLayoutEffect(() => {
    if (!editing || !editConflict) return;
    const folderTheirs = detail.folder ?? "";
    if (editConflict.latest !== detail.content_md || editConflict.folderTheirs !== folderTheirs) {
      setEditConflict({ ...editConflict, latest: detail.content_md, folderTheirs });
      setEditFolderBase(folderTheirs);
    }
  }, [editing, editConflict, detail.content_md, detail.folder, setEditConflict, setEditFolderBase]);

  const blogLabel = detail.visibility?.blog === "published" ? " · " + t("share.liveBlog") : "";
  const shareLabel = detailShareState === "public"
    ? t("share.liveLink") + " · " + t("share.button")
    : t(detailShareState === "unknown" ? "share.toolbarUnknown" : "share.button");
  const clearRecovery = () => clearEditRecovery(window.location.origin, identityId, detail.id);
  const [draftFailed, setDraftFailed] = useState(false);
  const persistEdit = useCallback((draft: string) => {
    // A 409 puts the latest text in the textarea while the comparison holds our draft.
    const content = editConflict?.draft ?? draft;
    const folder = editConflict?.folderMine ?? editFolder;
    const workspaceId = window.location.origin;
    if (content === detail.content_md && folder === (detail.folder ?? "")) {
      setDraftFailed(false);
      clearEditRecovery(workspaceId, identityId, detail.id);
      return true;
    }
    const saved = saveEditRecovery({
      workspaceId, identityId, memoId: detail.id, baseVersion: baseVersion.current,
      content, folder, updatedAt: Date.now(),
    });
    setDraftFailed(!saved);
    return saved;
  }, [detail.id, detail.content_md, detail.folder, identityId, editFolder, editConflict]);

  const startEdit = () => {
    setDraftFailed(false);
    const saved = recoveryForNote(identityId, detail);
    setDraftText("edit", saved?.rec.content ?? detail.content_md, "reset");
    setEditFolder(saved?.rec.folder ?? detail.folder ?? "");
    setEditFolderBase(detail.folder ?? "");
    setEditorTab("write");
    setEditError(null);
    setEditConflict(saved?.conflict ?? null);
    setEditing(true);
  };
  const closeEdit = () => {
    setConfirmCancel(false);
    setEditing(false);
    setEditError(null);
    setEditConflict(null);
  };
  const cancelEdit = () => {
    if (editConflict || getDraftText("edit") !== detail.content_md || editFolder.trim() !== editFolderBase.trim()) {
      setConfirmCancel(true);
      return;
    }
    clearRecovery();
    closeEdit();
  };
  const saveEdit = () => {
    setConfirmCancel(false);
    if (editConflict) return;
    if (baseVersion.current !== detail.version) {
      setEditConflict({
        baseVersion: baseVersion.current, draft: getDraftText("edit"), latest: detail.content_md,
        folderMine: editFolder, folderTheirs: detail.folder ?? "",
      });
      return;
    }
    persistEdit(getDraftText("edit"));
    handleSaveEdit();
  };
  // Ctrl+V / drag-and-drop straight on the note body: only with a write credential, storage on,
  // and while the real body is on screen and not being edited (the editor has its own handlers).
  const canDirectImage =
    !editing && !writeLocked && blobEnabled && !detailBodyPending && bodyReady && Boolean(onReadImageInput);

  // Read-view Ctrl+V: a copied picture (no text field or dialog focused) attaches to this note.
  useEffect(() => {
    if (!canDirectImage) return;
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || isEditableTarget(event.target)) return;
      if (typeof document !== "undefined" && document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const data = event.clipboardData;
      if (!data) return;
      const files = imageFilesFromDataTransfer(data) as unknown as File[];
      const html = data.getData("text/html") ?? "";
      if (files.length === 0 && !htmlHasImage(html)) return;
      event.preventDefault();
      readInputRef.current?.({ files, html });
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [canDirectImage, detail.id]);

  const paneDragTypes = (event: ReactDragEvent<HTMLDivElement>) => {
    const types = event.dataTransfer?.types;
    return dragCarriesImages(types ? Array.from(types) : null);
  };
  const paneDragIgnored = (event: ReactDragEvent<HTMLDivElement>) => {
    if (isEditableTarget(event.target)) return true;
    const target = event.target as Element | null;
    return Boolean(target && typeof target.closest === "function" && target.closest("#comments"));
  };
  const onPaneDragEnter = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!canDirectImage || !paneDragTypes(event) || paneDragIgnored(event)) return;
    dragDepthRef.current += 1;
    if (!dropHot) setDropHot(true);
  };
  const onPaneDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!canDirectImage || !paneDragTypes(event) || paneDragIgnored(event)) return;
    event.preventDefault();
    try {
      event.dataTransfer.dropEffect = "copy";
    } catch {
      // Some browsers refuse writes to the drop effect; the default copy is fine.
    }
    if (!dropHot) setDropHot(true);
  };
  const onPaneDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!canDirectImage || !paneDragTypes(event)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDropHot(false);
  };
  const onPaneDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    dragDepthRef.current = 0;
    setDropHot(false);
    if (!canDirectImage || paneDragIgnored(event)) return;
    const data = event.dataTransfer;
    if (!data) return;
    const files = Array.from(data.files ?? []);
    const html = data.getData("text/html") ?? "";
    const uriList = data.getData("text/uri-list") ?? "";
    const hasImageFiles = files.some((file) => isImageFile(file));
    const hasHtmlImage = htmlHasImage(html);
    const uriImages = imageUrlsFromUriList(uriList);
    if (!hasImageFiles && !hasHtmlImage && uriImages.length === 0) return;
    event.preventDefault();
    readInputRef.current?.({ files, html, uriList });
  };
  const outline = (
    <ul className="flex flex-col gap-1 text-[13px] lg:text-xs">
      {headings.map((h, idx) => (
        <li key={idx}>
          <button
            type="button"
            onClick={() => {
              const hs = detailContentRef.current?.querySelectorAll("h1, h2, h3");
              if (!hs) return;
              // Collapse before computing the scroll destination. The panel moves the body.
              if (outlineOpen) flushSync(() => setOutlineOpen(false));
              const target = hs.length === headings.length ? hs[idx]
                : Array.from(hs).find(el => el.textContent?.trim() === h.trim());
              target?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
            className="min-h-11 lg:min-h-6 w-full truncate rounded px-1.5 py-1 text-left hover:opacity-80"
            style={{ color: "var(--muted)" }}
          >
            {h}
          </button>
        </li>
      ))}
    </ul>
  );

  return (
            <div className="mx-auto flex max-w-5xl gap-0" ref={detailPaneRef} data-sn2="detail-pane"
              onDragEnter={onPaneDragEnter}
              onDragOver={onPaneDragOver}
              onDragLeave={onPaneDragLeave}
              onDrop={onPaneDrop}
            >
              <div
                className="relative min-w-0 flex-1 rounded-2xl border p-4 sm:p-6"
                style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
              >
                {dropHot && canDirectImage && (
                  <div
                    data-sn2="read-drop-overlay"
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 z-20 flex items-start justify-center rounded-2xl border-2 border-dashed p-4"
                    style={{
                      borderColor: "var(--accent)",
                      backgroundColor: "color-mix(in srgb, var(--accent) 8%, transparent)",
                    }}
                  >
                    <span
                      className="rounded-full px-3 py-1 text-xs font-medium text-white shadow"
                      style={{ backgroundColor: "var(--accent)" }}
                    >
                      {t("drop.addToNote")}
                    </span>
                  </div>
                )}
                <div
                  className="mb-4 flex flex-col gap-2 border-b pb-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
                  style={{ borderColor: "var(--border)" }}
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs" style={{ color: "var(--muted)" }}>
                    <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                      <Avatar name={detail.last_actor} kind={actorKind(detail.last_actor, detail.actor_kind)} size={16} />
                      <span>{actorName(detail.last_actor)} · v{detail.version}</span>
                    </span>
                    {detail.folder ? (
                      <button
                        type="button"
                        onClick={() => {
                          setFolderFilter(detail.folder);
                          setScope("all");
                          closeDetail();
                          void loadList(search, { scope: "all", folder: detail.folder });
                        }}
                        className="inline-flex min-h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[12px] hover:opacity-80"
                        style={{ borderColor: "var(--border)" }}
                        title={t("note.folder")}
                      >
                        <Folder className="size-3" /> {detail.folder}
                      </button>
                    ) : null}
                    {detail.work ? (
                      <span
                        data-sn2="work-badge"
                        aria-label={t("work.label")}
                        title={detail.work.note ?? undefined}
                        className="inline-flex min-h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[12px]"
                        style={{
                          borderColor: detail.work.state === "doing" ? "var(--accent)" : "var(--border)",
                          color: detail.work.state === "doing" ? "var(--accent-soft-text)" : "var(--muted)",
                        }}
                      >
                        {detail.work.state === "doing" ? "🔄" : "✅"}{" "}
                        {t(detail.work.state === "doing" ? "work.doing" : "work.done")}
                        {detail.work.by ? ` · @${actorName(detail.work.by)}` : ""}
                        {detail.work.state === "doing" && detail.work.until && !detail.work.expired
                          ? ` · ~${new Date(detail.work.until).toLocaleTimeString(localeTag(locale), { hour: "2-digit", minute: "2-digit" })}`
                          : ""}
                        {detail.work.state === "doing" && detail.work.expired ? ` (${t("work.expired")})` : ""}
                      </span>
                    ) : null}
                  </div>
                  <div className="-mx-1 flex min-w-0 items-center justify-between pb-0.5 sm:mx-0 sm:justify-start">
                    <button
                      type="button"
                      data-toolbar-primary="pin"
                      onClick={() => void setMemoFlag("pinned")}
                      disabled={writeLocked}
                      aria-pressed={detail.pinned}
                      aria-label={detail.pinned ? t("note.unpin") : t("note.pin")}
                      title={detail.pinned ? t("note.unpin") : t("note.pin")}
                      className="stitch-btn h-10 w-10 sm:h-11 sm:w-11 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
                      style={
                        detail.pinned
                          ? { backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)", borderColor: "var(--accent)" }
                          : { color: "var(--muted)" }
                      }
                    >
                      {detail.pinned ? <Pin className="size-4" fill="currentColor" /> : <Pin className="size-4" />}
                    </button>
                    <button
                      type="button"
                      data-toolbar-primary="copy"
                      onClick={async () => {
                        const ok = await copyText(detail.content_md);
                        setCopied(ok);
                        if (!ok) showToast(t("note.copyFailed"));
                        else window.setTimeout(() => setCopied(false), 1500);
                      }}
                      disabled={detailBodyPending}
                      aria-label={copied ? t("note.copied") : t("note.copy")}
                      title={copied ? t("note.copied") : t("note.copy")}
                      className="stitch-btn h-10 w-10 sm:h-11 sm:w-11 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)] disabled:cursor-progress disabled:opacity-45"
                      style={{ color: "var(--muted)" }}
                    >
                      {copied ? <Check className="size-4 text-[var(--success-text)]" /> : <Copy className="size-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await copyText(markdownToHtml(detail.content_md));
                        showToast(ok ? t("note.copyHtmlDone") : t("note.copyFailed"));
                      }}
                      disabled={detailBodyPending}
                      aria-label={t("note.copyHtml")}
                      title={t("note.copyHtml")}
                      className="stitch-btn h-10 w-10 sm:h-11 sm:w-11 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)] disabled:cursor-progress disabled:opacity-45"
                      style={{ color: "var(--muted)" }}
                    >
                      <Code2 className="size-4" />
                    </button>
                    <button
                      type="button"
                      data-toolbar-primary="edit"
                      onClick={() => {
                        // A pending body: the text lands in a moment, then the editor opens on it.
                        if (detailBodyPending) {
                          editAfterLoadRef.current = detail.id;
                          return;
                        }
                        if (editing) cancelEdit();
                        else startEdit();
                      }}
                      disabled={writeLocked}
                      aria-pressed={editing}
                      aria-label={t("note.edit")}
                      title={writeLocked ? t("note.editDemoNote") : t("note.edit")}
                      className="stitch-btn h-10 w-10 sm:h-11 sm:w-11 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
                      style={editing ? { backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)" } : { color: "var(--muted)" }}
                    >
                      <Pencil className="size-4" />
                    </button>
                    <button
                      type="button"
                      data-toolbar-primary="share"
                      onClick={() => void openShare()}
                      aria-pressed={detailShareState === "unknown" ? undefined : detailShareState === "public"}
                      aria-label={shareLabel + blogLabel}
                      title={t(detailShareState === "public" ? "share.toolbarOnTitle" : detailShareState === "unknown" ? "share.toolbarUnknownTitle" : "share.button") + blogLabel}
                      data-share-state={detailShareState}
                      className="relative stitch-btn h-10 w-10 sm:h-11 sm:w-11 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)]"
                      style={{ color: detailShareState === "public" ? "var(--success-text)" : "var(--muted)" }}
                    >
                      <Share2 className="size-4" />
                      {detailShareState === "unknown" && (
                        <span aria-hidden="true" className="absolute right-1 top-1 text-[9px] leading-none text-[var(--muted)]">?</span>
                      )}
                    </button>
                    <span aria-hidden="true" className="mx-0.5 hidden h-4 w-px shrink-0 bg-[var(--border)] sm:block" />
                    <button
                      type="button"
                      onClick={() => void setMemoFlag("status")}
                      disabled={writeLocked}
                      aria-pressed={detail.status === "archived"}
                      aria-label={detail.status === "archived" ? t("note.unarchive") : t("note.archive")}
                      title={detail.status === "archived" ? t("note.unarchive") : t("note.archive")}
                      className="stitch-btn h-10 w-10 sm:h-11 sm:w-11 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
                      style={
                        detail.status === "archived"
                          ? { backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)", borderColor: "var(--accent)" }
                          : { color: "var(--muted)" }
                      }
                    >
                      <Archive className="size-4" fill={detail.status === "archived" ? "currentColor" : "none"} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void openHistory()}
                      aria-label={t("history.title")}
                      title={t("history.title")}
                      className="stitch-btn h-10 w-10 sm:h-11 sm:w-11 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--surface-2)]"
                      style={{ color: "var(--muted)" }}
                    >
                      <History className="size-4" />
                    </button>
                    <button
                      type="button"
                      onClick={handleInsight}
                      disabled={writeLocked || insightLoading || detailBodyPending}
                      aria-label={t("note.insightRun")}
                      title={demoMode ? t("note.insightDemoNote") : t("note.insightRun")}
                      className="stitch-btn h-10 w-10 sm:h-11 sm:w-11 justify-center border border-transparent p-0 transition-colors hover:bg-[var(--accent-soft)] disabled:opacity-50 disabled:hover:bg-transparent"
                      style={{ color: "var(--accent-soft-text)" }}
                    >
                      <Sparkles className="size-4" />
                    </button>
                    <span aria-hidden="true" className="mx-0.5 hidden h-4 w-px shrink-0 bg-[var(--border)] sm:block" />
                    <button
                      type="button"
                      onClick={() => setDeleteOpen(true)}
                      disabled={writeLocked}
                      aria-label={t("note.delete")}
                      title={writeLocked ? t("note.deleteDemoNote") : t("note.delete")}
                      className="stitch-btn h-10 w-10 sm:h-11 sm:w-11 justify-center border border-transparent p-0 text-[var(--error-text)] transition-colors hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:text-[var(--muted)] disabled:opacity-45 disabled:hover:bg-transparent"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                </div>

                <div className="mb-3 lg:hidden">
                  <div className="flex gap-2 text-[13px]">
                    {headings.length > 0 && (
                      <button type="button" className="stitch-btn stitch-accent-soft h-11 px-3"
                        aria-expanded={outlineOpen} onClick={() => setOutlineOpen(!outlineOpen)}>
                        {t("note.outline")} {outlineOpen ? "▴" : "▾"}
                      </button>
                    )}
                    <button type="button" className="stitch-btn stitch-accent-soft h-11 px-3"
                      onClick={() => commentsFadeRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
                      {t("comments.title")} ↓
                    </button>
                  </div>
                  {outlineOpen && headings.length > 0 && (
                    <div className="max-h-64 overflow-y-auto">{outline}</div>
                  )}
                </div>

                {detailError === "error" && (
                  // A cached note still reads fine when the revalidation could not reach D1 — say so
                  // quietly instead of pretending the text on screen is the newest one.
                  <div
                    className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-xs"
                    style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)", color: "var(--muted)" }}
                    role="status"
                  >
                    <span>{t("error.loadFailed")}</span>
                    <button
                      type="button"
                      onClick={() => void openDetail(detail.id)}
                      className="stitch-btn h-7 px-2.5 text-[12px]"
                      style={{ backgroundColor: "var(--surface)", color: "var(--text)" }}
                    >
                      {t("common.retry")}
                    </button>
                  </div>
                )}

                {/* Batch 9-D: what the last save had to say about the body itself — a fence that
                    never closes, a table row that lost a cell, a [[link]] no note answers to. The
                    note is saved either way; this is for the writer, and it can be dismissed. */}
                <MarkdownWarnings warnings={detailWarnings} onDismiss={dismissDetailWarnings} t={t} />

                {insightMd && (
                  <div
                    className="mb-5 rounded-xl border p-3.5"
                    style={{
                      backgroundColor: "var(--surface-2)",
                      borderColor: insightVersion !== null && detail.version > insightVersion ? "var(--accent)" : "var(--border)",
                    }}
                  >
                    <div className={`flex items-center justify-between gap-2 ${insightExpanded ? "mb-2" : ""}`}>
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="text-xs font-bold" style={{ color: "var(--accent-soft-text)" }}>
                          ✨ {t("note.insight")}
                          {insightVersion !== null && (
                            <span className="ml-1.5 font-normal" style={{ color: "var(--muted)" }}>
                              v{insightVersion}
                            </span>
                          )}
                        </span>
                        {/* An insight describes the body it was generated from. A later edit does
                            not delete it — the panel says so and offers one press to refresh. */}
                        {insightVersion !== null && detail.version > insightVersion && (
                          <span className="flex items-center gap-1.5 text-[11px]" style={{ color: "var(--muted)" }}>
                            {t("note.insightStale")}
                            <button
                              type="button"
                              onClick={() => void handleInsight()}
                              disabled={writeLocked || insightLoading}
                              className="stitch-btn h-11 px-2 text-[11px] font-semibold disabled:opacity-45"
                              style={{ backgroundColor: "var(--surface)", color: "var(--accent-soft-text)" }}
                            >
                              {insightLoading ? t("common.loadingMore") : t("note.insightRegenerate")}
                            </button>
                          </span>
                        )}
                      </div>
                      <div className="ml-auto flex shrink-0 items-center gap-1">
                        {!writeLocked && onDeleteInsight && (
                          <button
                            type="button"
                            onClick={() => void onDeleteInsight()}
                            disabled={insightLoading}
                            aria-label={t("note.insightDelete")}
                            title={t("note.insightDelete")}
                            className="stitch-btn grid size-11 place-items-center text-[var(--error-text)] hover:bg-white/10 disabled:opacity-40"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setInsightExpanded((v) => !v)}
                          aria-expanded={insightExpanded}
                          aria-label={insightExpanded ? t("note.insightCollapse") : t("note.insightExpand")}
                          title={insightExpanded ? t("note.insightCollapse") : t("note.insightExpand")}
                          className="stitch-btn grid size-11 place-items-center hover:bg-white/10"
                          style={{ color: "var(--muted)" }}
                        >
                          <ChevronDown className={`size-4 transition-transform ${insightExpanded ? "rotate-180" : ""}`} />
                        </button>
                      </div>
                    </div>
                    {insightExpanded && (
                      <>
                        <MarkdownView
                          content={insightMd.replace(/(?:^|\n{1,2})#{2,4}\s*다음\s*액션\s*\n([\s\S]*?)(?=\n#{1,4}\s|\s*$)/g, (full, body: string) => {
                            const lines = body.split("\n").map((l) => l.trim()).filter(Boolean);
                            const emptyRe = /^(?:[-*+]\s*)?(?:적혀 있는 다음 작업이 없습니다\.?|다음 작업이 없습니다\.?|없음\.?|\(없음\)|none\.?|no next actions?\.?|n\/a)$/i;
                            return lines.length === 0 || lines.every((l) => emptyRe.test(l)) ? "" : full;
                          }).trim()}
                          onWikiClick={handleWikiClick}
                          externalImageLabel={t("image.loadExternal")}
                          htmlLabels={HTML_LABELS(t)}
                          codeLabels={CODE_LABELS(t)}
                          {...DIAGRAM_LABELS(t)}
                          {...TABLE_LABELS(t)}
                        />
                        {insightUpdatedAt && (
                          <p className="mt-1 text-[11px]" style={{ color: "var(--muted)" }}>
                            {formatStamp(insightUpdatedAt, locale)}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                )}

                {recovery && (
                  <div role="status" aria-live="polite"
                    className="mb-3 flex flex-col gap-2 rounded-xl border p-3"
                    style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)" }}>
                    <p className="text-[13px] leading-snug">{t(recovery.conflict ? "editRecovery.conflictPrompt" : "editRecovery.restorePrompt")}</p>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button type="button" className="stitch-btn relative h-9 border px-3 text-xs after:absolute after:inset-x-0 after:-inset-y-1 border-[var(--border)] text-[var(--text)]" onClick={() => {
                        clearRecovery();
                        refreshRecovery((v) => v + 1);
                      }}>{t("editRecovery.discard")}</button>
                      <button type="button" className="stitch-btn relative h-9 border px-3 text-xs after:absolute after:inset-x-0 after:-inset-y-1 border-transparent text-[var(--accent-soft-text)]" onClick={startEdit}>
                        {t(recovery.conflict ? "editRecovery.compare" : "editRecovery.restore")}
                      </button>
                    </div>
                  </div>
                )}
                {editing ? (
                  <div
                    className={
                      editorFull
                        ? "fixed inset-0 z-40 flex flex-col gap-3 overflow-y-auto bg-[var(--bg)] p-3 sm:p-4"
                        : "flex flex-col gap-3"
                    }
                  >
                    {editError && (
                      <div
                        role="alert"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed"
                        style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--accent)", color: "var(--fg)" }}
                      >
                        <span className="min-w-0 flex-1">⚠ {editError}</span>
                        <button
                          type="button"
                          onClick={() => void reloadLatestEdit()}
                          className="stitch-btn min-h-11 shrink-0 px-3 text-xs"
                          style={{ backgroundColor: "var(--bg)" }}
                        >
                          {t("note.reloadLatest")}
                        </button>
                      </div>
                    )}
                    {editConflict && (
                      <div
                        role="group"
                        aria-label={t("note.conflictTitle")}
                        className="rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed"
                        style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--accent)" }}
                      >
                        <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
                          <span className="font-bold">{t("note.conflictTitle")}</span>
                        </div>
                        {editConflict.folderMine.trim() !== editConflict.folderTheirs.trim() && (
                          <p className="mb-1.5 text-[12px]" style={{ color: "var(--muted)" }}>
                            {t("note.conflictFolder")}: {t("note.conflictMine")}{" "}
                            <code>{editConflict.folderMine.trim() || "—"}</code> · {t("note.conflictTheirs")}{" "}
                            <code>{editConflict.folderTheirs.trim() || "—"}</code>
                          </p>
                        )}
                        <MergeReview key={detail.id + ":" + detail.version} id={detail.id} token={mergeToken}
                          version={editConflict.baseVersion ?? baseVersion.current} mine={editConflict.draft} latest={editConflict.latest}
                          actor={detail.last_actor} t={t} apply={body => {
                            baseVersion.current = detail.version;
                            setDraftText("edit", body);
                            setEditFolderBase(editConflict.folderTheirs);
                            setEditConflict(null);
                            setEditError(null);
                            setEditorTab("write");
                          }}>
                          {() => <>
                          <div className="mb-1 flex flex-wrap items-center gap-2 text-[12px]" style={{ color: "var(--muted)" }}>
                            <span style={{ color: "var(--error-text)" }}>− {t("note.conflictMine")}</span>
                            <span style={{ color: "var(--success-text)" }}>+ {t("note.conflictTheirs")}</span>
                          </div>
                          <div
                            className="max-h-40 overflow-y-auto rounded-lg border p-2 font-mono text-[12px] leading-relaxed"
                            style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}
                          >
                            {lineDiff(editConflict.draft, editConflict.latest).map((row, idx) => (
                              <div
                                key={idx}
                                className="whitespace-pre-wrap px-1"
                                style={{
                                  backgroundColor:
                                    row.type === "add"
                                      ? "var(--diff-add)"
                                      : row.type === "del"
                                        ? "var(--diff-remove)"
                                        : undefined,
                                  color: row.type === "add" ? "var(--success-text)" : row.type === "del" ? "var(--error-text)" : "var(--muted)",
                                }}
                              >
                                {`${row.type === "add" ? "+ " : row.type === "del" ? "- " : "  "}${row.text}`}
                              </div>
                            ))}
                          </div>
                          <div className="mt-2 flex flex-wrap justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                // Put the user's own words back into the editor; the latest version is
                                // already the base, so the next save is a normal edit on top of it.
                                baseVersion.current = detail.version;
                                setDraftText("edit", editConflict.draft);
                                if (editConflict.folderMine.trim() !== editConflict.folderTheirs.trim()) {
                                  setEditFolder(editConflict.folderMine);
                                  setEditFolderBase(editConflict.folderTheirs);
                                }
                                setEditConflict(null);
                                showToast(t("note.conflictRestored"));
                              }}
                              className="stitch-btn min-h-11 px-3 text-xs text-white"
                              style={{ backgroundColor: "var(--accent)" }}
                            >
                              {t("note.conflictUseMine")}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                // Replace means replace: the editor now holds the winning text.
                                baseVersion.current = detail.version;
                                setDraftText("edit", editConflict.latest);
                                if (editConflict.folderMine.trim() !== editConflict.folderTheirs.trim()) {
                                  setEditFolder(editConflict.folderTheirs);
                                  setEditFolderBase(editConflict.folderTheirs);
                                }
                                setEditConflict(null);
                                setEditError(null);
                              }}
                              className="stitch-btn min-h-11 px-3 text-xs"
                              style={{ backgroundColor: "var(--bg)" }}
                            >
                              {t("note.conflictUseTheirs")}
                            </button>
                          </div>
                          </>}
                        </MergeReview>
                      </div>
                    )}
                    {draftFailed && (
                      <p role="status" className="text-xs text-[var(--muted)]">{t("editRecovery.notSaved")}</p>
                    )}
                    {detailShareState === "public" && (
                      <p role="status" className="rounded-lg bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--accent-soft-text)]">
                        {t("note.publicEditNotice")}
                      </p>
                    )}
                    <div className="flex min-w-0 items-center gap-1.5">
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
                            aria-pressed={editorTab === tab}
                            onClick={() => setEditorTab(tab)}
                            // Same filled pill as the composer: no border inside a bordered box.
                            className="min-h-11 rounded-md px-2 text-[12px] sm:px-3 font-medium transition-colors"
                            style={
                              editorTab === tab
                                ? { backgroundColor: "var(--surface)", color: "var(--accent-soft-text)", boxShadow: "0 1px 2px rgba(0,0,0,0.18)" }
                                : { color: "var(--muted)" }
                            }
                          >
                            {tab === "write" ? t("editor.write") : t("editor.preview")}
                          </button>
                        ))}
                      </div>
                      <input
                        value={editFolder}
                        onChange={(e) => setEditFolder(e.target.value)}
                        placeholder={t("note.folderPlaceholder")}
                        aria-label={t("note.folderPlaceholder")}
                        className="h-11 min-w-0 flex-1 rounded-lg border px-2 text-[12px] outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
                        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
                      />
                      <label
                        className="ml-auto flex shrink-0 cursor-pointer items-center gap-1 text-[12px]"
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
                    </div>
                    <EditBody
                      cleanDraft={!editConflict && editFolder === (detail.folder ?? "") ? detail.content_md : null}
                      persistEdit={persistEdit}
                      t={t}
                      editRef={editRef}
                      editorTab={editorTab}
                      editorFull={editorFull}
                      onPaste={handleEditorPaste}
                      onDrop={handleEditorDrop}
                      onWikiClick={handleWikiClick}
                      setLightbox={setLightbox}
                      replaceImage={replaceImage}
                    />
                    {confirmCancel && (
                      <div role="group" aria-label={t("editRecovery.unsavedTitle")}
                        className="flex flex-wrap items-center gap-2 rounded-xl border p-3 text-sm"
                        style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)" }}>
                        <strong className="grow">{t("editRecovery.unsavedTitle")}</strong>
                        <button type="button" className="stitch-btn min-h-11 px-3" style={{ color: "var(--accent)" }}
                          disabled={editSaving || !!editConflict} onClick={saveEdit}>{t("editRecovery.save")}</button>
                        <button type="button" className="stitch-btn min-h-11 px-3" onClick={() => {
                          if (persistEdit(getDraftText("edit"))) closeEdit();
                          else showToast(t("editRecovery.keepFailed"));
                        }}>{t("editRecovery.keepDraft")}</button>
                        <button type="button" className="stitch-btn min-h-11 px-3" onClick={() => {
                          clearRecovery();
                          setDraftText("edit", detail.content_md, "reset");
                          setEditFolder(detail.folder ?? "");
                          setEditFolderBase(detail.folder ?? "");
                          closeEdit();
                        }}>{t("editRecovery.discard")}</button>
                      </div>
                    )}
                    <div className="flex flex-nowrap items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <MarkdownToolbar
                          t={t}
                          kind="edit"
                          full={editorFull}
                          demoMode={demoMode}
                          blobEnabled={blobEnabled}
                          onToggleFull={() => setEditorFull((v) => !v)}
                          onAction={(action) => runToolbarAction("edit", action)}
                          onPickFile={() => pickEditorFile("edit")}
                        />
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={cancelEdit}
                          className="stitch-btn min-h-11 px-3 text-xs"
                          style={{ backgroundColor: "var(--surface-2)" }}
                        >
                          {t("note.cancel")}
                        </button>
                        <SaveButton
                          t={t}
                          editSaving={editSaving}
                          hasConflict={editConflict !== null}
                          onSave={saveEdit}
                        />
                      </div>
                    </div>
                  </div>
                ) : detailBodyPending || !bodyReady ? (
                  // The note is already open (title, author, folder, version at 0ms); only its text
                  // is on the way — or it has arrived and is about to be drawn in the next task.
                  // Show what the list knew — title and L0 summary — over a quiet skeleton, so
                  // nothing on this screen looks like a "loading page".
                  <div ref={detailContentRef} aria-busy="true" aria-live="polite">
                    <h1 className="mt-1 text-xl font-bold">{detail.title}</h1>
                    {detailPreview?.summary ? (
                      <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed" style={{ color: "var(--muted)" }}>
                        {detailPreview.summary}
                      </p>
                    ) : null}
                    <div className="mt-4 flex flex-col gap-2.5" aria-hidden="true">
                      {[94, 78, 88, 64, 36].map((width, i) => (
                        <div key={i} className="sn2-skeleton h-3 rounded-full" style={{ width: `${width}%` }} />
                      ))}
                    </div>
                  </div>
                ) : (
                  <div ref={detailContentRef}>
                    <MarkdownView
                      content={detail.content_md}
                      tableScope={detail.id}
                      onWikiClick={handleWikiClick}
                      onToggleTask={demoMode ? undefined : toggleTaskAt}
                      onImageClick={(src, alt) => setLightbox({ src, alt })}
                      onFileClick={(url, name) => setDocPreview({ url, name })}
                      taskLabel={t("checklist.toggle")}
                      externalImageLabel={t("image.loadExternal")}
                      mermaidErrorLabel={t("mermaid.error")}
                      htmlLabels={HTML_LABELS(t)}
                      codeLabels={CODE_LABELS(t)}
                      {...DIAGRAM_LABELS(t)}
                      {...TABLE_LABELS(t)}
                    />
                    {readPreviews.length > 0 && (
                      <div
                        data-sn2="read-upload-preview"
                        aria-live="polite"
                        className="mt-3 flex flex-wrap items-center gap-2"
                      >
                        {readPreviews.map((p) => (
                          <div
                            key={p.id}
                            className="relative overflow-hidden rounded-lg border"
                            style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)" }}
                          >
                            <img src={p.url} alt={p.name} className="h-28 max-w-[240px] object-cover" />
                            <span className="absolute bottom-1 left-1 rounded bg-black/65 px-1.5 py-0.5 text-[11px] text-white">
                              {t("attach.uploading")}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <CommentsSection
                  t={t}
                  locale={locale}
                  detailId={detailId}
                  comments={comments}
                  commentsLoading={commentsLoading}
                  commentsError={commentsError}
                  commentsFadeRef={commentsFadeRef}
                  loadComments={loadComments}
                  demoMode={demoMode}
                  commentDraft={commentDraft}
                  setCommentDraft={setCommentDraft}
                  commentReplyTo={commentReplyTo}
                  setCommentReplyTo={setCommentReplyTo}
                  commentBusy={commentBusy}
                  postComment={postComment}
                  attachCommentFiles={attachCommentFiles}
                  commentAttachBusy={commentAttachBusy}
                  commentDropHot={commentDropHot}
                  setCommentDropHot={setCommentDropHot}
                  commentFileRef={commentFileRef}
                  commentImages={commentImages}
                  setCommentImages={setCommentImages}
                  setLightbox={setLightbox}
                  myActor={myActor}
                  isAdmin={isAdmin}
                  updateComment={updateComment}
                  deleteComment={deleteComment}
                />
              </div>

              {/* Desktop Draggable Outline Divider */}
              <div
                onMouseDown={(e) => {
                  e.preventDefault();
                  const startX = e.clientX;
                  const startW = outlineWidth;
                  // The closure captured `outlineWidth` from the render that started the drag; the
                  // saved width must be the one the drag actually reached.
                  let latest = startW;
                  const onMove = (mv: MouseEvent) => {
                    const next = Math.min(420, Math.max(160, startW - (mv.clientX - startX)));
                    latest = next;
                    setOutlineWidth(next);
                  };
                  const onUp = () => {
                    localStorage.setItem("sn2.outlineW", String(latest));
                    window.removeEventListener("mousemove", onMove);
                    window.removeEventListener("mouseup", onUp);
                  };
                  window.addEventListener("mousemove", onMove);
                  window.addEventListener("mouseup", onUp);
                }}
                className="hidden w-2 cursor-col-resize items-center justify-center lg:flex"
              >
                <div className="h-12 w-0.5 rounded-full" style={{ backgroundColor: "var(--border)" }} />
              </div>
              <aside
                className="hidden shrink-0 rounded-2xl border p-4 lg:block"
                style={{ width: outlineWidth, backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
              >
                <div className="mb-2 text-xs font-bold" style={{ color: "var(--muted)" }}>
                  {t("note.outline")}
                </div>
                {headings.length === 0 ? (
                  <div className="text-xs" style={{ color: "var(--muted)" }}>
                    {t("note.noOutline")}
                  </div>
                ) : (
                  outline
                )}
              </aside>
            </div>
  );
}

export function PublicNotePage({ token, t }: { token: string; t: ReturnType<typeof createTranslator> }) {
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [note, setNote] = useState<{ title: string; content_md: string; updated_at: string; tags: string[] } | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`/api/v1/public/pages/${encodeURIComponent(token)}`)
      .then((res) => {
        if (res.status === 404) throw new Error("missing");
        if (!res.ok) throw new Error("failed");
        return res.json();
      })
      .then((data) => {
        if (!alive) return;
        setNote(data);
        setState("ready");
      })
      .catch((err: Error) => {
        if (!alive) return;
        setState(err.message === "missing" ? "missing" : "error");
      });
    return () => {
      alive = false;
    };
  }, [token]);

  return (
    <div className="min-h-dvh w-full" style={{ backgroundColor: "var(--bg)", color: "var(--text)" }}>
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b px-4 py-3" style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}>
        <img src="/logo.png" alt="" width={22} height={22} className="size-5.5 object-contain" />
        <span className="text-[13px] font-sans font-bold tracking-tight">{t("app.title")}</span>
        <span className="ml-auto text-[12px]" style={{ color: "var(--muted)" }}>
          {t("share.publicBadge")}
        </span>
      </header>
      <main className="mx-auto w-full max-w-3xl px-4 py-6">
        {state === "loading" && (
          <p className="text-xs" style={{ color: "var(--muted)" }}>{t("common.loadingMore")}</p>
        )}
        {(state === "missing" || state === "error") && (
          <div className="stitch-card px-4 py-10 text-center text-[13px]" style={{ color: "var(--muted)" }}>
            {state === "missing" ? t("share.notFound") : t("error.loadFailed")}
          </div>
        )}
        {state === "ready" && note && (
          <article className="stitch-card p-5">
            <MarkdownView
              content={note.content_md}
              /* A share page has no id: the body's own hash keys the table shape, the same one the
                 composer preview uses, so a published note keeps what the writer set. */
              externalImageLabel={t("image.loadExternal")}
              mermaidErrorLabel={t("mermaid.error")}
              htmlLabels={HTML_LABELS(t)}
              codeLabels={CODE_LABELS(t)}
              {...DIAGRAM_LABELS(t)}
              {...TABLE_LABELS(t)}
            />
            {note.tags.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-1.5 border-t pt-3 text-[12px]" style={{ borderColor: "var(--border)", color: "var(--muted)" }}>
                {note.tags.map((tag) => (
                  <span key={tag} className="rounded-full border px-2 py-0.5" style={{ borderColor: "var(--border)" }}>
                    {tag}
                  </span>
                ))}
              </div>
            )}
          </article>
        )}
      </main>
    </div>
  );
}
