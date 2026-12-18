/**
 * Client-side image compression for note attachments.
 *
 * A phone screenshot or camera photo is often 2–5 MB, which is slow to upload and would not
 * fit the D1 photo fallback (1.5 MiB per file). Before an image is uploaded it is resized so
 * its longest edge is at most `MAX_EDGE` (1600px) and re-encoded as WebP at `QUALITY` (0.82),
 * which usually lands at 100–400 KB. A large photo that is still heavy after the first pass is
 * retried at a smaller edge and quality so it fits under the server's cap. Images at or under
 * 300 KB, GIF/SVG (animated/vector), AVIF and non-images are left untouched. The decision
 * helpers live in `image-compress-core.ts` so they can be tested under Node without a canvas.
 */

import { compressedName, fitDimensions, MAX_EDGE, QUALITY, shouldCompressImage } from "./image-compress-core";

export { compressedName, fitDimensions, formatBytes, MAX_EDGE, QUALITY, shouldCompressImage } from "./image-compress-core";

export interface CompressOptions {
  maxEdge?: number;
  quality?: number;
  /** User override: upload the original bytes even when compression would help. */
  keepOriginal?: boolean;
}

export interface CompressResult {
  blob: Blob;
  /** True when the returned blob is a re-encoded WebP, false when the original is returned. */
  compressed: boolean;
  originalBytes: number;
  bytes: number;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  name: string;
  type: string;
}

/** After this size, try a smaller edge/quality so the upload stays comfortably under 1.5 MB. */
const SOFT_CAP_BYTES = 900 * 1024;

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("image_decode_failed"));
    };
    img.src = url;
  });
}

function canvasToWebp(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== "function") {
      resolve(null);
      return;
    }
    canvas.toBlob((blob) => resolve(blob), "image/webp", quality);
  });
}

async function encodeWebp(
  img: HTMLImageElement,
  maxEdge: number,
  quality: number,
): Promise<{ blob: Blob; width: number; height: number } | null> {
  const target = fitDimensions(img.naturalWidth || img.width, img.naturalHeight || img.height, maxEdge);
  if (!target.width || !target.height) return null;
  const canvas = document.createElement("canvas");
  canvas.width = target.width;
  canvas.height = target.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, target.width, target.height);
  const blob = await canvasToWebp(canvas, quality);
  return blob ? { blob, width: target.width, height: target.height } : null;
}

/**
 * Compress an image file for upload. Anything that cannot be decoded (or whose browser lacks
 * WebP encoding) comes back as the original blob with `compressed: false`, so a failed
 * optimisation never blocks the attachment.
 */
export async function compressImage(file: File, options: CompressOptions = {}): Promise<CompressResult> {
  const maxEdge = options.maxEdge ?? MAX_EDGE;
  const quality = options.quality ?? QUALITY;
  const fallback = (): CompressResult => ({
    blob: file,
    compressed: false,
    originalBytes: file.size,
    bytes: file.size,
    width: 0,
    height: 0,
    originalWidth: 0,
    originalHeight: 0,
    name: file.name,
    type: file.type,
  });
  if (!shouldCompressImage(file, options.keepOriginal)) return fallback();
  try {
    const img = await loadImage(file);
    // First pass at the requested edge/quality; a still-heavy result gets one or two
    // smaller retries, so a phone photo always fits the server's per-file cap.
    const attempts: Array<{ maxEdge: number; quality: number }> = [{ maxEdge, quality }];
    if (maxEdge > 1280) attempts.push({ maxEdge: 1280, quality: Math.min(quality, 0.72) });
    if (maxEdge > 1024) attempts.push({ maxEdge: 1024, quality: Math.min(quality, 0.65) });
    let best: { blob: Blob; width: number; height: number } | null = null;
    for (const attempt of attempts) {
      const encoded = await encodeWebp(img, attempt.maxEdge, attempt.quality);
      if (!encoded) break;
      if (!best || encoded.blob.size < best.blob.size) best = encoded;
      if (best.blob.size <= SOFT_CAP_BYTES) break;
    }
    // A WebP that is not actually smaller keeps the original (and its exact quality).
    if (!best || best.blob.size >= file.size) return fallback();
    return {
      blob: best.blob,
      compressed: true,
      originalBytes: file.size,
      bytes: best.blob.size,
      width: best.width,
      height: best.height,
      originalWidth: img.naturalWidth || img.width,
      originalHeight: img.naturalHeight || img.height,
      name: compressedName(file.name),
      type: "image/webp",
    };
  } catch {
    return fallback();
  }
}
