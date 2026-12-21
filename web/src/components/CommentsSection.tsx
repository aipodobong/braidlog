/**
 * The discussion under a note: the comment list (photos live inline as data URIs, so prose and
 * pictures keep their order) and the input row with its camera button, drag-and-drop target and
 * the fade-in that only runs when the list lands late.
 *
 * A comment is written in the same Markdown as a note, so it is read with the same renderer:
 * tables scroll instead of widening the card, fenced code keeps its own block, and inline
 * emphasis is emphasis. The author can edit or delete their own words (an admin can edit anyone's)
 * — the server is the authority, this is only where the buttons are.
 */

import { useEffect, useRef, useState } from "react";
import type { ClipboardEvent as ReactClipboardEvent, Dispatch, RefObject, SetStateAction } from "react";
import { ImagePlus, MessageSquare, Pencil, Send, Trash2 } from "lucide-react";
import type { createTranslator, Locale } from "../i18n";
import { actorKind, actorName } from "../lib/actor";
import { formatStamp } from "../lib/note-utils";
import { animateFade } from "../lib/motion";
import { MarkdownView } from "../lib/markdown";
import { Avatar } from "./Avatar";
import type { CommentRow } from "../types";

export interface CommentsSectionProps {
  t: ReturnType<typeof createTranslator>;
  locale: Locale;
  detailId: string | null;
  comments: CommentRow[];
  commentsLoading: boolean;
  commentsError: boolean;
  commentsFadeRef: RefObject<HTMLDivElement>;
  loadComments: (memoId: string) => void;
  demoMode: boolean;
  commentDraft: string;
  setCommentDraft: Dispatch<SetStateAction<string>>;
  commentBusy: boolean;
  postComment: () => void;
  attachCommentFiles: (files: FileList | File[] | null | undefined) => void;
  commentAttachBusy: boolean;
  commentDropHot: boolean;
  setCommentDropHot: Dispatch<SetStateAction<boolean>>;
  commentFileRef: RefObject<HTMLInputElement>;
  commentImages: string[];
  setCommentImages: Dispatch<SetStateAction<string[]>>;
  setLightbox: Dispatch<SetStateAction<{ src: string; alt: string } | null>>;
  /** The signed-in actor's raw id (the server compares it with `comment.author`). */
  myActor?: string | null;
  /** An admin (the workspace owner) may edit anyone's comment. */
  isAdmin?: boolean;
  updateComment?: (commentId: string, content: string) => Promise<boolean>;
  deleteComment?: (commentId: string) => Promise<boolean>;
}

