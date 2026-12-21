/**
 * Thumbnails of the pictures in an editor draft, directly under the textarea.
 *
 * A textarea can only show `![name](…)`, so a pasted or dropped picture used to stay invisible
 * until 저장 or the preview tab. This strip subscribes to the same draft store as the textarea and
 * paints every image the draft references the moment it lands; an upload that is still compressing
 * or on the wire shows its local preview (or a skeleton) with an "업로드 중" label, so Ctrl+V never
 * feels like it did nothing.
 */

import { useMemo } from "react";
import type { createTranslator } from "../i18n";
import type { EditorKind } from "../lib/editor";
import { useDraftText } from "../lib/draft-store";
import { extractDraftImages } from "../lib/draft-images";
import { usePendingPreviews } from "../lib/use-pending-previews";

export interface DraftImageStripProps {
  t: ReturnType<typeof createTranslator>;
  kind: EditorKind;
  /** Opens the lightbox for a same-origin attachment; omit to render the thumbnails inert. */
  onImageClick?: (src: string, alt: string) => void;
  className?: string;
}

export function DraftImageStrip({ t, kind, onImageClick, className = "" }: DraftImageStripProps) {
  const [draft] = useDraftText(kind);
  const pending = usePendingPreviews();
  const images = useMemo(() => extractDraftImages(draft), [draft]);
  if (images.length === 0) return null;
  return (
    <div
      data-sn2="draft-image-strip"
      aria-label={t("image.preview")}
      className={`flex flex-wrap items-center gap-1.5 ${className}`}
    >
      {images.map((img) => {
        if (img.kind === "pending") {
          const preview = img.pendingId ? pending[img.pendingId] : undefined;
          return (
            <div
              key={img.key}
              data-state="uploading"
              role="status"
              aria-busy="true"
              className="relative grid h-16 w-16 place-items-center overflow-hidden rounded-lg border"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)" }}
            >
              {preview ? (
                <img src={preview} alt={img.alt} className="size-full object-cover opacity-70" />
              ) : (
                <span className="sn2-skeleton size-full" aria-hidden="true" />
              )}
              <span className="absolute inset-x-0 bottom-0 truncate bg-black/65 px-1 py-0.5 text-center text-[10px] leading-tight text-white">
                {t("attach.uploading")}
              </span>
            </div>
          );
        }
        if (img.kind === "external") {
          // A third-party picture waits for a click in the note body (#18); the strip does not
          // fetch it either — it only says there is one.
          return (
            <span
              key={img.key}
              title={img.src}
              className="inline-flex max-w-[220px] items-center gap-1 rounded-lg border border-dashed px-2 py-1 text-[11px]"
              style={{ borderColor: "var(--border)", color: "var(--muted)", backgroundColor: "var(--surface-2)" }}
            >
              <span aria-hidden="true">🖼</span>
              <span className="min-w-0 truncate">{img.alt || t("image.loadExternal")}</span>
            </span>
          );
        }
        return (
          <button
            key={img.key}
            type="button"
            onClick={() => onImageClick?.(img.src, img.alt)}
            title={img.alt || t("image.preview")}
            aria-label={img.alt || t("image.preview")}
            className={`relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border ${
              onImageClick ? "cursor-zoom-in" : "cursor-default"
            }`}
            style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)" }}
          >
            <img src={img.src} alt={img.alt} loading="lazy" className="size-full object-cover" />
          </button>
        );
      })}
    </div>
  );
}
