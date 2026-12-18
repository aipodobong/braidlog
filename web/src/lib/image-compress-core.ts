/**
 * Pure helpers behind the attachment image compressor (no DOM access, so the contract
 * tests can import them under Node). `image-compress.ts` adds the canvas work.
 */

/** Longest edge after resizing — a phone photo lands around 100–400 KB as WebP. */
export const MAX_EDGE = 1600;
export const QUALITY = 0.82;
/** At or under this size a WebP/PNG/JPEG is already small enough to keep as-is. */
export const SKIP_UNDER_BYTES = 300 * 1024;
/** Animations and vectors do not survive a canvas round trip. */
const NEVER_COMPRESS = new Set(["image/gif", "image/svg+xml"]);
/** Already an efficient still format; a canvas re-encode only costs quality. */
const ALREADY_EFFICIENT = new Set(["image/avif"]);

/** Only photos/screenshots over the skip threshold, never animations/vectors or non-images. */
export function shouldCompressImage(file: { type?: string; size?: number }, keepOriginal = false): boolean {
  if (keepOriginal) return false;
  const type = (file.type ?? "").toLowerCase();
  if (!type.startsWith("image/")) return false;
  if (NEVER_COMPRESS.has(type) || ALREADY_EFFICIENT.has(type)) return false;
  const size = Number(file.size ?? 0);
  if (!Number.isFinite(size) || size <= SKIP_UNDER_BYTES) return false;
  return true;
}

/** Scale `width × height` so the longest edge is at most `maxEdge` (never upscales). */
export function fitDimensions(width: number, height: number, maxEdge = MAX_EDGE): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 0, height: 0 };
  }
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width: Math.round(width), height: Math.round(height) };
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Human byte size: `844 B`, `140 KB`, `2.4 MB`. */
export function formatBytes(bytes: number): string {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) {
    const kb = n / 1024;
    return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KB`;
  }
  const mb = n / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

/** `photo.png` -> `photo.webp` (the extension the browser will actually see). */
export function compressedName(name: string): string {
  const base = (name || "image").split(/[\\/]/).pop() ?? "image";
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return `${stem || "image"}.webp`;
}
