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
import { CornerDownRight, ImagePlus, MessageSquare, Pencil, Send, Trash2, X } from "lucide-react";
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
  setLightbox: Dispatch<SetStateAction<{ src: string; alt: string } | null>>;
  /** The signed-in actor's raw id (the server compares it with `comment.author`). */
  myActor?: string | null;
  /** An admin (the workspace owner) may edit anyone's comment. */
  isAdmin?: boolean;
  updateComment?: (commentId: string, content: string) => Promise<boolean>;
  deleteComment?: (commentId: string) => Promise<boolean>;
}

/** `↪ @name` shown on a reply: a leading @mention of a flattened reply-to-reply, else the root author. */
function replyTargetName(cm: CommentRow): string {
  const match = /^\s*@([\p{L}\p{N}._-]+)/u.exec(cm.content ?? "");
  return match?.[1] ?? cm.parent_author ?? "";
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

  // One-level threads: top-level comments in their order, each followed by its replies
  // (flattened to the root by the server). A reply whose parent vanished is shown as a root.
  const threadIds = new Set(comments.map((cm) => cm.id));
  const repliesByParent = new Map<string, CommentRow[]>();
  const roots: CommentRow[] = [];
  for (const cm of comments) {
    if (cm.parent_id && threadIds.has(cm.parent_id)) {
      const list = repliesByParent.get(cm.parent_id);
      if (list) list.push(cm);
      else repliesByParent.set(cm.parent_id, [cm]);
    } else {
      roots.push(cm);
    }
  }
  const threads = roots.map((root) => ({ root, replies: repliesByParent.get(root.id) ?? [] }));

  const renderComment = (cm: CommentRow, asReply: boolean) => {
    const kind = actorKind(cm.author, cm.actor_kind);
    const edited = Boolean(cm.updated_at && cm.created_at && cm.updated_at !== cm.created_at);
    return (
      <article
        key={cm.id}
        data-comment-id={cm.id}
        data-comment-reply={asReply ? "1" : "0"}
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
        {cm.parent_id && (
          <div className="mb-1.5 flex items-center">
            <span
              data-comment-reply-badge=""
              className="inline-flex max-w-full items-center gap-1 truncate rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none"
              style={{ borderColor: "var(--accent)", backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)" }}
            >
              <span aria-hidden="true">↪</span>
              <span className="truncate">@{replyTargetName(cm) || "?"}</span>
            </span>
          </div>
        )}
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
                className="stitch-btn h-7 px-2.5 text-[12px] border disabled:opacity-40"
                style={{ color: "var(--error-text)", backgroundColor: "var(--danger-soft)", borderColor: "var(--danger-border)" }}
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
        {!demoMode && setCommentReplyTo && editingId !== cm.id && (
          <div className="mt-1 flex justify-end">
            <button
              type="button"
              data-comment-reply-button={cm.id}
              onClick={() => {
                setCommentReplyTo(cm);
                setEditingId(null);
                setConfirmId(null);
                areaRef.current?.focus();
              }}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] font-medium hover:opacity-80"
              style={{ color: commentReplyTo?.id === cm.id ? "var(--accent-soft-text)" : "var(--muted)" }}
              aria-label={t("comments.reply")}
            >
              <CornerDownRight className="size-3.5" aria-hidden="true" />
              {t("comments.reply")}
            </button>
          </div>
        )}
      </article>
    );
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
                    {threads.map(({ root, replies }) => (
                      <div key={root.id} className="flex flex-col gap-2" data-thread-id={root.id}>
                        {renderComment(root, false)}
                        {replies.length > 0 && (
                          <div
                            data-comment-replies={root.id}
                            className="flex flex-col gap-2"
                            style={{ marginLeft: 18, paddingLeft: 10, borderLeft: "2px solid var(--border)" }}
                          >
                            {replies.map((reply) => renderComment(reply, true))}
                          </div>
                        )}
                      </div>
                    ))}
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
                      {commentReplyTo && (
                        <div
                          data-comment-reply-banner=""
                          className="mb-1.5 flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[12px] leading-tight"
                          style={{ borderColor: "var(--accent)", backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text)" }}
                        >
                          <span className="min-w-0 truncate">
                            {t("comments.replyingTo").replace("{name}", actorName(commentReplyTo.author))}
                          </span>
                          <button
                            type="button"
                            onClick={() => setCommentReplyTo?.(null)}
                            aria-label={t("comments.replyCancel")}
                            title={t("comments.replyCancel")}
                            className="grid size-7 shrink-0 place-items-center rounded-md hover:opacity-80"
                          >
                            <X className="size-4" />
                          </button>
                        </div>
                      )}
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
                          placeholder={commentDropHot ? t("comments.dropHere") : commentReplyTo ? t("comments.replyPlaceholder") : t("comments.placeholder")}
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
