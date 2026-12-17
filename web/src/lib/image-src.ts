/**
 * Where an image in a note actually loads from.
 *
 * A third-party host can answer `200 image/jpeg` and still refuse to be shown on another site:
 * `Cross-Origin-Resource-Policy: same-origin` tells the browser to throw the response away in a
 * cross-origin context, and the tag paints a broken-image icon. muse.ai (where a Muse answer keeps
 * the pictures it made) sends exactly that header with every file, which is why a note's external
 * picture stayed broken even after the reader pressed "load" — the fetch succeeded and the display
 * was discarded.
 *
 * The same-origin Worker proxy (`GET /api/v1/proxy/image?url=…`) already exists for the clip flow:
 * it re-serves the picture from Braidlog's own origin, so CORP no longer applies, the third-party
 * host never learns the reader's address, and the note can be read offline-ish from the cache.
 * Only `https:` targets are proxied; `data:`, `blob:` and same-origin paths stay exactly as they
 * are (the proxy would be a pointless round trip, and a comment's inline photo has no host).
 */

/** The Worker route that re-serves a remote picture from this origin. */
export const IMAGE_PROXY_PATH = "/api/v1/proxy/image";

/** True for an absolute `http(s)` target, which is the only kind worth proxying. */
function isRemoteHttp(raw: string): boolean {
  return /^https?:\/\//i.test(raw);
}

/**
 * The `src` an `<img>` should carry: the original for same-origin and inline images, the proxy for
 * a third-party one.
 *
 * `origin` is explicit so the rule can be tested without a browser; in the app it defaults to
 * `window.location.origin`, and a server render (no `window`) leaves the URL untouched because the
 * published page is already same-origin for its reader.
 */
export function proxiedImageSrc(src: string, origin?: string): string {
  const raw = src.trim();
  if (!raw) return src;
  const base = origin ?? (typeof window === "undefined" ? "" : window.location.origin);
  // A protocol-relative target borrows whatever scheme the page has; it is never same-origin.
  if (raw.startsWith("//")) {
    return `${IMAGE_PROXY_PATH}?url=${encodeURIComponent(`https:${raw}`)}`;
  }
  if (!isRemoteHttp(raw)) return src;
  if (!base) return src;
  try {
    const url = new URL(raw);
    // Already going through this proxy (an older paste wrote one into the note): leave it.
    if (url.pathname === IMAGE_PROXY_PATH) return raw;
    if (url.origin === new URL(base).origin) return raw;
    return `${IMAGE_PROXY_PATH}?url=${encodeURIComponent(url.toString())}`;
  } catch {
    return src;
  }
}
