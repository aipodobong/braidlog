/**
 * What an actor's picture may be, and what is refused.
 *
 * The column is text and the browser draws it inside an `<img>` or a text node, so the value
 * never becomes markup. That is not enough on its own: a `data:image/svg+xml` payload is a
 * document that can carry script, and a 4 MB base64 string would ride inside every list response.
 * So exactly three shapes are accepted —
 *
 *   1. `emoji:<one or two graphemes>` — a text glyph, drawn as text;
 *   2. `https://…` — an image URL the browser fetches itself (http is refused, and so is a URL
 *      carrying credentials);
 *   3. `data:image/png|jpeg|webp;base64,…` — a raster image, decoded size at most 150 KiB,
 *      whose magic bytes match the declared type.
 *
 * Everything else (`svg`, `html`, `javascript:`, other `data:` types, whitespace, control
 * characters) is `ERR|invalid_avatar`. The helpers are pure so the contract suite runs them
 * under Node, and the web client keeps its own smaller copy of the limit.
 */

/** Decoded bytes allowed inside one data URI. A 128×128 WebP is 3–12 KiB; this is generous. */
export const AVATAR_MAX_BYTES = 150 * 1024;
/** The whole stored string (a 150 KiB payload is ~200 KB of base64 plus the header). */
export const AVATAR_MAX_LENGTH = Math.ceil((AVATAR_MAX_BYTES * 4) / 3) + 64;
/** An https image URL is a link, not a document: 2 KB is far beyond any real avatar URL. */
export const AVATAR_URL_MAX_LENGTH = 2048;
/** `emoji:` payload: a flag is 2 code points, a family ZWJ sequence is worth ~11. */
export const AVATAR_EMOJI_MAX_LENGTH = 32;
/** Actor ids are token-ish: `rina`, `owner-bootstrap`, `demo-visitor`, `리나2`. */
export const AVATAR_ACTOR_MAX_LENGTH = 64;
export const AVATAR_ACTOR_RE = /^[\p{L}\p{N}][\p{L}\p{N}._:@+-]*$/u;

export type AvatarProblem = "invalid_actor" | "invalid_avatar" | "avatar_too_large";

export type AvatarValueCheck =
  | { ok: true; value: string; kind: "emoji" | "url" | "data" }
  | { ok: false; code: AvatarProblem };

/** Trims and vets an actor id, or returns null for something that cannot be a key. */
export function normalizeAvatarActor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const actor = raw.trim();
  if (!actor || actor.length > AVATAR_ACTOR_MAX_LENGTH) return null;
  // `AVATAR_ACTOR_RE` already excludes whitespace, slashes and angle brackets; the control-char
  // test is explicit because `\p{L}` and `\p{N}` say nothing about a terminal escape.
  if (/[\u0000-\u001f\u007f]/.test(actor)) return null;
  if (!AVATAR_ACTOR_RE.test(actor)) return null;
  return actor;
}

/** The first `bytes` bytes of a base64 string, without decoding the whole payload. */
export function base64Head(b64: string, bytes = 12): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const take = Math.min(b64.length, Math.ceil(bytes / 3) * 4);
  const bits: number[] = [];
  for (let i = 0; i < take; i++) {
    const ch = b64[i];
    if (ch === "=") break;
    const value = alphabet.indexOf(ch);
    if (value < 0) return new Uint8Array(0);
    bits.push(value);
  }
  const out = new Uint8Array(bytes);
  let byteIndex = 0;
  for (let i = 0; i + 1 < bits.length && byteIndex < bytes; i += 4) {
    const group = bits.slice(i, i + 4);
    const packed = ((group[0] ?? 0) << 18) | ((group[1] ?? 0) << 12) | ((group[2] ?? 0) << 6) | (group[3] ?? 0);
    if (byteIndex < bytes) out[byteIndex++] = (packed >> 16) & 0xff;
    if (group.length > 2 && byteIndex < bytes) out[byteIndex++] = (packed >> 8) & 0xff;
    if (group.length > 3 && byteIndex < bytes) out[byteIndex++] = packed & 0xff;
  }
  return out.subarray(0, byteIndex);
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const WEBP_RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP_TAG = [0x57, 0x45, 0x42, 0x50];

function startsWith(head: Uint8Array, magic: number[]): boolean {
  if (head.length < magic.length) return false;
  return magic.every((byte, i) => head[i] === byte);
}

/**
 * The declared type must match what the bytes say. A payload labelled `png` that begins with
 * `<svg` (or `<html`) is refused, so a browser that sniffs cannot be talked into a document.
 */
function rasterMatchesType(type: "png" | "jpeg" | "webp", head: Uint8Array): boolean {
  if (type === "png") return startsWith(head, PNG_MAGIC);
  if (type === "jpeg") return startsWith(head, JPEG_MAGIC);
  return startsWith(head, WEBP_RIFF) && startsWith(head.subarray(8), WEBP_TAG);
}

/** Bytes a base64 body decodes to, counting the `=` padding. */
export function base64DecodedBytes(b64: string): number {
  if (!b64) return 0;
  let padding = 0;
  if (b64.endsWith("==")) padding = 2;
  else if (b64.endsWith("=")) padding = 1;
  return Math.floor((b64.length * 3) / 4) - padding;
}

/**
 * `typeof` guard for the accept list above. Returns the value to store, or the reason it is not
 * one of the three shapes this product draws.
 */
export function checkAvatarValue(raw: unknown): AvatarValueCheck {
  if (typeof raw !== "string") return { ok: false, code: "invalid_avatar" };
  const value = raw.trim();
  if (!value) return { ok: false, code: "invalid_avatar" };
  if (value.length > AVATAR_MAX_LENGTH) return { ok: false, code: "avatar_too_large" };
  // A value that spans lines is either a broken paste or an attempt at a header/document.
  if (/[\u0000-\u001f\u007f]/.test(value)) return { ok: false, code: "invalid_avatar" };

  if (value.startsWith("emoji:")) {
    const glyph = value.slice(6).trim();
    if (!glyph || glyph.length > AVATAR_EMOJI_MAX_LENGTH) return { ok: false, code: "invalid_avatar" };
    if (/[<>&"'`]/.test(glyph)) return { ok: false, code: "invalid_avatar" };
    return { ok: true, value: `emoji:${glyph}`, kind: "emoji" };
  }

  if (value.startsWith("data:")) {
    // Only `data:image/(png|jpeg|webp);base64,` — `svg+xml`, `html` and friends are documents.
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match) return { ok: false, code: "invalid_avatar" };
    const [, type, payload] = match as unknown as [string, "png" | "jpeg" | "webp", string];
    if (base64DecodedBytes(payload) > AVATAR_MAX_BYTES) return { ok: false, code: "avatar_too_large" };
    if (!rasterMatchesType(type, base64Head(payload))) return { ok: false, code: "invalid_avatar" };
    return { ok: true, value, kind: "data" };
  }

  if (value.startsWith("https://")) {
    if (value.length > AVATAR_URL_MAX_LENGTH) return { ok: false, code: "invalid_avatar" };
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return { ok: false, code: "invalid_avatar" };
    }
    if (url.protocol !== "https:") return { ok: false, code: "invalid_avatar" };
    if (url.username || url.password) return { ok: false, code: "invalid_avatar" };
    if (!url.hostname.includes(".")) return { ok: false, code: "invalid_avatar" };
    return { ok: true, value, kind: "url" };
  }

  return { ok: false, code: "invalid_avatar" };
}
