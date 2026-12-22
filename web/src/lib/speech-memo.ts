/**
 * Pure helpers for the zero-cost Web Speech voice memo (ko-KR).
 *
 * No LLM, no API key, no server cost: the browser's own `SpeechRecognition` /
 * `webkitSpeechRecognition` transcribes speech and the text is stored as an ordinary note via
 * `POST /api/v1/ingest`. Kept free of React and DOM globals at load so the contract suite can
 * test the support check, the title/content payload and the error mapping on Node.
 */

/** The minimal slice of the SpeechRecognition API the modal uses (not in every TS DOM lib). */
export interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}
export interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike;
}
export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}
export interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}
export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}
export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

type WindowWithSpeech = {
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
};

/** The browser `window` without naming the DOM global (this module loads under the Node tsconfig). */
function defaultScope(): unknown {
  const g = globalThis as { window?: unknown };
  return g.window ?? g;
}

/** `window.SpeechRecognition || window.webkitSpeechRecognition` — the ctor, or null. */
export function getSpeechRecognitionCtor(scope?: unknown): SpeechRecognitionCtor | null {
  const w = (scope ?? defaultScope()) as WindowWithSpeech | undefined;
  if (!w) return null;
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return typeof ctor === "function" ? (ctor as SpeechRecognitionCtor) : null;
}

/** True when this browser exposes speech recognition (Chrome/Edge, Android WebView, modern Safari). */
export function speechRecognitionSupported(scope?: unknown): boolean {
  return getSpeechRecognitionCtor(scope) !== null;
}

/** True when MediaRecorder + getUserMedia are available (the audio fallback for unsupported speech). */
export function audioRecordingSupported(scope?: unknown): boolean {
  const w = (scope ?? defaultScope()) as
    | { MediaRecorder?: unknown; navigator?: { mediaDevices?: { getUserMedia?: unknown } } }
    | undefined;
  if (!w) return false;
  return typeof w.MediaRecorder === "function" && typeof w.navigator?.mediaDevices?.getUserMedia === "function";
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** `2026-12-22 23:40` (local). */
export function speechMemoStamp(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** `🎙️ 음성메모 · 2026-12-22 23:40` — the title line (extractTitle takes the first line). */
export function buildSpeechMemoTitle(date: Date, label: string): string {
  const base = label.trim() || "🎙️ 음성메모";
  return `${base} · ${speechMemoStamp(date)}`;
}

/** Join a newly recognised final chunk onto the text already recognised. */
export function appendTranscript(existing: string, addition: string): string {
  const add = addition.replace(/\s+/g, " ").trim();
  if (!add) return existing;
  const base = existing.replace(/\s+$/, "");
  return base ? `${base} ${add}` : add;
}

/** The text visible in the sheet: settled final text plus the live interim tail. */
export function composeTranscript(finalText: string, interimText: string): string {
  const fin = finalText.replace(/\s+$/, "");
  const inter = interimText.replace(/\s+/g, " ").trim();
  if (!inter) return fin.trim();
  return fin ? `${fin} ${inter}` : inter;
}

/** Map a SpeechRecognition error code to the i18n key that explains it in Korean. */
export function speechErrorKey(code: string): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "voice.denied";
    case "network":
      return "voice.network";
    case "no-speech":
      return "voice.noSpeech";
    case "audio-capture":
      return "voice.noMic";
    case "language-not-supported":
      return "voice.langUnsupported";
    default:
      return "voice.failed";
  }
}

export interface SpeechMemoPayload {
  content: string;
  tags: string[];
  folder?: string;
}

/**
 * The note to create: title line first, the recognised text as the body, the `음성메모` tag
 * added, and a folder so the memo never lands uncategorised (the composer's folder → the
 * currently open folder → `음성메모`).
 */
export function buildSpeechMemoPayload(
  transcript: string,
  date: Date,
  opts: { titleLabel: string; folder?: string | null; tag?: string },
): SpeechMemoPayload {
  const body = transcript.replace(/\s+/g, " ").trim();
  const title = buildSpeechMemoTitle(date, opts.titleLabel);
  const content = body ? `${title}\n\n${body}` : title;
  const tag = (opts.tag ?? "음성메모").trim() || "음성메모";
  const folder = (opts.folder ?? "").trim();
  return { content, ...(folder ? { folder } : {}), tags: [tag] };
}
