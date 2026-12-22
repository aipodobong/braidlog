/**
 * Zero-cost voice memo sheet: the browser's own Web Speech API (`ko-KR`, continuous, interim
 * results) turns speech into text, and 「새 메모로 저장」 creates an ordinary note through
 * `POST /api/v1/ingest` (no LLM, no API key, no server cost).
 *
 * The FAB's 「음성 메모」 opens this sheet. When the browser has no speech recognition (some
 * desktop Firefox builds, in-app web views) it shows a clean Korean explanation and falls back
 * to the text composer — or to the MediaRecorder audio memo when that exists. Recognition errors
 * (permission denied, network, no-speech, missing mic) each show their own Korean message.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Mic, RotateCcw, Square, X } from "lucide-react";
import type { createTranslator } from "../i18n";
import {
  appendTranscript,
  composeTranscript,
  getSpeechRecognitionCtor,
  speechErrorKey,
  type SpeechRecognitionErrorEventLike,
  type SpeechRecognitionEventLike,
  type SpeechRecognitionLike,
} from "../lib/speech-memo";

export interface SpeechMemoModalProps {
  t: ReturnType<typeof createTranslator>;
  onClose: () => void;
  /** Create the note from the recognised text. Resolves true on success. */
  onSave: (transcript: string) => Promise<boolean>;
  /** Unsupported browser / give up: close the sheet and focus the composer textarea. */
  onTextFallback: () => void;
  /** Optional audio (MediaRecorder) fallback for browsers without speech recognition. */
  onSwitchAudio?: () => void;
}

type Phase = "idle" | "listening" | "paused" | "saving" | "error" | "unsupported";

