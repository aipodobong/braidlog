/**
 * Voice memo modal: MediaRecorder → `POST /api/v1/files` → a Markdown block in the composer.
 *
 * Why MediaRecorder and not Web Speech: the reader's phone browser (Brave on Android, and Brave
 * desktop before 1.100) has no speech-to-text service behind the Web Speech API, while
 * MediaRecorder + getUserMedia works everywhere the app runs. A recording is a real audio file:
 * it is uploaded once, served inline (`audio/*`), and the note carries its title, length, stamp
 * and link. The user then finishes the draft in the ordinary composer and presses send (the same
 * `POST /api/v1/ingest` path as typed notes).
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Mic, RotateCcw, Sparkles, Square, X } from "lucide-react";
import type { createTranslator } from "../i18n";
import {
  VOICE_MAX_SECONDS,
  baseAudioMime,
  buildTranscribedVoiceMemoMarkdown,
  buildVoiceMemoMarkdown,
  formatDuration,
  pickVoiceMime,
  requestTranscription,
  transcribeErrorKey,
  voiceFileName,
} from "../lib/voice-memo";

export interface VoiceMemoModalProps {
  t: ReturnType<typeof createTranslator>;
  token: string;
  onClose: () => void;
  /** Called with the finished Markdown block once the audio file uploaded. */
  onSave: (markdown: string) => void;
}

type Phase = "idle" | "starting" | "recording" | "recorded" | "uploading" | "transcribing" | "error";

