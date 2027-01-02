import { useRef, useState } from "react";
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent } from "react";
import { insertBlockText, insertText, isImageOnlyMarkdown, type EditorKind } from "../../lib/editor";
import { wrapHtmlAsSandboxBlock } from "../../lib/html-sandbox-core";
import { ImageUploadRejected, guardInlineImageBytes, guardInlineImageFile, imageRejectMessageKey, inlineImageMime, type InlineImageReject } from "../../lib/image-upload-guard";
import { compressImage, formatBytes } from "../../lib/image-compress";
import { convertHtmlToMarkdown } from "../../lib/clip/html-to-markdown";
import { dropDataImages, escapeRegExp, imagePlaceholder, proxyImageUrl, replacePendingToken, rewriteExternalImagesToProxy, supportsImageSrc } from "../../lib/clip/clip-core";
import { appendMarkdownImages, htmlHasImage, htmlHasProse, imageFilesFromDataTransfer, imageNameFromUrl, imageUrlsFromUriList, isImageFile } from "../../lib/draft-images";
import { clearPendingPreview, registerPendingPreview } from "../../lib/pending-previews";
import { runClipUploads } from "../../lib/clip/upload-queue";
import { fitsCommentContent } from "../../lib/comment-photos";
import { beginDraftGroup, endDraftGroup, getDraftText, setDraftText } from "../../lib/draft-store";
import { getDraftSelectionGlobal, getEditSelectionGlobal, setDraftSelectionGlobal, setEditSelectionGlobal } from "../../lib/edit-selection-bridge";
import { useEditorActions } from "./useEditorActions";
import type { MemoDetail, ReadUploadPreview } from "../../types";

import type { WorkspaceState } from "./useWorkspaceState";