function formatTimer(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function SpeechMemoModal({ t, onClose, onSave, onTextFallback, onSwitchAudio }: SpeechMemoModalProps) {
  const titleId = useId();
  const [phase, setPhase] = useState<Phase>(() => (getSpeechRecognitionCtor() ? "idle" : "unsupported"));
  const [finalText, setFinalText] = useState("");
  const [interimText, setInterimText] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const aliveRef = useRef(true);
  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;
  const finalRef = useRef("");
  const interimRef = useRef("");
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const wantRef = useRef(false);
  const failedRef = useRef(false);
  const intentionalStopRef = useRef(false);
  const sessionStartRef = useRef(0);
  const elapsedBaseRef = useRef(0);
  const timerRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = 0;
    }
  }, []);

  const beginClock = useCallback(() => {
    if (sessionStartRef.current) return;
    sessionStartRef.current = Date.now();
    clearTimer();
    timerRef.current = window.setInterval(() => {
      if (!aliveRef.current) return;
      const next = elapsedBaseRef.current + (Date.now() - sessionStartRef.current) / 1000;
      setElapsed(next);
    }, 200);
  }, [clearTimer]);

  const endClock = useCallback(() => {
    if (sessionStartRef.current) {
      elapsedBaseRef.current += (Date.now() - sessionStartRef.current) / 1000;
      sessionStartRef.current = 0;
      setElapsed(elapsedBaseRef.current);
    }
    clearTimer();
  }, [clearTimer]);

  const detachRecognition = useCallback(() => {
    const rec = recRef.current;
    recRef.current = null;
    if (!rec) return;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    rec.onstart = null;
    try {
      rec.abort();
    } catch {
      try {
        rec.stop();
      } catch {
        // already stopped
      }
    }
  }, []);

  // Unmount: stop the microphone and the clock.
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      wantRef.current = false;
      clearTimer();
      detachRecognition();
    };
  }, [clearTimer, detachRecognition]);

  const beginListening = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setPhase("unsupported");
      return;
    }
    detachRecognition();
    setError(null);
    failedRef.current = false;
    intentionalStopRef.current = false;
    wantRef.current = true;

    let rec: SpeechRecognitionLike;
    try {
      rec = new Ctor();
    } catch {
      setError(t("voice.failed"));
      setPhase("error");
      return;
    }
    rec.lang = "ko-KR";
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event: SpeechRecognitionEventLike) => {
      if (recRef.current !== rec) return;
      let interim = "";
      let settled = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result?.[0]?.transcript ?? "";
        if (result?.isFinal) settled += text;
        else interim += text;
      }
      if (settled.trim()) {
        finalRef.current = appendTranscript(finalRef.current, settled);
        setFinalText(finalRef.current);
      }
      interimRef.current = interim;
      setInterimText(interim);
    };

    rec.onerror = (event: SpeechRecognitionErrorEventLike) => {
      if (recRef.current !== rec) return;
      const code = event?.error ?? "";
      if (code === "aborted" && intentionalStopRef.current) return;
      if (code === "aborted") return;
      if (code === "no-speech") {
        // Chrome ends the session after silence: say so and wait for 「이어 말하기」.
        wantRef.current = false;
        setError(t(speechErrorKey(code) as Parameters<typeof t>[0]));
        return;
      }
      failedRef.current = true;
      wantRef.current = false;
      setError(t(speechErrorKey(code) as Parameters<typeof t>[0]));
      setPhase("error");
    };

    rec.onend = () => {
      if (recRef.current !== rec) return;
      if (wantRef.current && !failedRef.current) {
        // `continuous` still ends after silence in Chrome; keep listening until the user stops.
        try {
          rec.start();
          return;
        } catch {
          // fall through to paused below
        }
      }
      recRef.current = null;
      endClock();
      if (phaseRef.current === "listening") setPhase("paused");
    };

    rec.onstart = () => {
      if (recRef.current !== rec) return;
      setPhase("listening");
      beginClock();
    };

    recRef.current = rec;
    try {
      rec.start();
    } catch {
      recRef.current = null;
      setError(t("voice.failed"));
      setPhase("error");
      return;
    }
    setPhase("listening");
    beginClock();
  }, [beginClock, detachRecognition, endClock, t]);

  const stopListening = useCallback(() => {
    wantRef.current = false;
    intentionalStopRef.current = true;
    const rec = recRef.current;
    recRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      rec.onstart = null;
      try {
        rec.stop();
      } catch {
        try {
          rec.abort();
        } catch {
          // ignore
        }
      }
    }
    endClock();
    setPhase("paused");
  }, [endClock]);

  const restart = () => {
    detachRecognition();
    endClock();
    wantRef.current = false;
    finalRef.current = "";
    interimRef.current = "";
    elapsedBaseRef.current = 0;
    sessionStartRef.current = 0;
    setFinalText("");
    setInterimText("");
    setElapsed(0);
    setError(null);
    beginListening();
  };

  const resume = () => {
    setError(null);
    beginListening();
  };

  const save = async () => {
    if (phaseRef.current === "saving") return;
    if (phaseRef.current === "listening") stopListening();
    const text = composeTranscript(finalRef.current, interimRef.current);
    if (!text) return;
    setError(null);
    setPhase("saving");
    const ok = await onSave(text);
    if (!aliveRef.current) return;
    if (!ok) {
      setPhase("paused");
      setError(t("voice.saveFailed"));
    }
  };

  const requestClose = () => {
    if (phaseRef.current === "saving") return;
    wantRef.current = false;
    intentionalStopRef.current = true;
    clearTimer();
    detachRecognition();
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
  }, []);

  const transcriptText = composeTranscript(finalText, interimText);
  const hasText = transcriptText.length > 0;
  const busy = phase === "saving";

  const primaryBtn =
    "stitch-btn h-12 w-full justify-center rounded-full text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50";
  const secondaryBtn =
    "stitch-btn h-12 flex-1 justify-center rounded-full border text-sm font-medium hover:opacity-80 disabled:opacity-40";

  const statusLabel =
    phase === "listening"
      ? t("voice.listening")
      : phase === "paused"
        ? t("voice.paused")
        : phase === "saving"
          ? t("voice.saving")
          : phase === "error"
            ? t("voice.errorStatus")
            : t("voice.speechIdle");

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
              {t("voice.speechHint")}
            </p>
          </div>
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={requestClose}
            disabled={busy}
            className="stitch-btn h-10 w-10 shrink-0 hover:opacity-80 disabled:opacity-40"
            style={{ color: "var(--muted)" }}
          >
            <X className="size-5" />
          </button>
        </div>

        {phase === "unsupported" ? (
          <div className="mt-4 rounded-2xl border px-4 py-5 text-center" style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}>
            <p className="text-[13px] leading-relaxed" style={{ color: "var(--text)" }}>
              {t("voice.unsupportedSpeech")}
            </p>
            <p className="mt-1.5 text-[12px] leading-relaxed" style={{ color: "var(--muted)" }}>
              {t("voice.unsupportedSpeechHint")}
            </p>
            <div className="mt-4 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  requestClose();
                  onTextFallback();
                }}
                className={primaryBtn}
                style={{ backgroundColor: "var(--accent)" }}
              >
                {t("voice.textFallback")}
              </button>
              {onSwitchAudio && (
                <button
                  type="button"
                  onClick={() => {
                    wantRef.current = false;
                    clearTimer();
                    detachRecognition();
                    onSwitchAudio();
                  }}
                  className="stitch-btn h-10 w-full justify-center rounded-full border text-[13px] font-medium hover:opacity-80"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)", color: "var(--text)" }}
                >
                  {t("voice.audioFallback")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            <div
              className="mt-4 flex flex-col items-center gap-1.5 rounded-2xl border px-3 py-4"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
            >
              <div
                className="flex items-center gap-2 text-[12px] font-medium"
                style={{ color: phase === "listening" ? "var(--accent-soft-text)" : "var(--muted)" }}
              >
                <span
                  aria-hidden="true"
                  className="size-2 rounded-full"
                  style={{ backgroundColor: phase === "listening" ? "var(--accent)" : "var(--border)" }}
                />
                {statusLabel}
              </div>
              <div className="tabular-nums text-[32px] font-semibold leading-none" style={{ fontFamily: "var(--font-display)" }}>
                {formatTimer(elapsed)}
              </div>
            </div>

            <div
              aria-live="polite"
              role="status"
              className="mt-3 min-h-[112px] max-h-[220px] overflow-y-auto whitespace-pre-wrap break-words rounded-2xl border px-3.5 py-3 text-[14px] leading-relaxed"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
            >
              {hasText ? (
                <>
                  <span>{finalText}</span>
                  {finalText && interimText ? " " : ""}
                  {interimText && (
                    <span style={{ color: "var(--muted)", fontStyle: "italic" }}>{interimText}</span>
                  )}
                </>
              ) : (
                <span className="text-[13px]" style={{ color: "var(--muted)" }}>
                  {t("voice.transcriptEmpty")}
                </span>
              )}
            </div>

            {error && (
              <p role="alert" className="mt-3 text-[12px] leading-relaxed" style={{ color: "var(--error-text)" }}>
                {error}
              </p>
            )}

            <div className="mt-4 flex flex-col gap-2">
              {(phase === "idle" || phase === "error") && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      if (phase === "error") {
                        // A fresh session after an error (e.g. network) starts from the same text.
                        beginListening();
                      } else {
                        beginListening();
                      }
                    }}
                    className={primaryBtn}
                    style={{ backgroundColor: "var(--accent)" }}
                  >
                    <Mic className="size-[18px]" />
                    {phase === "error" ? t("voice.tryAgain") : t("voice.listenStart")}
                  </button>
                  {phase === "error" && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          requestClose();
                          onTextFallback();
                        }}
                        className={secondaryBtn}
                        style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)", color: "var(--text)" }}
                      >
                        {t("voice.textFallback")}
                      </button>
                      {onSwitchAudio && (
                        <button
                          type="button"
                          onClick={() => {
                            wantRef.current = false;
                            clearTimer();
                            detachRecognition();
                            onSwitchAudio();
                          }}
                          className={secondaryBtn}
                          style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)", color: "var(--text)" }}
                        >
                          {t("voice.audioFallback")}
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
              {phase === "listening" && (
                <button type="button" onClick={stopListening} className={primaryBtn} style={{ backgroundColor: "var(--accent)" }}>
                  <Square className="size-[16px] fill-current" />
                  {t("voice.stopListening")}
                </button>
              )}
              {(phase === "paused" || phase === "saving") && (
                <>
                  <button
                    type="button"
                    onClick={() => void save()}
                    disabled={busy || !hasText}
                    className={primaryBtn}
                    style={{ backgroundColor: "var(--accent)" }}
                  >
                    {busy ? t("voice.saving") : t("voice.save")}
                  </button>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={resume}
                      disabled={busy}
                      className={secondaryBtn}
                      style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)", color: "var(--text)" }}
                    >
                      <Mic className="size-4" />
                      {t("voice.continue")}
                    </button>
                    <button
                      type="button"
                      onClick={restart}
                      disabled={busy}
                      className={secondaryBtn}
                      style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)", color: "var(--text)" }}
                    >
                      <RotateCcw className="size-4" />
                      {t("voice.again")}
                    </button>
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
