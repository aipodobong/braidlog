/** Inline pictures may use only these four types; anything else is refused before upload. */
export const INLINE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
/** Same per-file ceiling as the D1 attachment fallback (1.5 MiB). */
export const INLINE_IMAGE_MAX_BYTES = 1_572_864;
export type InlineImageReject = "type" | "size";

/** Prefer the declared MIME, falling back to the extension only for unknown types. */
export function inlineImageMime(file: { type?: string; name?: string } | null | undefined): string {
  if (!file) return "";
  const raw = (file.type ?? "").toLowerCase().split(";")[0].trim();
  if (raw === "image/jpg") return "image/jpeg";
  if ((INLINE_IMAGE_TYPES as readonly string[]).includes(raw)) return raw;
  if (raw && raw !== "application/octet-stream") return "";
  const ext = /\.([a-z0-9]+)$/i.exec(file.name ?? "")?.[1]?.toLowerCase() ?? "";
  const byExt: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
  return byExt[ext] ?? "";
}

/** GIF is never compressed. Other allowed images may still fit after compression. */
export function guardInlineImageFile(file: { type?: string; name?: string; size?: number } | null | undefined, maxBytes = INLINE_IMAGE_MAX_BYTES): InlineImageReject | null {
  if (!file) return "type";
  const mime = inlineImageMime(file);
  if (!mime) return "type";
  const size = Number(file.size ?? 0);
  if (mime === "image/gif" && Number.isFinite(size) && size > maxBytes) return "size";
  return null;
}

/** Check the actual bytes right before POST /api/v1/files. */
export function guardInlineImageBytes(bytes: number, mime: string, maxBytes = INLINE_IMAGE_MAX_BYTES): InlineImageReject | null {
  if (!(INLINE_IMAGE_TYPES as readonly string[]).includes((mime ?? "").toLowerCase())) return "type";
  if (Number.isFinite(bytes) && bytes > maxBytes) return "size";
  return null;
}

export class ImageUploadRejected extends Error {
  reason: InlineImageReject;
  constructor(reason: InlineImageReject) {
    super(`image_upload_${reason}`);
    this.name = "ImageUploadRejected";
    this.reason = reason;
  }
}

export function imageRejectMessageKey(reason: InlineImageReject | null | undefined): "attach.imageTooLarge" | "attach.imageOnly" {
  return reason === "size" ? "attach.imageTooLarge" : "attach.imageOnly";
}
