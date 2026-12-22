// @vitest-environment jsdom
/**
 * 2026-12-22 — the zero-cost Web Speech voice memo sheet (ko-KR), rendered with a fake
 * SpeechRecognition implementation:
 *   - starts with lang=ko-KR, continuous, interimResults; live final + interim text is shown;
 *   - 중지 → 다시 듣기/이어 말하기/새 메모로 저장; 저장 passes the composed transcript to onSave;
 *   - network / no-speech errors show their own Korean guidance;
 *   - an unsupported browser shows the explanation and 「텍스트로 작성하기」 falls back to the
 *     composer (onTextFallback) without crashing, and offers the audio fallback when provided.
 */
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpeechMemoModal } from "../web/src/components/SpeechMemoModal";
import { createTranslator } from "../web/src/i18n";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const t = createTranslator("ko");
const mounted: Array<{ root: Root; container: HTMLElement }> = [];

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  started = 0;
  stopped = 0;
  aborted = 0;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  onstart: (() => void) | null = null;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    this.started += 1;
    this.onstart?.();
  }
  stop() {
    this.stopped += 1;
  }
  abort() {
    this.aborted += 1;
  }
  emit(items: Array<{ text: string; final: boolean }>) {
    const results = items.map((item) => Object.assign([{ transcript: item.text }], { isFinal: item.final, length: 1 }));
    act(() => {
      this.onresult?.({ resultIndex: 0, results });
    });
  }
  emitError(error: string) {
    act(() => {
      this.onerror?.({ error });
    });
  }
}

function mount(node: ReactNode): { container: HTMLElement; root: Root } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  mounted.push({ root, container });
  return { container, root };
}

function unmountAll() {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll("button")).find((b) => (b.textContent || "").trim().includes(text));
  if (!btn) throw new Error(`button not found: ${text}`);
  return btn as HTMLButtonElement;
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

async function clickAsync(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const originalSpeech = (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;

beforeEach(() => {
  FakeRecognition.instances = [];
  (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = FakeRecognition;
});

afterEach(() => {
  unmountAll();
  vi.restoreAllMocks();
  if (originalSpeech === undefined) delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
  else (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = originalSpeech;
  delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
});

describe("Speech memo sheet — Web Speech ko-KR", () => {
  it("listens in ko-KR with interim results, shows final + interim, and saves the composed text", async () => {
    const onSave = vi.fn(async () => true);
    const onClose = vi.fn();
    const { container } = mount(
      <SpeechMemoModal t={t} onClose={onClose} onSave={onSave} onTextFallback={() => {}} />,
    );
    expect(container.textContent).toContain("말할 준비됨");

    click(buttonByText(container, "말하기 시작"));
    const rec = FakeRecognition.instances[0];
    expect(rec).toBeTruthy();
    expect(rec.lang).toBe("ko-KR");
    expect(rec.continuous).toBe(true);
    expect(rec.interimResults).toBe(true);
    expect(container.textContent).toContain("듣는 중");

    rec.emit([{ text: "오늘 회의는 ", final: true }]);
    rec.emit([{ text: "세 시에 시작", final: false }]);
    expect(container.textContent).toContain("오늘 회의는 세 시에 시작");

    click(buttonByText(container, "듣기 중지"));
    expect(container.textContent).toContain("새 메모로 저장");
    expect(container.textContent).toContain("이어 말하기");
    expect(container.textContent).toContain("다시 듣기");

    await clickAsync(buttonByText(container, "새 메모로 저장"));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith("오늘 회의는 세 시에 시작");
  });

  it("이어 말하기 keeps the text and 다시 듣기 clears it", async () => {
    const { container } = mount(
      <SpeechMemoModal t={t} onClose={() => {}} onSave={async () => true} onTextFallback={() => {}} />,
    );
    click(buttonByText(container, "말하기 시작"));
    FakeRecognition.instances[0].emit([{ text: "첫 번째 문장", final: true }]);
    click(buttonByText(container, "듣기 중지"));

    click(buttonByText(container, "이어 말하기"));
    expect(FakeRecognition.instances.length).toBe(2);
    FakeRecognition.instances[1].emit([{ text: "두 번째 문장", final: true }]);
    expect(container.textContent).toContain("첫 번째 문장 두 번째 문장");

    click(buttonByText(container, "듣기 중지"));
    click(buttonByText(container, "다시 듣기"));
    expect(FakeRecognition.instances.length).toBe(3);
    expect(container.textContent).not.toContain("첫 번째 문장");
  });

  it("shows the network and no-speech guidance instead of crashing", () => {
    const { container } = mount(
      <SpeechMemoModal t={t} onClose={() => {}} onSave={async () => true} onTextFallback={() => {}} />,
    );
    click(buttonByText(container, "말하기 시작"));
    FakeRecognition.instances[0].emitError("network");
    expect(container.textContent).toContain("음성 인식 서비스에 연결하지 못했습니다");
    expect(buttonByText(container, "텍스트로 작성하기")).toBeTruthy();

    // A fresh attempt reaches the no-speech message.
    click(buttonByText(container, "다시 시도"));
    FakeRecognition.instances[1].emitError("no-speech");
    expect(container.textContent).toContain("소리가 들리지 않아 인식을 멈췄습니다");
  });

  it("shows a clean fallback when the browser has no speech recognition", () => {
    delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    const onTextFallback = vi.fn();
    const onClose = vi.fn();
    const onSwitchAudio = vi.fn();
    const { container } = mount(
      <SpeechMemoModal
        t={t}
        onClose={onClose}
        onSave={async () => true}
        onTextFallback={onTextFallback}
        onSwitchAudio={onSwitchAudio}
      />,
    );
    expect(container.textContent).toContain("이 브라우저는 음성 인식을 지원하지 않습니다");
    click(buttonByText(container, "대신 오디오로 녹음"));
    expect(onSwitchAudio).toHaveBeenCalledTimes(1);

    click(buttonByText(container, "텍스트로 작성하기"));
    expect(onTextFallback).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("reports a failed save and keeps the text for another try", async () => {
    const onSave = vi.fn(async () => false);
    const { container } = mount(
      <SpeechMemoModal t={t} onClose={() => {}} onSave={onSave} onTextFallback={() => {}} />,
    );
    click(buttonByText(container, "말하기 시작"));
    FakeRecognition.instances[0].emit([{ text: "저장할 문장", final: true }]);
    click(buttonByText(container, "듣기 중지"));
    await clickAsync(buttonByText(container, "새 메모로 저장"));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("메모를 저장하지 못했습니다");
    expect(container.textContent).toContain("저장할 문장");
  });
});
