/**
 * Pure helpers for the voice memo modal (MediaRecorder → `/api/v1/files` → composer draft).
 * No React and no DOM globals at module load, so the contract suite can test the naming and
 * the Markdown shape directly (`tests/voice-memo.test.ts`).
 */

/** Recording cap: 60s of Opus (~16 KB/s) stays well under the 1.5 MiB D1-fallback file cap. */
export const VOICE_MAX_SECONDS = 60;

/** MediaRecorder mime candidates, best first: Chromium/Firefox Opus WebM, then Safari MP4, then Ogg. */
export const VOICE_MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
] as const;

/**
 * Pick the first mime the browser can record. Returns `null` when MediaRecorder itself does not
 * exist, and `""` when it exists but no listed type is supported (the browser default is used).
 *
 * `MediaRecorder` is reached through `globalThis` so this module stays loadable under the Node
 * contract tsconfig, whose lib is ES2022 only (no DOM).
 */
interface MediaRecorderCtorLike {
  isTypeSupported?: (mime: string) => boolean;
}

export function pickVoiceMime(): string | null {
  const ctor = (globalThis as { MediaRecorder?: MediaRecorderCtorLike }).MediaRecorder;
  if (!ctor) return null;
  for (const mime of VOICE_MIME_CANDIDATES) {
    try {
      if (typeof ctor.isTypeSupported === "function" && ctor.isTypeSupported(mime)) return mime;
    } catch {
      // isTypeSupported is allowed to throw on odd strings; try the next candidate.
    }
  }
  return "";
}

/** Strip codec parameters (`audio/webm;codecs=opus` → `audio/webm`) so the server serves it inline. */
export function baseAudioMime(mime: string): string {
  const base = (mime || "").split(";")[0].trim().toLowerCase();
  return base || "audio/webm";
}

export function voiceExtension(mime: string): string {
  const base = baseAudioMime(mime);
  if (base === "audio/mp4" || base === "audio/x-m4a" || base === "audio/m4a") return "m4a";
  if (base.includes("ogg")) return "ogg";
  if (base.includes("wav")) return "wav";
  if (base.includes("mpeg") || base.endsWith("/mp3")) return "mp3";
  if (base.includes("aac")) return "aac";
  return "webm";
}

/** `0:07`, `1:00` — the same mm:ss everywhere in the modal and the note title. */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** `voice-memo-20261222-234501.webm` — sortable, timezone-local, extension from the real mime. */
export function voiceFileName(date: Date, mime: string): string {
  const stamp = `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
  return `voice-memo-${stamp}.${voiceExtension(mime)}`;
}

/** `2026-12-22 23:45` — local stamp in the note title line. */
export function voiceStamp(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * The Markdown block inserted into the composer draft. The first line becomes the note title
 * (`extractTitle`), so it is short and self-describing; the attachment link sits in its own
 * paragraph and opens the audio file inline (audio/* is served inline by the files route).
 */
export function buildVoiceMemoMarkdown(opts: {
  url: string;
  filename: string;
  durationSeconds: number;
  date: Date;
  titleLabel: string;
}): string {
  const dur = formatDuration(opts.durationSeconds);
  const stamp = voiceStamp(opts.date);
  const safeName = opts.filename.replace(/[[\]]/g, "");
  return `${opts.titleLabel} · ${dur} · ${stamp}\n\n[${safeName}](${opts.url})`;
}
