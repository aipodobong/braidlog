import { afterEach, expect, it, vi } from "vitest";
import {
  buildTranscribedVoiceMemoMarkdown,
  requestTranscription,
  transcribeErrorKey,
} from "../web/src/lib/voice-memo";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("appends a separate transcript paragraph only for recognised speech", () => {
  const memo = "🎤 음성 메모 · 0:07 · 2026-12-31 21:00\n\n[a.webm](/api/v1/files/a.webm)";
  expect(buildTranscribedVoiceMemoMarkdown(memo, " 안녕하세요\n")).toBe(memo + "\n\n안녕하세요");
  expect(buildTranscribedVoiceMemoMarkdown(memo, "하나\r\n둘")).toBe(memo + "\n\n하나\n둘");
  expect(buildTranscribedVoiceMemoMarkdown(memo, "")).toBe(memo);
  expect(buildTranscribedVoiceMemoMarkdown(memo, " \n ")).toBe(memo);
});

it("selects the appropriate localised error", () => {
  expect(transcribeErrorKey("ai_rate_limited")).toBe("voice.transcribeRateLimited");
  expect(transcribeErrorKey("ai_not_configured")).toBe("voice.transcribeUnavailable");
  expect(transcribeErrorKey("transcribe_failed")).toBe("voice.transcribeFailed");
  expect(transcribeErrorKey()).toBe("voice.transcribeFailed");
});

const opts = {
  blob: new Blob(["audio"], { type: "audio/webm;codecs=opus" }),
  filename: "voice-memo-20261231-210000.webm",
  token: "tok",
};

it("sends an authenticated multipart recording with the base MIME type", async () => {
  const mock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true, text: "안녕" }));
  vi.stubGlobal("fetch", mock);
  expect(await requestTranscription(opts)).toEqual({ ok: true, text: "안녕" });
  const [url, init] = mock.mock.calls[0];
  expect(url).toBe("/api/v1/transcribe");
  expect(init?.method).toBe("POST");
  expect(init?.headers).toEqual({ Authorization: "Bearer tok" });
  expect(init?.body).toBeInstanceOf(FormData);
  const file = (init?.body as FormData).get("file");
  expect(file).toBeInstanceOf(File);
  expect(file).toMatchObject({ name: opts.filename, type: "audio/webm" });
});

it("strips the API error prefix", async () => {
  const body = { ok: false, error: "ERR|ai_rate_limited", message: "…" };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body, { status: 429 })));
  expect(await requestTranscription(opts)).toEqual({ ok: false, code: "ai_rate_limited" });
});

it("handles a network failure", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  expect(await requestTranscription(opts)).toEqual({ ok: false, code: "network" });
});