export function CommentsSection({
  t,
  locale,
  detailId,
  comments,
  commentsLoading,
  commentsError,
  commentsFadeRef,
  loadComments,
  demoMode,
  commentDraft,
  setCommentDraft,
  commentBusy,
  postComment,
  attachCommentFiles,
  commentAttachBusy,
  commentDropHot,
  setCommentDropHot,
  commentFileRef,
  commentImages,
  setCommentImages,
  setLightbox,
  myActor,
  isAdmin,
  updateComment,
  deleteComment,
}: CommentsSectionProps) {
  // One input bar: the textarea starts at a single line and grows with the writing, the way a
  // chat field does, instead of showing a fixed three-row box next to two round buttons.
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(24, el.scrollHeight))}px`;
  }, [commentDraft]);

  // Inline edit and the delete confirmation are card-local: a discussion of forty comments must
  // not open a modal over the note to change one line.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const editRef = useRef<HTMLDivElement | null>(null);
  const confirmRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (editingId) animateFade(editRef.current, 150);
  }, [editingId]);
  useEffect(() => {
    if (confirmId) animateFade(confirmRef.current, 150);
  }, [confirmId]);
  // A note change (or a list reload) ends an edit that belonged to another discussion.
  useEffect(() => {
    setEditingId(null);
    setConfirmId(null);
    setEditDraft("");
  }, [detailId]);

  const canTouch = (cm: CommentRow) => !demoMode && (Boolean(isAdmin) || (myActor != null && myActor === cm.author));

  /**
   * Ctrl+V in the comment box: a copied picture becomes the same chip the camera button makes.
   *
   * A comment has no attachment store behind it — its photos live inside the comment text as
   * `data:` URIs — so the paste never touches `/api/v1/files` (which is 501 while R2 is off) and
   * works on this deployment. Reading `clipboardData` happens before anything is awaited, because
   * the DataTransfer is emptied once the event loop turns.
   */
  const pasteIntoComment = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    if (demoMode || commentAttachBusy) return;
    const data = event.clipboardData;
    if (!data) return;
    const pasted: File[] = [];
    const items: DataTransferItem[] = Array.from(data.items ?? []);
    for (const item of items) {
      if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file) pasted.push(file);
    }
    // Some browsers list the picture only under `files`; a text paste must keep its default.
    const files: File[] = Array.from(data.files ?? []);
    for (const file of files) {
      if (file.type.startsWith("image/") && !pasted.includes(file)) pasted.push(file);
    }
    if (pasted.length === 0) return;
    event.preventDefault();
    for (const file of pasted) void attachCommentFiles([file]);
  };

  const saveEdit = async (commentId: string) => {
    if (!updateComment || editBusy || !editDraft.trim()) return;
    setEditBusy(true);
    const ok = await updateComment(commentId, editDraft);
    setEditBusy(false);
    if (ok) {
      setEditingId(null);
      setEditDraft("");
    }
  };

  const confirmDelete = async (commentId: string) => {
    if (!deleteComment || deleteBusy) return;
    setDeleteBusy(true);
    const ok = await deleteComment(commentId);
    setDeleteBusy(false);
    if (ok) setConfirmId(null);
  };

  return (
                <section
                  id="comments"
                  tabIndex={-1}
                  className="mt-6 border-t pt-4 outline-none"
                  style={{ borderColor: "var(--border)" }}
                >
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-bold" style={{ color: "var(--muted)" }}>
                    <MessageSquare className="size-3.5" />
                    {t("comments.title")} · {commentsLoading && comments.length === 0 ? "…" : comments.length}
                  </div>
                  <div ref={commentsFadeRef} className="flex flex-col gap-2" aria-busy={commentsLoading}>
                    {commentsError && (
                      <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--muted)" }}>
                        <span>{t("error.loadFailed")}</span>
                        <button
                          type="button"
                          onClick={() => {
                            if (detailId) void loadComments(detailId);
                          }}
                          className="stitch-btn h-7 px-2.5 text-[12px]"
                          style={{ backgroundColor: "var(--surface-2)" }}
                        >
                          {t("common.retry")}
                        </button>
                      </div>
                    )}
                    {!commentsLoading && !commentsError && comments.length === 0 && (
                      <span className="text-xs" style={{ color: "var(--muted)" }}>
                        {t("comments.empty")}
                      </span>
                    )}
                    {comments.map((cm) => {
                      const kind = actorKind(cm.author, cm.actor_kind);
                      const edited = Boolean(cm.updated_at && cm.created_at && cm.updated_at !== cm.created_at);
                      return (
                      <article
                        key={cm.id}
                        // No per-item entrance: one card that slides in after the one above it is
                        // the "드드둑" cascade. The list as a whole arrives once, or not at all.
                        className="rounded-xl border p-2.5"
                        style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)" }}
                      >
                        <div
                          className="mb-1 flex items-center justify-between gap-2 text-[12px]"
                          style={{ color: "var(--muted)" }}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <Avatar name={cm.author} kind={kind} size={18} />
                            <span className="truncate">{actorName(cm.author)}</span>
                          </span>
                          <span className="flex shrink-0 items-center gap-1">
                            <time className="stitch-tabular" dateTime={cm.created_at}>
                              {formatStamp(cm.created_at, locale)}
                            </time>
                            {edited && <span className="text-[11px] opacity-80">· {t("comments.editedMark")}</span>}
                            {canTouch(cm) && editingId !== cm.id && confirmId !== cm.id && (
                              <span className="ml-0.5 flex items-center">
                                <button
                                  type="button"
                                  aria-label={t("comments.edit")}
                                  title={t("comments.edit")}
                                  onClick={() => {
                                    setConfirmId(null);
                                    setEditingId(cm.id);
                                    setEditDraft(cm.content);
                                  }}
                                  className="grid size-7 place-items-center rounded-md hover:opacity-70"
                                >
                                  <Pencil className="size-3.5" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={t("comments.delete")}
                                  title={t("comments.delete")}
                                  onClick={() => {
                                    setEditingId(null);
                                    setConfirmId(cm.id);
                                  }}
                                  className="grid size-7 place-items-center rounded-md hover:opacity-70"
                                  style={{ color: "var(--error-text)" }}
                                >
                                  <Trash2 className="size-3.5" />
                                </button>
                              </span>
                            )}
                          </span>
                        </div>
                        {editingId === cm.id ? (
                          <div ref={editRef}>
                            <textarea
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              aria-label={t("comments.edit")}
                              rows={2}
                              className="w-full resize-y rounded-lg bg-transparent p-1 text-[13px] leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                              style={{ border: "1px solid var(--border)" }}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                  setEditingId(null);
                                  setEditDraft("");
                                }
                                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void saveEdit(cm.id);
                              }}
                            />
                            <div className="mt-1.5 flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(null);
                                  setEditDraft("");
                                }}
                                className="stitch-btn h-7 px-2.5 text-[12px]"
                                style={{ backgroundColor: "var(--bg)" }}
                              >
                                {t("common.cancel")}
                              </button>
                              <button
                                type="button"
                                disabled={editBusy || !editDraft.trim()}
                                onClick={() => void saveEdit(cm.id)}
                                className="stitch-btn h-7 px-2.5 text-[12px] text-white disabled:opacity-40"
                                style={{ backgroundColor: "var(--accent)" }}
                              >
                                {t("comments.save")}
                              </button>
                            </div>
                          </div>
                        ) : confirmId === cm.id ? (
                          <div ref={confirmRef} className="rounded-lg p-1.5" style={{ backgroundColor: "var(--bg)" }}>
                            <p className="mb-1.5 text-[12.5px]">{t("comments.deleteConfirm")}</p>
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setConfirmId(null)}
                                className="stitch-btn h-7 px-2.5 text-[12px]"
                                style={{ backgroundColor: "var(--surface-2)" }}
                              >
                                {t("common.cancel")}
                              </button>
                              <button
                                type="button"
                                disabled={deleteBusy}
                                onClick={() => void confirmDelete(cm.id)}
                                className="stitch-btn h-7 px-2.5 text-[12px] text-white disabled:opacity-40"
                                style={{ backgroundColor: "var(--error-text)" }}
                              >
                                {t("comments.delete")}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="comment-md">
                            {/* Images are `data:` URIs inside the comment text: the same renderer as a
                                note body, with only that one exception, keeps prose/photo order and
                                the lightbox the reader already knows. */}
                            <MarkdownView
                              content={cm.content}
                              compact
                              allowInlineDataImages
                              onImageClick={(src, alt) => setLightbox({ src, alt })}
                              externalImageLabel={t("comments.loadImage")}
                              codeLabels={{ copy: t("code.copy"), copied: t("code.copied"), failed: t("code.copyFailed") }}
                            />
                          </div>
                        )}
                      </article>
                      );
                    })}
                  </div>
                  {demoMode ? (
                    <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>
                      {t("comments.demoDisabled")}
                    </p>
                  ) : (
                    <div
                      className={`mt-2 rounded-2xl border p-1.5 transition-colors ${
                        commentDropHot ? "ring-1 ring-[var(--accent)]" : ""
                      }`}
                      style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
                      onDragOver={(e) => {
                        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
                        e.preventDefault();
                        setCommentDropHot(true);
                      }}
                      onDragLeave={() => setCommentDropHot(false)}
                      onDrop={(e) => {
                        if (!e.dataTransfer.files.length) return;
                        e.preventDefault();
                        setCommentDropHot(false);
                        void attachCommentFiles(e.dataTransfer.files);
                      }}
                    >
                      <input
                        ref={commentFileRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          void attachCommentFiles(e.target.files);
                          e.currentTarget.value = "";
                        }}
                      />
                      {commentImages.length > 0 && (
                        <div className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1 pt-0.5" aria-label={t("comments.attached")}>
                          {commentImages.map((src, idx) => (
                            <span
                              key={idx}
                              className="relative inline-flex items-center gap-1 rounded-lg border p-1 pr-7"
                              style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)" }}
                            >
                              <img src={src} alt="" className="size-9 rounded object-cover" />
                              <span className="text-[12px]" style={{ color: "var(--muted)" }}>
                                {t("comments.attached")}
                              </span>
                              <button
                                type="button"
                                aria-label={t("comments.removePhoto")}
                                onClick={() => setCommentImages((images) => images.filter((_, i) => i !== idx))}
                                className="absolute right-0 top-0 grid size-7 place-items-center rounded-md hover:opacity-80"
                                style={{ color: "var(--muted)" }}
                              >
                                ✕
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="flex items-end gap-1">
                        <button
                          type="button"
                          onClick={() => commentFileRef.current?.click()}
                          disabled={commentAttachBusy}
                          aria-label={t("comments.attach")}
                          title={t("comments.attach")}
                          className="stitch-btn h-9 w-9 shrink-0 justify-center rounded-full disabled:opacity-40"
                          style={{ backgroundColor: "var(--surface-2)", color: "var(--muted)" }}
                        >
                          {commentAttachBusy ? <span className="text-[12px]">…</span> : <ImagePlus className="size-4" />}
                        </button>
                        <textarea
                          ref={areaRef}
                          rows={1}
                          value={commentDraft}
                          onChange={(e) => setCommentDraft(e.target.value)}
                          onPaste={pasteIntoComment}
                          placeholder={commentDropHot ? t("comments.dropHere") : t("comments.placeholder")}
                          aria-label={t("comments.placeholder")}
                          className="min-h-9 min-w-0 flex-1 resize-none rounded-xl bg-transparent px-1.5 py-2 text-[13px] leading-relaxed outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        />
                        <button
                          type="button"
                          disabled={commentBusy || (!commentDraft.trim() && commentImages.length === 0)}
                          onClick={() => void postComment()}
                          aria-label={t("comments.send")}
                          title={t("comments.send")}
                          className="stitch-btn h-9 w-9 shrink-0 justify-center rounded-full text-white disabled:opacity-40"
                          style={{ backgroundColor: "var(--accent)" }}
                        >
                          <Send className="size-4" />
                        </button>
                      </div>
                    </div>
                  )}
                </section>
  );
}