export function VoiceMemoModal({ t, token, onClose, onSave }: VoiceMemoModalProps) {
  const titleId = useId();
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const aliveRef = useRef(true);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const blobRef = useRef<Blob | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const startedAtRef = useRef(0);
  const durationRef = useRef(0);
  const timerRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = 0;
    }
  }, []);

  const stopTracks = useCallback(() => {
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // a track that already ended is fine
        }
      }
    }
  }, []);

  const clearPreview = useCallback(() => {
    if (objectUrlRef.current) {
      try {
        URL.revokeObjectURL(objectUrlRef.current);
      } catch {
        // already revoked
      }
      objectUrlRef.current = null;
    }
    setPreviewUrl(null);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      clearTimer();
      const rec = recorderRef.current;
      recorderRef.current = null;
      if (rec && rec.state !== "inactive") {
        try {
          rec.stop();
        } catch {
          // stopping an already-stopped recorder is not an error
        }
      }
      stopTracks();
      if (objectUrlRef.current) {
        try {
          URL.revokeObjectURL(objectUrlRef.current);
        } catch {
          // ignore
        }
        objectUrlRef.current = null;
      }
    };
  }, [clearTimer, stopTracks]);

  const stopRecording = useCallback(() => {
    clearTimer();
    if (startedAtRef.current) {
      durationRef.current = Math.min(VOICE_MAX_SECONDS, (Date.now() - startedAtRef.current) / 1000);
      setElapsed(durationRef.current);
    }
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") {
      try {
        rec.stop();
      } catch {
        setPhase("error");
        setError(t("voice.failed"));
      }
    }
  }, [clearTimer, t]);

  const startRecording = async () => {
    setError(null);
    clearPreview();
    blobRef.current = null;
    chunksRef.current = [];
    durationRef.current = 0;
    setElapsed(0);

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setPhase("error");
      setError(t("voice.unsupported"));
      return;
    }
    const picked = pickVoiceMime();
    if (picked === null) {
      setPhase("error");
      setError(t("voice.unsupported"));
      return;
    }

    setPhase("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!aliveRef.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      streamRef.current = stream;
      const options: MediaRecorderOptions = picked ? { mimeType: picked } : {};
      const rec = new MediaRecorder(stream, options);
      recorderRef.current = rec;
      rec.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };
      rec.onerror = () => {
        clearTimer();
        stopTracks();
        if (!aliveRef.current) return;
        setPhase("error");
        setError(t("voice.failed"));
      };
      rec.onstop = () => {
        clearTimer();
        stopTracks();
        if (!aliveRef.current) return;
        const mime = baseAudioMime(rec.mimeType || picked || "audio/webm");
        const blob = new Blob(chunksRef.current, { type: mime });
        if (blob.size === 0) {
          setPhase("error");
          setError(t("voice.failed"));
          return;
        }
        blobRef.current = blob;
        if (!durationRef.current) durationRef.current = Math.max(0, (Date.now() - startedAtRef.current) / 1000);
        try {
          const url = URL.createObjectURL(blob);
          objectUrlRef.current = url;
          setPreviewUrl(url);
        } catch {
          // No object URL: the recording still uploads.
        }
        setElapsed(durationRef.current);
        setPhase("recorded");
      };
      rec.start();
      startedAtRef.current = Date.now();
      setPhase("recording");
      timerRef.current = window.setInterval(() => {
        if (!aliveRef.current) return;
        const seconds = (Date.now() - startedAtRef.current) / 1000;
        setElapsed(Math.min(VOICE_MAX_SECONDS, seconds));
        if (seconds >= VOICE_MAX_SECONDS) stopRecording();
      }, 100);
    } catch (err) {
      stopTracks();
      if (!aliveRef.current) return;
      const name = (err as { name?: string } | null)?.name;
      setPhase("error");
      setError(name === "NotAllowedError" || name === "SecurityError" ? t("voice.denied") : t("voice.failed"));
    }
  };

  const uploadRecording = async (blob: Blob, filename: string): Promise<string | null> => {
    try {
      const file = new File([blob], filename, { type: baseAudioMime(blob.type || "audio/webm") });
      const form = new FormData();
      form.set("file", file);
      const res = await fetch("/api/v1/files", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { url?: string };
      return data.url ?? null;
    } catch {
      return null;
    }
  };

  const saveRecording = async () => {
    const blob = blobRef.current;
    if (!blob || busy) return;
    setError(null);
    setPhase("uploading");
    const mime = blob.type || "audio/webm";
    const now = new Date();
    const filename = voiceFileName(now, mime);
    const url = await uploadRecording(blob, filename);
    if (!aliveRef.current) return;
    if (!url) {
      setPhase("recorded");
      setError(t("voice.uploadFailed"));
      return;
    }
    const memo = buildVoiceMemoMarkdown({
      url,
      filename,
      durationSeconds: durationRef.current || elapsed,
      date: now,
      titleLabel: t("voice.noteTitle"),
    });
    onSave(memo);
  };

  const transcribeRecording = async () => {
    const blob = blobRef.current;
    if (!blob || busy) return;
    setError(null);
    setPhase("transcribing");
    const mime = blob.type || "audio/webm";
    const now = new Date();
    const filename = voiceFileName(now, mime);
    const outcome = await requestTranscription({ blob, filename, token });
    if (!aliveRef.current) return;
    if (!outcome.ok) {
      setPhase("recorded");
      setError(t(transcribeErrorKey(outcome.code)));
      return;
    }
    const text = outcome.text.trim();
    if (!text) {
      setPhase("recorded");
      setError(t("voice.transcribeEmpty"));
      return;
    }
    const url = await uploadRecording(blob, filename);
    if (!aliveRef.current) return;
    if (!url) {
      setPhase("recorded");
      setError(t("voice.uploadFailed"));
      return;
    }
    const memo = buildVoiceMemoMarkdown({
      url,
      filename,
      durationSeconds: durationRef.current || elapsed,
      date: now,
      titleLabel: t("voice.noteTitle"),
    });
    onSave(buildTranscribedVoiceMemoMarkdown(memo, text));
  };

  const requestClose = () => {
    if (phase === "uploading" || phase === "transcribing") return;
    if (phase === "recording") stopRecording();
    onClose();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      requestClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const busy = phase === "starting" || phase === "uploading" || phase === "transcribing";
  const hasRecording = phase === "recorded" || phase === "uploading" || phase === "transcribing";
  const timerText = formatDuration(hasRecording ? durationRef.current || elapsed : elapsed);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div
        className="w-full max-w-md rounded-t-[20px] border p-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] shadow-2xl sm:rounded-[20px] sm:p-5"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[16px] font-semibold leading-tight">
              {t("fab.voice")}
            </h2>
            <p className="mt-1 text-[12px] leading-relaxed" style={{ color: "var(--muted)" }}>
              {t("voice.hint")}
            </p>
          </div>
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={requestClose}
            disabled={phase === "uploading" || phase === "transcribing"}
            className="stitch-btn h-10 w-10 shrink-0 hover:opacity-80 disabled:opacity-40"
            style={{ color: "var(--muted)" }}
          >
            <X className="size-5" />
          </button>
        </div>

        <div className="mt-4 flex flex-col items-center gap-2 rounded-2xl border px-3 py-5" style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}>
          <div className="flex items-center gap-2 text-[12px] font-medium" style={{ color: phase === "recording" ? "var(--accent-soft-text)" : "var(--muted)" }}>
            <span
              aria-hidden="true"
              className="size-2 rounded-full"
              style={{ backgroundColor: phase === "recording" ? "var(--accent)" : "var(--border)" }}
            />
            {phase === "recording"
              ? t("voice.recording")
              : phase === "transcribing"
                ? t("voice.transcribing")
                : hasRecording
                  ? t("voice.ready")
                  : t("voice.idle")}
          </div>
          <div className="tabular-nums text-[38px] font-semibold leading-none" style={{ fontFamily: "var(--font-display)" }}>
            {timerText}
          </div>
          {previewUrl && hasRecording && (
            <audio controls src={previewUrl} preload="metadata" className="mt-1 w-full" aria-label={t("voice.playback")} />
          )}
        </div>

        {error && (
          <p role="alert" className="mt-3 text-[12px] leading-relaxed" style={{ color: "var(--error-text)" }}>
            {error}
          </p>
        )}

        <div className="mt-4 flex flex-col gap-2">
          {(phase === "idle" || phase === "error") && (
            <button
              type="button"
              onClick={() => void startRecording()}
              className="stitch-btn h-12 w-full justify-center rounded-full text-sm font-semibold text-white hover:opacity-90"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Mic className="size-[18px]" />
              {t("voice.start")}
            </button>
          )}
          {phase === "starting" && (
            <button
              type="button"
              disabled
              className="stitch-btn h-12 w-full justify-center rounded-full text-sm font-semibold text-white opacity-70"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Mic className="size-[18px]" />
              {t("voice.starting")}
            </button>
          )}
          {phase === "recording" && (
            <button
              type="button"
              onClick={stopRecording}
              className="stitch-btn h-12 w-full justify-center rounded-full text-sm font-semibold text-white hover:opacity-90"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Square className="size-[16px] fill-current" />
              {t("voice.stop")}
            </button>
          )}
          {hasRecording && (
            <>
              <button
                type="button"
                onClick={() => void transcribeRecording()}
                disabled={busy}
                className="stitch-btn stitch-accent-soft h-12 w-full justify-center rounded-full text-sm font-semibold hover:opacity-90 disabled:opacity-60"
              >
                {phase === "transcribing" ? (
                  <>
                    <span aria-hidden="true" className="inline-block size-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
                    {t("voice.transcribing")}
                  </>
                ) : (
                  <>
                    <Sparkles className="size-[18px]" />
                    {t("voice.transcribe")}
                  </>
                )}
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void startRecording()}
                  disabled={busy}
                  className="stitch-btn h-12 flex-1 justify-center rounded-full border text-sm font-medium hover:opacity-80 disabled:opacity-40"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)", color: "var(--text)" }}
                >
                  <RotateCcw className="size-4" />
                  {t("voice.retry")}
                </button>
                <button
                  type="button"
                  onClick={() => void saveRecording()}
                  disabled={busy}
                  className="stitch-btn h-12 flex-[1.4] justify-center rounded-full text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  {phase === "uploading" ? t("voice.inserting") : t("voice.insert")}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
