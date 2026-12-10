import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";
import { checkPublicHttpUrl } from "../http/ssrf.js";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"];
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export function registerImageProxyRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  // This public endpoint intentionally needs no identity; SSRF checks and image-only output
  // constrain it because browsers cannot attach authorization headers to image requests.
  void ctx.deps;
  app.get(`${prefix}/proxy/image`, async (c) => {
    const raw = c.req.query("url");
    if (!raw || raw.length > 2048) return c.text("ERR|invalid_url", 400);
    let current: URL;
    try { current = new URL(raw); } catch { return c.text("ERR|invalid_url", 400); }
    // A malformed or non-http target is a caller mistake (400); a well-formed target that
    // points somewhere private is refused (403). The two answers stay distinct so a client
    // can tell a typo from a policy block.
    const first = checkPublicHttpUrl(raw);
    if (!first.ok) return c.text(first.reason === "bad_url" || first.reason === "bad_scheme" ? "ERR|invalid_url" : "ERR|blocked_target", first.reason === "bad_url" || first.reason === "bad_scheme" ? 400 : 403);
    try {
      let res: Response | undefined;
      for (let hop = 0; hop <= 3; hop += 1) {
        // Workers' fetch sends no cookies by itself; `credentials` is not part of its RequestInit.
        res = await fetch(current, { redirect: "manual", headers: { accept: "image/*", "user-agent": "BraidlogImageProxy/1.0" } });
        const location = res.headers.get("location");
        if (!REDIRECTS.has(res.status) || !location) break;
        if (hop === 3) return c.text("ERR|upstream_failed", 502);
        current = new URL(location, current);
        if (!checkPublicHttpUrl(current.toString()).ok) return c.text("ERR|blocked_target", 403);
      }
      if (!res || !res.ok) return c.text("ERR|upstream_failed", 502);
      const upstreamType = res.headers.get("content-type") ?? "";
      const imageType = upstreamType.split(";", 1)[0]!.trim().toLowerCase();
      if (!IMAGE_TYPES.includes(imageType)) return c.text("ERR|not_an_image", 415);
      const body = await res.arrayBuffer();
      if (body.byteLength > 10 * 1024 * 1024) return c.text("ERR|image_too_large", 413);
      return c.body(body, 200, {
        "Content-Type": imageType,
        "Content-Length": String(body.byteLength),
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
