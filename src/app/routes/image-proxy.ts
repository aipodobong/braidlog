import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";
import { checkPublicHttpUrl } from "../http/ssrf.js";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"];
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** Uploads are capped at 1.5 MiB per file (the D1 photo fallback limit); don't relay more than that. */
export const IMAGE_PROXY_MAX_BYTES = 1_572_864;

type CappedBody = { bytes: ArrayBuffer; tooLarge: false } | { bytes: null; tooLarge: true };

/** Read a response body up to `max` bytes without buffering a hostile, unbounded stream. */
async function readCapped(res: Response, max: number): Promise<CappedBody> {
  const header = res.headers.get("content-length");
  if (header !== null) {
    const declared = Number(header);
    if (Number.isFinite(declared) && declared > max) return { bytes: null, tooLarge: true };
  }
  const reader = res.body?.getReader();
  if (!reader) {
    const whole = await res.arrayBuffer();
    if (whole.byteLength > max) return { bytes: null, tooLarge: true };
    return { bytes: whole, tooLarge: false };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return { bytes: null, tooLarge: true };
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: out.buffer as ArrayBuffer, tooLarge: false };
}

export function registerImageProxyRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  // This public endpoint intentionally needs no identity; SSRF checks and image-only output
  // constrain it because browsers cannot attach authorization headers to image requests.
  void ctx.deps;
  app.get(`${prefix}/proxy/image`, async (c) => {
    const raw = c.req.query("url");
    if (!raw || raw.length > 2048) return c.text("ERR|invalid_url", 400);
    let current: URL;
    try {
      current = new URL(raw);
    } catch { return c.text("ERR|invalid_url", 400); }
    // A malformed or non-http target is a caller mistake (400); a well-formed target that
    // points somewhere private is refused (403). The two answers stay distinct so a client
    // can tell a typo from a policy block.
    const first = checkPublicHttpUrl(raw);
    if (!first.ok) return c.text(first.reason === "bad_url" || first.reason === "bad_scheme" ? "ERR|invalid_url" : "ERR|blocked_target", first.reason === "bad_url" || first.reason === "bad_scheme" ? 400 : 403);
    // https only: the page itself is https, so plaintext targets were mixed-content anyway and
    // the proxy should not be an arbitrary HTTP fetcher.
    if (current.protocol !== "https:") return c.text("ERR|invalid_url", 400);
    try {
      let res: Response | undefined;
      for (let hop = 0; hop <= 3; hop += 1) {
        // Workers' fetch sends no cookies by itself; `credentials` is not part of its RequestInit.
        res = await fetch(current, { redirect: "manual", headers: { accept: "image/*", "user-agent": "BraidlogImageProxy/1.0" } });
        const location = res.headers.get("location");
        if (!REDIRECTS.has(res.status) || !location) break;
        if (hop === 3) return c.text("ERR|upstream_failed", 502);
        current = new URL(location, current);
        const hopCheck = checkPublicHttpUrl(current.toString());
        if (!hopCheck.ok || current.protocol !== "https:") return c.text("ERR|blocked_target", 403);
      }
      if (!res || !res.ok) return c.text("ERR|upstream_failed", 502);
      const upstreamType = res.headers.get("content-type") ?? "";
      const imageType = upstreamType.split(";", 1)[0]!.trim().toLowerCase();
      if (!IMAGE_TYPES.includes(imageType)) return c.text("ERR|not_an_image", 415);
      const body = await readCapped(res, IMAGE_PROXY_MAX_BYTES);
      if (body.tooLarge) return c.text("ERR|image_too_large", 413);
      return c.body(body.bytes, 200, {
        "Content-Type": imageType,
        "Content-Length": String(body.bytes.byteLength),
        "Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
        "Referrer-Policy": "no-referrer",
      });
    } catch (error: unknown) {
      void error;
      return c.text("ERR|upstream_failed", 502);
    }
  });
}