// Unique ids for images that are still uploading (`pending://<id>` placeholders and previews).
let imageJobSeq = 0;
function nextImageJobId(prefix: string): string {
  imageJobSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${imageJobSeq.toString(36)}`;
}

interface Dependencies {
  state: WorkspaceState;
  forgetBootFeed: () => void;
  loadList: (query?: string) => Promise<void>;
}

export function useAttachments({ state, forgetBootFeed, loadList }: Dependencies) {
  const {
    showToast, t, openNoteIdRef, token, commentDraft, commentImages, setCommentImages, keepOriginal,
    demoMode, blobEnabled, cache, detailNowRef, authHeaders, rememberWarnings, setDetail, searchTermRef,
    statusMessage, myRole, draftRef, editRef,
  } = state;

  // Comment attachments (small photos live inline as data URIs — no bucket needed).
  const [commentAttachBusy, setCommentAttachBusy] = useState(false);
  const [commentDropHot, setCommentDropHot] = useState(false);
  // Picker, paste/drop and card replacement can overlap.
  const [uploadCount, setUploadCount] = useState(0);
  const uploading = uploadCount > 0;
  const setUploading = (busy: boolean) => setUploadCount((count) => count + (busy ? 1 : -1));
  // Pictures pasted or dropped on the read view while they compress/upload: the local previews
  // painted at the end of the note until the save lands. Cleared per job when it settles.
  const [readUploadPreviews, setReadUploadPreviews] = useState<ReadUploadPreview[]>([]);
  // Read-view image save queue: one paste/drop at a time, so the second image never races the
  // version the first one just wrote. Each task reads the latest cached detail at its turn.
  const readUploadChainRef = useRef<Promise<void>>(Promise.resolve());
  const readPreviewUrlsRef = useRef<Map<string, string>>(new Map());
  const commentFileRef = useRef<HTMLInputElement | null>(null);
  const toolbarFileRef = useRef<HTMLInputElement>(null);
  const [toolbarTarget, setToolbarTarget] = useState<EditorKind>("draft");
  // --- Comment photos: compress to WebP on the device, then upload to /api/v1/files --------
  const attachCommentFiles = async (files: FileList | File[] | null | undefined) => {
    const list = Array.from(files ?? []);
    const image = list.find((file) => file.type.startsWith("image/"));
    if (!image) {
      if (list.length > 0) showToast(t("comments.imageOnly"));
      return;
    }
    // Compression and upload are slow enough that the reader can move on; the photo belongs in
    // the draft of the note it was attached to, not in whatever comment box is open when it ends.
    const targetNoteId = openNoteIdRef.current;
    setCommentAttachBusy(true);
    try {
      const compressed = await compressImage(image);
      const upload = new File([compressed.blob], compressed.name || image.name, {
        type: compressed.type || image.type || "image/png",
      });
      const form = new FormData();
      form.set("file", upload);
      const res = await fetch("/api/v1/files", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!res.ok) throw new Error(await res.text());
      const uploaded = (await res.json()) as { url: string; content_type: string };
      if (!/^image\//.test(uploaded.content_type)) {
        showToast(t("comments.imageOnly"));
        return;
      }
      if (openNoteIdRef.current !== targetNoteId) return;
      // The photo is a chip beside the text: the textarea never holds a data URI, and the URL
      // still has to fit the comment's byte cap before it is added.
      if (!fitsCommentContent(commentDraft, [...commentImages, uploaded.url])) {
        showToast(t("comments.imageTooLarge"));
        return;
      }
      setCommentImages((images) => [...images, uploaded.url]);
    } catch {
      showToast(t("comments.imageFailed"));
    } finally {
      setCommentAttachBusy(false);
    }
  };

  // --- Image paste / drop with client-side WebP compression -----------------------------
  // One upload helper for every path (editor paste/drop, clipped web pictures, read-view
  // paste/drop): compress once, POST /api/v1/files once, and report whether the bytes shrank.
  const uploadImageBlob = async (
    blob: Blob,
    filename: string,
  ): Promise<{ url: string; content_type: string; compressed: boolean; originalBytes: number; bytes: number }> => {
    let uploadBlob: Blob = blob;
    let uploadName = filename;
    let compressed = false;
    const originalBytes = blob.size;
    let bytes = blob.size;
    const declared = (blob.type || "").toLowerCase();
    const mime = inlineImageMime({ type: declared, name: filename }) || declared;
    if (mime.startsWith("image/")) {
      const result = await compressImage(new File([blob], filename, { type: mime }), { keepOriginal });
      if (result.compressed) {
        uploadBlob = result.blob;
        uploadName = result.name || filename;
        compressed = true;
        bytes = result.bytes;
      }
    }
    const finalType = uploadBlob.type && uploadBlob.type !== "application/octet-stream"
      ? inlineImageMime(uploadBlob) || uploadBlob.type
      : (mime || uploadBlob.type || "image/png");
    const rejected = guardInlineImageBytes(uploadBlob.size, finalType);
    if (rejected) throw new ImageUploadRejected(rejected);
    const form = new FormData();
    form.set("file", new File([uploadBlob], uploadName, { type: finalType }));
    const res = await fetch("/api/v1/files", {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    if (!res.ok) {
      const text = await res.text();
      if (text.includes("ERR|payload_too_large")) throw new ImageUploadRejected("size");
      if (text.includes("ERR|unsupported_media_type")) throw new ImageUploadRejected("type");
      throw new Error(text);
    }
    const uploaded = (await res.json()) as { url: string; content_type: string };
    return { ...uploaded, compressed, originalBytes, bytes };
  };

  /**
   * Replace the picture behind an inline image line (the editor card's 교체 button): one
   * compress + POST /api/v1/files, then the stored URL goes back to the card, which rewrites
   * only that line's target and keeps its caption.
   */
  const uploadEditorImageFile = async (file: File): Promise<string | null> => {
    if (demoMode) {
      showToast(t("attach.disabledDemo"));
      return null;
    }
    if (!blobEnabled) {
      showToast(t("attach.unavailable"));
      return null;
    }
    const reason = guardInlineImageFile(file);
    if (reason) {
      showToast(t(imageRejectMessageKey(reason)));
      return null;
    }
    setUploading(true);
    try {
      const uploaded = await uploadImageBlob(file, file.name || "image.png");
      if (!/^image\//.test(uploaded.content_type)) {
        showToast(t("attach.failed"));
        return null;
      }
      showToast(
        uploaded.compressed
          ? `${t("img.compressed")} · ${formatBytes(uploaded.originalBytes)} → ${formatBytes(uploaded.bytes)} WebP`
          : t("attach.done"),
      );
      return uploaded.url;
    } catch (err) {
      showToast(t(err instanceof ImageUploadRejected ? imageRejectMessageKey(err.reason) : "attach.failed"));
      return null;
    } finally {
      setUploading(false);
    }
  };

  /** Read the caret/selection synchronously, before any await can move it. */
  const captureCaret = (kind: EditorKind): { start: number; end: number } => {
    // A note with inline images is a stack of textareas: the block editor reports the caret in
    // whole-body offsets through the bridge. Without it (plain text) this is the same
    // textarea read as before.
    if (kind === "edit") {
      const bridged = getEditSelectionGlobal();
      if (bridged) return bridged;
    }
    if (kind === "draft") {
      const bridged = getDraftSelectionGlobal();
      if (bridged) return bridged;
    }
    const value = editorValue(kind);
    const el = editorEl(kind);
    return {
      start: el?.selectionStart ?? value.length,
      end: el?.selectionEnd ?? value.length,
    };
  };

  /**
   * Drop `pending://<jobId>` placeholder(s) for the given files at the captured caret and register
   * each local preview, so the strip under the textarea shows the picture in the same tick as the
   * paste — before the WebP pass and the upload have even started. The caret is captured by the
   * caller BEFORE any await (`compressImage`, `fetch`): reading `selectionStart` after an upload
   * put the image at a caret that had already moved.
   */
  const insertPendingEditorImages = (kind: EditorKind, files: File[], caret: { start: number; end: number }): string[] => {
    const jobIds: string[] = [];
    const placeholders: string[] = [];
    for (const file of files) {
      const jobId = nextImageJobId("img");
      jobIds.push(jobId);
      try {
        if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
          registerPendingPreview(jobId, URL.createObjectURL(file));
        }
      } catch {
        // No object URL (or a blocked one): the strip still shows an "업로드 중" tile.
      }
      const alt = (file.name || "image").replace(/[[\]]/g, "");
      placeholders.push(`![${alt}](pending://${jobId})`);
    }
    const value = editorValue(kind);
    // One paragraph per image: a paste at `연결|이` becomes `연결\n\n![…](…)\n\n이`, never inline.
    applyEditorResult(kind, insertBlockText(value, caret.start, caret.end, placeholders.join("\n\n")));
    return jobIds;
  };

  /** Swap one placeholder for its final Markdown without disturbing text typed meanwhile. */
  const settleEditorPendingImage = (kind: EditorKind, jobId: string, replacement: string) => {
    const current = editorValue(kind);
    const next = replacePendingToken(current, jobId, replacement);
    if (next === current) return;
    const bridged = kind === "edit" ? getEditSelectionGlobal() : kind === "draft" ? getDraftSelectionGlobal() : null;
    const el = editorEl(kind);
    const caret = bridged ? bridged.start : el ? el.selectionStart : null;
    const delta = next.length - current.length;
    setDraftText(kind, next);
    if (bridged) {
      requestAnimationFrame(() => {
        const pos = Math.max(0, Math.min(next.length, (caret ?? next.length) + delta));
        if (kind === "edit") setEditSelectionGlobal(pos, pos);
        else setDraftSelectionGlobal(pos, pos);
      });
      return;
    }
    if (!el) return;
    requestAnimationFrame(() => {
      el.focus();
      const pos = Math.max(0, Math.min(next.length, (caret ?? next.length) + delta));
      el.setSelectionRange(pos, pos);
    });
  };

  /**
   * Upload pasted/dropped image files. The caret range is captured synchronously by the event
   * handler before this runs; every placeholder is placed once, at that range, as its own
   * paragraph, and each is then swapped for the uploaded Markdown.
   */
  const uploadImageFiles = async (
    kind: EditorKind,
    files: File[],
    caret: { start: number; end: number },
  ): Promise<boolean> => {
    if (files.length === 0) return false;
    if (demoMode) {
      showToast(t("attach.disabledDemo"));
      return false;
    }
    if (!blobEnabled) {
      showToast(t("attach.unavailable"));
      return false;
    }
    let rejection: InlineImageReject | null = null;
    const accepted = files.filter((file) => {
      const reason = guardInlineImageFile(file);
      if (reason) rejection = reason;
      return !reason;
    });
    if (!accepted.length) {
      showToast(t(imageRejectMessageKey(rejection)));
      return false;
    }
    setUploading(true);
    // One paste is one undo step: the placeholder insert and every upload that settles into
    // Markdown later share a history group (Ctrl+Z removes the picture in one press).
    const group = beginDraftGroup(kind);
    const jobIds = insertPendingEditorImages(kind, accepted, caret);
    let allOk = true;
    let compressedCount = 0;
    let originalBytes = 0;
    let bytes = 0;
    try {
      for (let i = 0; i < accepted.length; i += 1) {
        const file = accepted[i];
        const jobId = jobIds[i];
        const safeName = (file.name || "image").replace(/[[\]]/g, "");
        try {
          const result = await uploadImageBlob(file, file.name || "image.png");
          const markdown = /^image\//.test(result.content_type)
            ? `![${safeName}](${result.url})`
            : `[${safeName}](${result.url})`;
          settleEditorPendingImage(kind, jobId, markdown);
          if (result.compressed) {
            compressedCount += 1;
            originalBytes += result.originalBytes;
            bytes += result.bytes;
          }
        } catch (err) {
          if (err instanceof ImageUploadRejected) rejection = err.reason;
          // A failed upload leaves readable text (the alt/name) rather than a dead pending:// link.
          settleEditorPendingImage(kind, jobId, safeName || "image");
          allOk = false;
        } finally {
          clearPendingPreview(jobId);
        }
      }
      if (rejection) {
        showToast(t(imageRejectMessageKey(rejection)));
      } else if (!allOk) {
        showToast(compressedCount > 0 ? t("attach.partial").replace("{n}", String(accepted.length - compressedCount)) : t("attach.failed"));
      } else if (compressedCount > 0) {
        showToast(`${t("img.compressed")} · ${formatBytes(originalBytes)} → ${formatBytes(bytes)} WebP`);
      } else {
        showToast(t("attach.done"));
      }
      return allOk && !rejection;
    } finally {
      endDraftGroup(kind, group);
      setUploading(false);
    }
  };

  // --- Rich clipboard: a web page or document paste becomes Markdown, not a wall of HTML ---
  const uploadClipBlob = async (blob: Blob, filename: string): Promise<{ url: string; content_type: string }> => {
    const uploaded = await uploadImageBlob(blob, filename);
    return { url: uploaded.url, content_type: uploaded.content_type };
  };

  const insertRichClip = async (
    kind: EditorKind,
    html: string,
    plain: string,
    caret?: { start: number; end: number },
  ): Promise<void> => {
    // Capture the caret BEFORE `convertHtmlToMarkdown` awaits: reading selectionStart afterwards
    // put the clip where the cursor had already drifted to.
    const range = caret ?? captureCaret(kind);
    const insertClipMarkdown = (text: string) => {
      const value = editorValue(kind);
      // An image-only clip (e.g. a picture dragged from another page) becomes its own paragraph;
      // a clip of prose keeps flowing at the caret as before.
      const result = isImageOnlyMarkdown(text)
        ? insertBlockText(value, range.start, range.end, text)
        : insertText(value, range.start, range.end, text);
      applyEditorResult(kind, result);
    };
    let group: string | null = null;
    try {
      const converted = await convertHtmlToMarkdown(html);
      let markdown = converted.markdown || plain;
      if (!markdown.trim()) return;

      if (!blobEnabled) {
        // Without R2 nothing can be stored. Remote pictures stay usable through the Worker image
        // proxy (hotlink/CORS hosts still render), and an inline data URI collapses to its alt
        // text instead of pushing a base64 photo into the note body.
        markdown = rewriteExternalImagesToProxy(dropDataImages(markdown));
        insertClipMarkdown(markdown);
        return;
      }

      // Each remote image becomes a placeholder first, so the text appears immediately and every
      // upload swaps only its own token (the rest of the note is never rewritten).
      const jobs: Array<{ jobId: string; src: string; alt: string }> = [];
      for (const src of converted.imageSources) {
        if (!supportsImageSrc(src) || jobs.length >= 20) continue;
        const altPattern = new RegExp(`!\\[([^\\]\\n]*)\\]\\(${escapeRegExp(src)}\\)`);
        const alt = altPattern.exec(markdown)?.[1] ?? "";
        const jobId = nextImageJobId("clip");
        markdown = markdown.replace(altPattern, () => imagePlaceholder(jobId, alt, jobs.length + 1, converted.imageSources.length));
        // The strip under the editor shows the clipped picture through the same-origin proxy
        // while the bytes are fetched and re-uploaded.
        registerPendingPreview(jobId, /^data:/i.test(src) ? src : proxyImageUrl(src));
        jobs.push({ jobId, src, alt });
      }

      // Placeholder insert + each upload settling share one undo step.
      group = beginDraftGroup(kind);
      insertClipMarkdown(markdown);
      if (jobs.length === 0) {
        showToast(t("attach.done"));
        return;
      }

      const { replacements, failed } = await runClipUploads(jobs, { upload: uploadClipBlob });
      let next = editorValue(kind);
      for (const job of jobs) {
        // A failed upload keeps readable text (the alt) rather than a dead pending:// link.
        next = replacePendingToken(next, job.jobId, replacements.get(job.jobId) ?? job.alt);
        clearPendingPreview(job.jobId);
      }
      applyEditorResult(kind, { text: next, selStart: next.length, selEnd: next.length });
      showToast(failed > 0 ? t("attach.failed") : t("attach.done"));
    } catch {
      showToast(t("attach.failed"));
    } finally {
      if (group !== null) endDraftGroup(kind, group);
    }
  };

  const handleEditorPaste = async (kind: EditorKind, event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    // DataTransfer is emptied once the event loop turns, so every read happens before any await.
    const data = event.clipboardData;
    const html = data?.getData("text/html") ?? "";
    const plain = data?.getData("text/plain") ?? "";
    const uriList = data?.getData("text/uri-list") ?? "";
    // `items` holds a copied screenshot in some browsers, `files` in others: read both (deduped).
    const imageFiles = imageFilesFromDataTransfer(data) as unknown as File[];
    const uriImages = !html.trim() && imageFiles.length === 0 ? imageUrlsFromUriList(uriList) : [];
    if (!html.trim() && imageFiles.length === 0 && uriImages.length === 0) return;
    // The caret is read synchronously NOW; nothing below may read it again after an await.
    const caret = captureCaret(kind);
    event.preventDefault();
    // Chrome/Whale/Edge "Copy image" puts BOTH the bitmap (items/files) and a bare
    // `<img src="…">` HTML fragment on the clipboard. Upload the bitmap: it is the exact picture
    // the reader saw, while the URL may be hotlink-blocked, a foreign blob:, or the original
    // site Google's preview loads from — none of which the proxy can fetch. HTML that carries
    // prose is a real text clip and still goes through the rich-clip conversion.
    if (imageFiles.length > 0 && !htmlHasProse(html)) {
      await uploadImageFiles(kind, imageFiles, caret);
      return;
    }
    if (html.trim()) {
      await insertRichClip(kind, html, plain, caret);
      return;
    }
    if (uriImages.length > 0) {
      await insertRichClip(kind, uriImages.map((src) => `<img src="${src}">`).join(""), plain, caret);
      return;
    }
    await uploadImageFiles(kind, imageFiles, caret);
  };

  const handleEditorDrop = async (kind: EditorKind, event: ReactDragEvent<HTMLTextAreaElement>) => {
    const data = event.dataTransfer;
    const html = data?.getData("text/html") ?? "";
    const plain = data?.getData("text/plain") ?? "";
    const uriList = data?.getData("text/uri-list") ?? "";
    const files = Array.from(data?.files ?? []);
    const htmlFiles = files.filter((file) => file.type === "text/html" || /\.(html?|xhtml)$/i.test(file.name));
    // An image file can arrive through both `files` and the HTML clip; keep one copy of each.
    const imageFiles = imageFilesFromDataTransfer(data).filter((file) => isImageFile(file)) as unknown as File[];
    // A drag from another web page that carries only a URL list (no HTML, no file) still lands.
    const uriImages = htmlFiles.length === 0 && !html.trim() && imageFiles.length === 0 ? imageUrlsFromUriList(uriList) : [];
    if (htmlFiles.length === 0 && !html.trim() && imageFiles.length === 0 && uriImages.length === 0) return;
    // Capture the caret before the first await (reading file.text() used to shift the insertion).
    const caret = captureCaret(kind);
    event.preventDefault();
    if (htmlFiles.length > 0) {
      let pos = caret;
      for (const file of htmlFiles) {
        if (file.size > 512 * 1024) {
          showToast(t("attach.failed"));
          continue;
        }
        try {
          const raw = await file.text();
          const block = wrapHtmlAsSandboxBlock(raw);
          if (!block) continue;
          const value = getDraftText(kind);
          const start = Math.min(pos.start, value.length);
          const end = Math.min(pos.end, value.length);
          const prefix = start > 0 && value[start - 1] !== "\n" ? "\n\n" : "";
          const suffix = end < value.length && value[end] !== "\n" ? "\n\n" : "\n";
          const result = insertText(value, start, end, `${prefix}${block}${suffix}`);
          applyEditorResult(kind, result);
          pos = { start: result.selEnd, end: result.selEnd };
        } catch {
          showToast(t("attach.failed"));
        }
      }
      await uploadImageFiles(kind, imageFiles, pos);
      return;
    }
    // A dragged picture can carry an <img src> fragment too; the bitmap wins over the URL.
    if (imageFiles.length > 0 && !htmlHasProse(html)) {
      await uploadImageFiles(kind, imageFiles, caret);
      return;
    }
    if (html.trim()) {
      await insertRichClip(kind, html, plain, caret);
      return;
    }
    if (uriImages.length > 0) {
      await insertRichClip(kind, uriImages.map((src) => `<img src="${src}">`).join(""), plain, caret);
      return;
    }
    await uploadImageFiles(kind, imageFiles, caret);
  };

  // --- Read view: paste / drop an image straight onto the note (no edit mode needed) -------
  /** Forget the previews for these jobs and release whatever object URLs they held. */
  const clearReadPreviews = (ids: string[]) => {
    if (ids.length === 0) return;
    for (const id of ids) {
      const url = readPreviewUrlsRef.current.get(id);
      if (url === undefined) continue;
      readPreviewUrlsRef.current.delete(id);
      if (url.startsWith("blob:")) {
        try {
          if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
        } catch {
          // Nothing to release.
        }
      }
    }
    const idSet = new Set(ids);
    setReadUploadPreviews((prev) => {
      const next = prev.filter((p) => !idSet.has(p.id));
      return next.length === prev.length ? prev : next;
    });
  };

  /**
   * Append uploaded image Markdown to a note and save it with the existing PUT endpoint
   * (`expected_version` optimistic lock). A 409 re-reads the note once and re-appends, so a
   * paste that raced another writer still lands instead of being dropped.
   */
  const appendImagesToNote = async (
    noteId: string,
    blocks: string[],
  ): Promise<{ ok: boolean; message?: string }> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const live = cache.detailOf(noteId) ?? (detailNowRef.current?.id === noteId ? detailNowRef.current : null);
      if (!live || typeof live.content_md !== "string") return { ok: false, message: t("attach.failed") };
      const nextContent = appendMarkdownImages(live.content_md, blocks);
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(noteId)}`, {
        method: "PUT",
        headers: authHeaders(),
        body: JSON.stringify({ expected_version: live.version, content_md: nextContent }),
      });
      if (res.ok) {
        const saved = (await res.json().catch(() => ({}))) as {
          version?: number;
          title?: string;
          folder?: string;
          pinned?: boolean;
          status?: string;
          updated_at?: string;
          warnings?: unknown;
        };
        rememberWarnings(noteId, saved.warnings);
        const savedDetail: MemoDetail = {
          ...live,
          content_md: nextContent,
          title: saved.title ?? live.title,
          folder: saved.folder ?? live.folder,
          version: typeof saved.version === "number" ? saved.version : live.version,
          pinned: saved.pinned ?? live.pinned,
          status: saved.status ?? live.status,
          updated_at: saved.updated_at ?? new Date().toISOString(),
        };
        cache.setDetail(noteId, savedDetail);
        if (openNoteIdRef.current === noteId) {
          setDetail((cur) => (cur && cur.id === noteId ? { ...cur, ...savedDetail } : cur));
        }
        forgetBootFeed();
        void loadList(searchTermRef.current);
        return { ok: true };
      }
      if (res.status === 409) {
        const fresh = await fetch(`/api/v1/pages/${encodeURIComponent(noteId)}`, { headers: authHeaders() });
        if (!fresh.ok) {
          return {
            ok: false,
            message: fresh.status === 404 ? t("error.noteNotFound") : t("attach.failed"),
          };
        }
        const latest = (await fresh.json()) as MemoDetail;
        cache.setDetail(noteId, latest);
        if (openNoteIdRef.current === noteId) {
          setDetail((cur) => (cur && cur.id === noteId ? latest : cur));
        }
        continue;
      }
      if (res.status === 404) return { ok: false, message: t("error.noteNotFound") };
      return { ok: false, message: statusMessage(res.status) };
    }
    return { ok: false, message: t("note.editConflict") };
  };

  /**
   * Read-view paste or drop: upload the pictures, append them to the note body and save — the
   * picture is on screen from the first tick (a local preview at the end of the note) while the
   * WebP pass and the upload run; the saved Markdown replaces it in the same place.
   */
  const handleReadImageInput = async (
    input: { files?: File[]; html?: string; uriList?: string },
    noteId?: string,
  ): Promise<void> => {
    const targetId = noteId ?? openNoteIdRef.current;
    if (!targetId) return;
    if (demoMode) {
      showToast(t("attach.disabledDemo"));
      return;
    }
    if (myRole === "read") {
      showToast(t("note.editDemoNote"));
      return;
    }
    if (!blobEnabled) {
      showToast(t("attach.unavailable"));
      return;
    }
    const note = cache.detailOf(targetId) ?? (detailNowRef.current?.id === targetId ? detailNowRef.current : null);
    if (!note || typeof note.content_md !== "string") return;

    type ReadJob =
      | { id: string; kind: "file"; file: File }
      | { id: string; kind: "remote"; src: string; name: string };
    const jobs: ReadJob[] = [];
    for (const file of input.files ?? []) {
      if (!isImageFile(file)) continue;
      if (jobs.length >= 20) break;
      jobs.push({ id: nextImageJobId("read"), kind: "file", file });
    }
    if (jobs.length === 0) {
      const html = (input.html ?? "").trim();
      const sources: string[] = [];
      if (html && htmlHasImage(html)) {
        try {
          const converted = await convertHtmlToMarkdown(html);
          for (const src of converted.imageSources) {
            if (src && supportsImageSrc(src) && !sources.includes(src)) sources.push(src);
          }
        } catch {
          // An unreadable HTML payload simply falls through to the URL list (if any).
        }
      }
      if (sources.length === 0) {
        for (const src of imageUrlsFromUriList(input.uriList ?? "")) {
          if (!sources.includes(src)) sources.push(src);
        }
      }
      for (const src of sources.slice(0, 20)) {
        jobs.push({ id: nextImageJobId("read"), kind: "remote", src, name: imageNameFromUrl(src) });
      }
    }
    if (jobs.length === 0) return;

    // Immediate previews: local object URLs for files, the same-origin proxy for web images.
    const previews: ReadUploadPreview[] = [];
    for (const job of jobs) {
      let url = "";
      if (job.kind === "file") {
        try {
          if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
            url = URL.createObjectURL(job.file);
          }
        } catch {
          url = "";
        }
      } else {
        url = /^data:/i.test(job.src) ? job.src : proxyImageUrl(job.src);
      }
      if (!url) continue;
      readPreviewUrlsRef.current.set(job.id, url);
      previews.push({
        id: job.id,
        noteId: targetId,
        url,
        name: job.kind === "file" ? job.file.name || "image" : job.name,
      });
    }
    if (previews.length > 0) setReadUploadPreviews((prev) => [...prev, ...previews]);
    const jobIds = jobs.map((job) => job.id);

    const task = async (): Promise<void> => {
      try {
        const uploadedFiles = new Map<string, string>();
        const uploadedRemote = new Map<string, string>();
        let failed = 0;
        let compressedCount = 0;
        let originalBytes = 0;
        let bytes = 0;
        for (const job of jobs) {
          if (job.kind !== "file") continue;
          try {
            const result = await uploadImageBlob(job.file, job.file.name || "image.png");
            const safeName = (job.file.name || "image").replace(/[[\]]/g, "");
            uploadedFiles.set(
              job.id,
              /^image\//.test(result.content_type) ? `![${safeName}](${result.url})` : `[${safeName}](${result.url})`,
            );
            if (result.compressed) {
              compressedCount += 1;
              originalBytes += result.originalBytes;
              bytes += result.bytes;
            }
          } catch {
            failed += 1;
          }
        }
        const remoteJobs = jobs.filter((job): job is Extract<ReadJob, { kind: "remote" }> => job.kind === "remote");
        if (remoteJobs.length > 0) {
          const { replacements, failed: remoteFailed } = await runClipUploads(
            remoteJobs.map((job) => ({ jobId: job.id, src: job.src, alt: job.name })),
            {
              upload: async (blob, filename) => {
                const result = await uploadImageBlob(blob, filename);
                if (result.compressed) {
                  compressedCount += 1;
                  originalBytes += result.originalBytes;
                  bytes += result.bytes;
                }
                return { url: result.url, content_type: result.content_type };
              },
            },
          );
          failed += remoteFailed;
          for (const job of remoteJobs) {
            const markdown = replacements.get(job.id);
            if (markdown) uploadedRemote.set(job.id, markdown);
          }
        }
        // Keep paste/drop order; a remote target that was not an image is not added as one.
        const blocks: string[] = [];
        for (const job of jobs) {
          const block = job.kind === "file" ? uploadedFiles.get(job.id) : uploadedRemote.get(job.id);
          if (!block) continue;
          if (job.kind === "remote" && !block.startsWith("![")) {
            failed += 1;
            continue;
          }
          blocks.push(block);
        }
        if (blocks.length === 0) {
          showToast(t("attach.failed"));
          return;
        }
        const saved = await appendImagesToNote(targetId, blocks);
        if (!saved.ok) {
          showToast(saved.message ?? t("attach.failed"));
          return;
        }
        if (failed > 0) {
          showToast(t("attach.partial").replace("{n}", String(failed)));
        } else if (compressedCount > 0) {
          showToast(`${t("img.compressed")} · ${formatBytes(originalBytes)} → ${formatBytes(bytes)} WebP`);
        } else {
          showToast(t("attach.done"));
        }
      } catch {
        showToast(t("attach.failed"));
      } finally {
        clearReadPreviews(jobIds);
      }
    };
    // One upload/save at a time, so a second paste reads the version the first one just wrote.
    readUploadChainRef.current = readUploadChainRef.current.then(task, task);
  };

  // --- Markdown toolbar (composer + inline editor) ---
  const { editorValue, editorEl, applyEditorResult, runToolbarAction,
    pickEditorFile, handleEditorFile } = useEditorActions({
    setUploading,
    blobEnabled, demoMode, draftRef, editRef, setToolbarTarget, showToast, t, token,
    toolbarFileRef, toolbarTarget,
  });

  return {
    uploading, commentAttachBusy, commentDropHot, setCommentDropHot, readUploadPreviews,
    handleReadImageInput, commentFileRef, toolbarFileRef, attachCommentFiles, handleEditorPaste,
    handleEditorDrop, runToolbarAction, pickEditorFile, handleEditorFile, uploadEditorImageFile,
  };
}
