/**
 * A picked photo becomes a 128 px square data URI, in the browser, before it is sent anywhere.
 *
 * The server accepts at most 150 KiB of raster image (`src/lib/avatar-value.ts`), and a phone
 * photo is 2–5 MB, so the file never travels as it is: it is centre-cropped to a square, drawn
 * at 128×128, and encoded WebP (PNG when the browser cannot encode WebP). Nothing is uploaded to
 * a bucket — an avatar is a few kilobytes, and the data URI renders instantly with no second
 * request.
 */

export const AVATAR_EDGE = 128;
export const AVATAR_MAX_BYTES = 150 * 1024;
export const AVATAR_MAX_INPUT_BYTES = 12 * 1024 * 1024;

/** Rough decoded size of a data URI, used before spending a request on an obvious no. */
export function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return 0;
  const body = dataUrl.slice(comma + 1);
  const padding = body.endsWith("==") ? 2 : body.endsWith("=") ? 1 : 0;
  return Math.floor((body.length * 3) / 4) - padding;
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("avatar_decode_failed"));
    };
    img.src = url;
  });
}

/** Centre-crop to the smaller edge, so a portrait is not squashed into a disc. */
export function squareCrop(width: number, height: number): { sx: number; sy: number; side: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { sx: 0, sy: 0, side: 0 };
  }
  const side = Math.min(width, height);
  return { sx: Math.round((width - side) / 2), sy: Math.round((height - side) / 2), side: Math.round(side) };
}

function drawSquare(img: HTMLImageElement): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_EDGE;
  canvas.height = AVATAR_EDGE;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const { sx, sy, side } = squareCrop(img.naturalWidth || img.width, img.naturalHeight || img.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    if (side > 0) ctx.drawImage(img, sx, sy, side, side, 0, 0, AVATAR_EDGE, AVATAR_EDGE);
  }
  return canvas;
}

/**
 * `file` → `data:image/webp;base64,…` (or PNG) at 128×128, at most 150 KiB.
 * Throws `avatar_too_large` only if even a heavily compressed encode exceeds the ceiling, and
 * `avatar_decode_failed` when the browser cannot read the file.
 */
export async function makeAvatarDataUrl(file: Blob): Promise<string> {
  if (file.size > AVATAR_MAX_INPUT_BYTES) throw new Error("avatar_too_large");
  const img = await loadImage(file);
  const canvas = drawSquare(img);
  for (const [type, quality] of [["image/webp", 0.9], ["image/webp", 0.7], ["image/png", 1]] as const) {
    const dataUrl = canvas.toDataURL(type, quality);
    if (!dataUrl.startsWith(`data:${type}`)) continue; // the browser fell back to PNG
    if (dataUrlBytes(dataUrl) <= AVATAR_MAX_BYTES) return dataUrl;
  }
  throw new Error("avatar_too_large");
}
