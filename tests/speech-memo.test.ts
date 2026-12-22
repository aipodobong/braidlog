/**
 * 2026-12-22 — zero-cost Web Speech voice memo (`ko-KR`): support detection, transcript joins,
 * error mapping and the note payload saved through POST /api/v1/ingest.
 */
import { describe, expect, it } from "vitest";
import {
  appendTranscript,
  audioRecordingSupported,
  buildSpeechMemoPayload,
  buildSpeechMemoTitle,
  composeTranscript,
  getSpeechRecognitionCtor,
  speechErrorKey,
  speechMemoStamp,
  speechRecognitionSupported,
} from "../web/src/lib/speech-memo";

describe("Web Speech voice memo — pure helpers", () => {
  it("detects window.SpeechRecognition / webkitSpeechRecognition", () => {
    expect(getSpeechRecognitionCtor({})).toBeNull();
    expect(speechRecognitionSupported({})).toBe(false);
    expect(speechRecognitionSupported({ SpeechRecognition: "not-a-ctor" })).toBe(false);

    class FakeCtor {}
    expect(getSpeechRecognitionCtor({ webkitSpeechRecognition: FakeCtor })).toBe(FakeCtor);
    expect(speechRecognitionSupported({ webkitSpeechRecognition: FakeCtor })).toBe(true);

    class StandardCtor {}
    expect(getSpeechRecognitionCtor({ SpeechRecognition: StandardCtor, webkitSpeechRecognition: FakeCtor })).toBe(StandardCtor);
  });

  it("detects the MediaRecorder audio fallback separately", () => {
    expect(audioRecordingSupported({})).toBe(false);
    expect(audioRecordingSupported({ MediaRecorder: function () {}, navigator: {} })).toBe(false);
    expect(
      audioRecordingSupported({
        MediaRecorder: function () {},
        navigator: { mediaDevices: { getUserMedia: () => Promise.resolve() } },
      }),
    ).toBe(true);
  });

  it("joins final chunks and the live interim tail without doubling spaces", () => {
    expect(appendTranscript("", " 안녕하세요 ")).toBe("안녕하세요");
    expect(appendTranscript("안녕하세요", "오늘 날씨가 좋네요")).toBe("안녕하세요 오늘 날씨가 좋네요");
    expect(appendTranscript("그대로", "   ")).toBe("그대로");
    expect(composeTranscript("첫 문장", "지금 말하는 중")).toBe("첫 문장 지금 말하는 중");
    expect(composeTranscript("", "지금 말하는 중")).toBe("지금 말하는 중");
    expect(composeTranscript("첫 문장", "")).toBe("첫 문장");
  });

  it("maps every SpeechRecognition error code to a Korean guidance key", () => {
    expect(speechErrorKey("not-allowed")).toBe("voice.denied");
    expect(speechErrorKey("service-not-allowed")).toBe("voice.denied");
    expect(speechErrorKey("network")).toBe("voice.network");
    expect(speechErrorKey("no-speech")).toBe("voice.noSpeech");
    expect(speechErrorKey("audio-capture")).toBe("voice.noMic");
    expect(speechErrorKey("language-not-supported")).toBe("voice.langUnsupported");
    expect(speechErrorKey("something-else")).toBe("voice.failed");
  });

  it("builds the auto title line `🎙️ 음성메모 · YYYY-MM-DD HH:mm`", () => {
    const date = new Date(2026, 11, 22, 23, 40, 12);
    expect(speechMemoStamp(date)).toBe("2026-12-22 23:40");
    expect(buildSpeechMemoTitle(date, "🎙️ 음성메모")).toBe("🎙️ 음성메모 · 2026-12-22 23:40");
    expect(buildSpeechMemoTitle(date, "  ")).toBe("🎙️ 음성메모 · 2026-12-22 23:40");
  });

  it("builds the ingest payload: title line + transcript body, 음성메모 tag, folder kept", () => {
    const date = new Date(2026, 11, 22, 23, 40, 12);
    const payload = buildSpeechMemoPayload("  오늘 회의는 세 시에 시작합니다.  ", date, {
      titleLabel: "🎙️ 음성메모",
      folder: "업무",
    });
    expect(payload.folder).toBe("업무");
    expect(payload.tags).toEqual(["음성메모"]);
    const lines = payload.content.split("\n");
    expect(lines[0]).toBe("🎙️ 음성메모 · 2026-12-22 23:40");
    expect(lines[1]).toBe("");
    expect(lines[2]).toBe("오늘 회의는 세 시에 시작합니다.");
  });

  it("omits an empty folder and defaults the tag", () => {
    const date = new Date(2026, 0, 2, 3, 4, 5);
    const payload = buildSpeechMemoPayload("짧은 메모", date, { titleLabel: "🎙️ 음성메모", folder: "  " });
    expect(payload).toEqual({
      content: "🎙️ 음성메모 · 2026-01-02 03:04\n\n짧은 메모",
      tags: ["음성메모"],
    });
  });
});
