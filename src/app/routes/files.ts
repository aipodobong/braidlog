// Attachment upload, download and deletion.
import { MAX_UPLOAD_BYTES, SAFE_KEY, INLINE_MIME, MULTIPART_OVERHEAD_BYTES } from "../constants.js";
import { readFormDataCapped } from "../http/body.js";
import { safeFilename, mimeFromKey } from "../http/keys.js";
import { BlobLimitError } from "../../storage/blob-adapter.js";
import { matchesEtag } from "./events.js";
import { fileAccess, fileReferences, fileCookieToken } from "../files/access.js";
import { folderAllowed } from "../notes/guardrails.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

export function registerFileRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate } = ctx;

    // 3b. Attachments: upload (write token) & serve according to note visibility.
    app.post(`${prefix}/files`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const blob = deps.blob;
      if (!blob) return c.text("ERR|blob_not_configured", 501);
      // R2 keeps the 10 MB ceiling; the D1 photo fallback sets its own (1.5 MiB) ceiling.
      const maxFileBytes = blob.maxFileBytes ?? MAX_UPLOAD_BYTES;
      const declaredRaw = c.req.header("content-length");
      const declared = Number(declaredRaw ?? "0");
      if (Number.isFinite(declared) && declared > maxFileBytes + MULTIPART_OVERHEAD_BYTES) {
        return c.text("ERR|payload_too_large", 413);
      }
      let form: FormData;
      if (declaredRaw === undefined) {
        // Chunked upload: no declared size, so count the stream instead of buffering it all.
        const read = await readFormDataCapped(c, maxFileBytes);
        if (read.tooLarge) return c.text("ERR|payload_too_large", 413);
        if (!read.form) return c.text("ERR|invalid_multipart", 400);
        form = read.form;
      } else {
        try {
          form = await c.req.formData();
        } catch {
          return c.text("ERR|invalid_multipart", 400);
        }
      }
      const file = form.get("file") as unknown as File | string | null;
      if (!file || typeof file === "string") return c.text("ERR|missing_file", 400);
      if (file.size === 0) return c.text("ERR|empty_file", 400);
      if (file.size > maxFileBytes) return c.text("ERR|payload_too_large", 413);
      const filename = safeFilename(file.name || "file");
      const key = `${crypto.randomUUID()}-${filename}`;
      // A multipart part often arrives as `application/octet-stream` even for a `.pdf`;
      // trust the extension we preserved over that placeholder so the file is served right.
      const guessed = mimeFromKey(filename);
      const declaredType =
        file.type && file.type.length < 200 && file.type !== "application/octet-stream" ? file.type : "";
      const contentType = declaredType || guessed;
      // The D1 fallback stores photos and short voice memos only (the 5 GB database is not a
      // general file host): image/* and audio/* share the 1.5 MiB per-file ceiling.
      if (blob.imagesOnly && !/^(?:image|audio)\//i.test(contentType)) {
        return c.text("ERR|unsupported_media_type", 415);
      }
      try {
        await blob.put(key, await file.arrayBuffer(), contentType);
      } catch (err) {
        if (err instanceof BlobLimitError) {
          return err.code === "storage_limit_exceeded"
            ? c.text("ERR|storage_limit_exceeded", 507)
            : c.text("ERR|payload_too_large", 413);
        }
        throw err;
      }
      return c.json(
        {
          ok: true,
          key,
          url: `${prefix}/files/${key}`,
          filename: file.name,
          content_type: contentType,
          size: file.size,
        },
        201,
      );
    });

    app.get(`${prefix}/files/:key`, async (c) => {
      const key = c.req.param("key") ?? "";
      if (!SAFE_KEY.test(key) || key.includes("..")) return c.text("ERR|invalid_key", 400);
      if (!deps.blob) return c.text("ERR|blob_not_configured", 501);
      const obj = await deps.blob.get(key);
      if (!obj) return c.text("ERR|file_not_found", 404);
      const access = await fileAccess(deps.storage, key);
      // Previously cached year-long responses cannot be recalled by changing these headers.
      if (access.kind !== "public-blog") c.header("Vary", "Authorization, Cookie", { append: true });
      if (access.kind === "private" || access.kind === "orphan") {
        c.header("Cache-Control", "private, no-store");
        const cookie = c.req.header("authorization") === undefined
          ? fileCookieToken(c.req.header("cookie")) : undefined;
        const authErr = await authenticate(cookie ? {
          req: {
            method: c.req.method, path: c.req.path,
            header: k => k.toLowerCase() === "authorization" ? `Bearer ${cookie}` : c.req.header(k),
          },
          set: (k, v) => c.set(k, v),
        } : c, false);
        if (authErr) return authErr;
        const { allowedFolders } = c.get("auth");
        if (allowedFolders != null && !access.folders.some(folder => folderAllowed(allowedFolders, folder))) {
          return c.text("ERR|folder_scope_denied", 403);
        }
      } else {
        const etag = `"f-${access.kind}-${key}"`;
        c.header("ETag", etag);
        c.header("Cache-Control", access.kind === "public-link"
          ? "private, no-cache" : "public, max-age=60, must-revalidate");
        if (matchesEtag(c.req.header("if-none-match"), etag)) return c.body(null, 304);
      }
      const inline = INLINE_MIME.has(obj.contentType);
      const nameOnly = key.length > 37 ? key.slice(37) : key;
      return c.body(obj.data, 200, {
        "Content-Type": inline ? obj.contentType : "application/octet-stream",
        "Content-Length": String(obj.data.byteLength),
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${nameOnly.replace(/"/g, "")}"`,
      });
    });

    // 3c. Attachment delete (admin only; the demo is read-only).
    app.delete(`${prefix}/files/:key`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      if (auth.role !== "admin") return c.text("ERR|admin_required", 403);
      const key = c.req.param("key") ?? "";
      if (!SAFE_KEY.test(key) || key.includes("..")) return c.text("ERR|invalid_key", 400);
      if (!deps.blob) return c.text("ERR|blob_not_configured", 501);
      const obj = await deps.blob.get(key);
      if (!obj) return c.text("ERR|file_not_found", 404);
      if (c.req.query("force") !== "true" && (await fileReferences(deps.storage, key)).length) {
        return c.text("ERR|file_in_use", 409);
      }
      await deps.blob.delete(key);
      return c.json({ ok: true, key, deleted: 1 });
    });

}
