/**
 * 2026-12-22 — pure helpers behind the FAB voice memo modal (MediaRecorder → files → draft).
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  VOICE_MAX_SECONDS,
  VOICE_MIME_CANDIDATES,
  baseAudioMime,
  buildVoiceMemoMarkdown,
  formatDuration,
  pickVoiceMime,
  voiceExtension,
  voiceFileName,
  voiceStamp,
} from "../web/src/lib/voice-memo";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("voice memo helpers", () => {
  it("caps recordings at 60s (well under the 1.5 MiB D1-fallback file ceiling)", () => {
    expect(VOICE_MAX_SECONDS).toBe(60);
  });

  it("strips codec parameters so the server serves audio inline", () => {
    expect(baseAudioMime("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(baseAudioMime("AUDIO/MP4")).toBe("audio/mp4");
    expect(baseAudioMime("")).toBe("audio/webm");
  });

  it("maps mime types to file extensions", () => {
    expect(voiceExtension("audio/webm;codecs=opus")).toBe("webm");
    expect(voiceExtension("audio/mp4")).toBe("m4a");
    expect(voiceExtension("audio/ogg;codecs=opus")).toBe("ogg");
    expect(voiceExtension("audio/mpeg")).toBe("mp3");
    expect(voiceExtension("audio/wav")).toBe("wav");
  });

  it("formats durations as mm:ss", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(7.9)).toBe("0:07");
    expect(formatDuration(60)).toBe("1:00");
    expect(formatDuration(Number.NaN)).toBe("0:00");
  });

  it("names files by local timestamp and extension", () => {
    const date = new Date(2026, 11, 22, 23, 45, 1);
    expect(voiceFileName(date, "audio/webm;codecs=opus")).toBe("voice-memo-20261222-234501.webm");
    expect(voiceFileName(date, "audio/mp4")).toBe("voice-memo-20261222-234501.m4a");
    expect(voiceStamp(date)).toBe("2026-12-22 23:45");
  });

  it("puts a short title line first so extractTitle becomes the note title, then the audio link", () => {
    const date = new Date(2026, 11, 22, 23, 45, 1);
    const md = buildVoiceMemoMarkdown({
      url: "/api/v1/files/abc-voice-memo.webm",
      filename: "voice-memo-20261222-234501.webm",
      durationSeconds: 7.2,
      date,
      titleLabel: "🎤 음성 메모",
    });
    const lines = md.split("\n");
    expect(lines[0]).toBe("🎤 음성 메모 · 0:07 · 2026-12-22 23:45");
    expect(lines[1]).toBe("");
    expect(lines[2]).toBe("[voice-memo-20261222-234501.webm](/api/v1/files/abc-voice-memo.webm)");
  });

  it("scrubs brackets out of the link text", () => {
    const md = buildVoiceMemoMarkdown({
      url: "/api/v1/files/x.webm",
      filename: "a[1].webm",
      durationSeconds: 3,
      date: new Date(2026, 0, 1, 0, 0, 0),
      titleLabel: "🎤",
    });
    expect(md).toContain("[a1.webm](/api/v1/files/x.webm)");
  });

  it("pickVoiceMime returns null without MediaRecorder and picks the first supported mime otherwise", () => {
    vi.stubGlobal("MediaRecorder", undefined);
    expect(pickVoiceMime()).toBeNull();

    class FakeRecorder {
      static supported = new Set(["audio/mp4"]);
      static isTypeSupported(mime: string) {
        return FakeRecorder.supported.has(mime);
      }
    }
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    expect(pickVoiceMime()).toBe("audio/mp4");
    expect(VOICE_MIME_CANDIDATES[0]).toBe("audio/webm;codecs=opus");

    FakeRecorder.supported = new Set();
    expect(pickVoiceMime()).toBe("");
  });
});
