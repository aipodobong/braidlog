import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { MAX_UPLOAD_BYTES } from "../src/app/constants.js";
import { TranscribeError, type AiAdapter } from "../src/storage/adapter.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const model = "@cf/openai/whisper-large-v3-turbo";
const text = "안녕하세요 브레이드로그 받아쓰기 테스트입니다";
const bytes = new Uint8Array([1, 2, 3, 4]);
const success = async () => ({ text, model });

function post(transcribe?: AiAdapter["transcribe"], data: Uint8Array<ArrayBuffer> | null = bytes, type = "audio/webm", auth = true) {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createBraidlogApp({
    storage,
    bootstrapTokens: { "tok-write": { agentId: "owner", role: "write" } },
    ai: {
      expandQuery: async () => [],
      summarize: async () => ({ model: "mock", summary: "s" }),
      transcribe,
    },
  });
  const form = new FormData();
  if (data) form.set("file", new File([data], "voice-memo.webm", { type }));
  return app.request("/api/v1/transcribe", {
    method: "POST",
    headers: auth ? { Authorization: "Bearer tok-write" } : {},
    body: form,
  });
}

it("requires authentication before checking AI availability", async () => {
  expect((await post(undefined, bytes, "audio/webm", false)).status).toBe(401);
});

it("reports unavailable transcription on a summary-only host", async () => {
  const res = await post();
  expect(res.status).toBe(503);
  expect(await res.json()).toMatchObject({ ok: false, error: "ERR|ai_not_configured", message: expect.stringMatching(/[가-힣]/) });
});

it.each([
  [bytes, "text/plain", 415, "ERR|unsupported_media_type"],
  [null, "audio/webm", 400, "ERR|missing_file"],
  [new Uint8Array(0), "audio/webm", 400, "ERR|empty_file"],
  [new Uint8Array(MAX_UPLOAD_BYTES + 1), "audio/webm", 413, "ERR|payload_too_large"],
] as const)("rejects invalid input before inference case %#", async (data, type, status, error) => {
  const transcribe = vi.fn(success);
  const res = await post(transcribe, data, type);
  expect(res.status).toBe(status);
  expect(await res.json()).toMatchObject({ ok: false, error });
  expect(transcribe).not.toHaveBeenCalled();
});

it("passes the uploaded bytes and Korean language to Whisper", async () => {
  const transcribe = vi.fn(success);
  const res = await post(transcribe);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, text, model, language: "ko" });
  expect(transcribe).toHaveBeenCalledWith(bytes, { mime: "audio/webm", language: "ko" });
});

it("returns empty speech as a successful empty transcript", async () => {
  const res = await post(async () => ({ text: "  ", model }));
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, text: "" });
});

it("explains the daily limit without exposing provider details", async () => {
  const res = await post(async () => { throw new TranscribeError("rate_limited", "429 Too Many Requests"); });
  expect(res.status).toBe(429);
  const body = await res.json() as { message: string };
  expect(body).toMatchObject({ ok: false, error: "ERR|ai_rate_limited" });
  expect(body.message).toContain("무료");
  expect(body.message).toContain("9시");
  expect(body.message).not.toContain("Too Many Requests");
});

it("hides provider errors on failure", async () => {
  const res = await post(async () => { throw new TranscribeError("model_failed", "boom"); });
  expect(res.status).toBe(502);
  const body = await res.json();
  expect(body).toMatchObject({ ok: false, error: "ERR|transcribe_failed" });
  expect(JSON.stringify(body)).not.toContain("boom");
});
