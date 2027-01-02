import { sanitizeLogDetail } from "../http/log-redact.js";
import { MAX_UPLOAD_BYTES, MULTIPART_OVERHEAD_BYTES } from "../constants.js";
import { readFormDataCapped } from "../http/body.js";
import { mimeFromKey } from "../http/keys.js";
import { TranscribeError } from "../../storage/adapter.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

/** 10 MiB audio ceiling — the same as attachment uploads (a 60 s voice memo is ~1 MiB at most). */
const TRANSCRIBE_MAX_BYTES = MAX_UPLOAD_BYTES;
const TRANSCRIBE_MIME = new Set([
  "audio/webm", "audio/ogg", "audio/mp4", "audio/x-m4a", "audio/m4a", "audio/mpeg", "audio/wav", "audio/aac",
]);
const MSG_UNAVAILABLE = "지금은 받아쓰기(Workers AI)가 설정되어 있지 않아요. 녹음은 그대로 초안에 넣을 수 있어요.";
const MSG_RATE_LIMITED = "오늘의 무료 받아쓰기 한도를 넘었어요. 내일 오전 9시(한국 시간) 이후에 다시 시도해 주세요.";
const MSG_FAILED = "받아쓰기에 실패했어요. 잠시 후 다시 시도하거나 녹음을 그대로 초안에 넣어 주세요.";

export function registerTranscribeRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate } = ctx;

  app.post(`${prefix}/transcribe`, async (c) => {
    const authErr = await authenticate(c, true);
    if (authErr) return authErr;
    const transcribe = deps.ai?.transcribe;
    if (!transcribe) return c.json({ ok: false, error: "ERR|ai_not_configured", message: MSG_UNAVAILABLE }, 503);

    const tooLarge = () => c.json({
      ok: false, error: "ERR|payload_too_large", message: "녹음 파일이 너무 커요. 최대 10MB까지 받아쓸 수 있어요.",
    }, 413);
    const invalidMultipart = () => c.json({
      ok: false, error: "ERR|invalid_multipart", message: "녹음 파일을 읽지 못했어요. 다시 시도해 주세요.",
    }, 400);
    const declaredRaw = c.req.header("content-length");
    const declared = Number(declaredRaw ?? "0");
    if (Number.isFinite(declared) && declared > TRANSCRIBE_MAX_BYTES + MULTIPART_OVERHEAD_BYTES) {
      return tooLarge();
    }
    let form: FormData;
    if (declaredRaw === undefined) {
      const read = await readFormDataCapped(c, TRANSCRIBE_MAX_BYTES);
      if (read.tooLarge) return tooLarge();
      if (!read.form) return invalidMultipart();
      form = read.form;
    } else {
      try {
        form = await c.req.formData();
      } catch {
        return invalidMultipart();
      }
    }
    const file = form.get("file") as unknown as File | string | null;
    if (!file || typeof file === "string") {
      return c.json({ ok: false, error: "ERR|missing_file", message: "녹음 파일이 필요해요." }, 400);
    }
    if (file.size === 0) {
      return c.json({ ok: false, error: "ERR|empty_file", message: "녹음 파일이 비어 있어요. 다시 녹음해 주세요." }, 400);
    }
    if (file.size > TRANSCRIBE_MAX_BYTES) return tooLarge();
    const declaredType = file.type && file.type !== "application/octet-stream" ? file.type : "";
    const mime = (declaredType || mimeFromKey(file.name || "") || "").split(";")[0].trim().toLowerCase();
    if (!TRANSCRIBE_MIME.has(mime)) {
      return c.json({
        ok: false, error: "ERR|unsupported_media_type", message: "오디오 파일만 받아쓸 수 있어요 (webm·mp4·ogg·mp3·wav·m4a·aac).",
      }, 415);
    }

    try {
      const result = await transcribe(new Uint8Array(await file.arrayBuffer()), { mime, language: "ko" });
      return c.json({ ok: true, text: (result.text ?? "").trim(), model: result.model, language: "ko" });
    } catch (err) {
      const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      console.error(`transcribe_failed ${sanitizeLogDetail(detail)}`);
      if (err instanceof TranscribeError && err.code === "rate_limited") {
        return c.json({ ok: false, error: "ERR|ai_rate_limited", message: MSG_RATE_LIMITED }, 429);
      }
      return c.json({ ok: false, error: "ERR|transcribe_failed", message: MSG_FAILED }, 502);
    }
  });
}
