/**
 * 아바타 설정 — one face per person and agent, chosen by the person who runs the workspace.
 *
 * Three ways in, for each row: a photo from the device (cropped to 128×128 and encoded in the
 * browser — see `lib/avatar-image.ts`), an emoji, or "reset" back to the official mark /
 * deterministic picture. Everything goes through `PUT`/`DELETE /api/v1/avatars/:actor`, so a
 * stored face is the server's, not this tab's, and every open screen redraws from the same map.
 */

import { useEffect, useRef, useState } from "react";
import { ImagePlus, RotateCcw, Smile, X } from "lucide-react";
import type { createTranslator, Locale } from "../i18n";
import { actorName } from "../lib/actor";
import type { AvatarActor } from "../lib/avatar-actors";
import { officialAvatarId, officialAvatarLabel } from "../lib/avatar-icons";
import { avatarValueFor, resetAvatar, saveAvatar } from "../lib/avatars";
import { makeAvatarDataUrl } from "../lib/avatar-image";
import { Avatar } from "./Avatar";

export interface AvatarSettingsModalProps {
  open: boolean;
  onClose: () => void;
  t: ReturnType<typeof createTranslator>;
  locale: Locale;
  token: string;
  actors: AvatarActor[];
}

/** A short, useful palette: faces, people, work, nature and the agents' own marks. */
const EMOJI_CHOICES = [
  "🌱", "🌿", "🍀", "🌞", "🌙", "⭐", "✨", "🔥",
  "🐣", "🐤", "🐥", "🐬", "🦊", "🐧", "🐻", "🦉",
  "📚", "📝", "🗂️", "🧭", "🔧", "🛠️", "💡", "🎯",
  "☕", "🍵", "🍎", "🎈", "🎨", "🎧", "💎", "🧩",
];

export function AvatarSettingsModal({ open, onClose, t, locale, token, actors }: AvatarSettingsModalProps) {
  const [busyActor, setBusyActor] = useState<string | null>(null);
  const [emojiFor, setEmojiFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Every open starts from a clean slate: an error from the last visit is not news.
  useEffect(() => {
    if (open) {
      setError(null);
      setSavedAt(null);
      setEmojiFor(null);
      setBusyActor(null);
    }
  }, [open]);

  if (!open) return null;

  const errorText = (code: string, status: number): string => {
    if (code === "avatar_too_large") return t("avatar.tooLarge");
    if (code === "avatar_forbidden" || code === "forbidden_read_only_token" || status === 403) return t("avatar.forbidden");
    if (code === "demo_read_only") return t("avatar.demoReadOnly");
    if (status === 401) return t("error.unauthorized");
    if (code === "avatar_decode_failed") return t("avatar.uploadFailed");
    return t("avatar.failed");
  };

  const apply = async (actor: string, value: string): Promise<void> => {
    if (busyActor) return;
    setBusyActor(actor);
    setError(null);
    const result = await saveAvatar(token, actor, value);
    setBusyActor(null);
    if (!result.ok) {
      setError(errorText(result.code, result.status));
      return;
    }
    setSavedAt(actor);
    setEmojiFor(null);
  };

  const reset = async (actor: string): Promise<void> => {
    if (busyActor) return;
    setBusyActor(actor);
    setError(null);
    const result = await resetAvatar(token, actor);
    setBusyActor(null);
    if (!result.ok) {
      setError(errorText(result.code, result.status));
      return;
    }
    setSavedAt(actor);
    setEmojiFor(null);
  };

  const pickFile = async (actor: string, file: File | null | undefined): Promise<void> => {
    if (!file) return;
    if (!/^image\//i.test(file.type)) {
      setError(t("avatar.uploadFailed"));
      return;
    }
    setBusyActor(actor);
    setError(null);
    let dataUrl: string;
    try {
      dataUrl = await makeAvatarDataUrl(file);
    } catch (err) {
      setBusyActor(null);
      setError(errorText(err instanceof Error ? err.message : "avatar_failed", 0));
      return;
    }
    const result = await saveAvatar(token, actor, dataUrl);
    setBusyActor(null);
    if (!result.ok) {
      setError(errorText(result.code, result.status));
      return;
    }
    setSavedAt(actor);
    setEmojiFor(null);
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("avatar.title")}
        className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border shadow-2xl sm:rounded-2xl"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
      >
        <div className="flex items-start justify-between gap-3 border-b px-4 py-3.5" style={{ borderColor: "var(--border)" }}>
          <div className="min-w-0">
            <h2 className="text-[15px] font-bold tracking-wide">{t("avatar.title")}</h2>
            <p className="mt-0.5 text-xs" style={{ color: "var(--muted)" }}>
              {t("avatar.hint")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            className="stitch-btn grid size-9 shrink-0 place-items-center hover:opacity-80"
          >
            <X className="size-4" />
          </button>
        </div>

        {error && (
          <p role="alert" className="mx-4 mt-3 rounded-xl px-3 py-2 text-xs" style={{ backgroundColor: "var(--accent-soft)", color: "var(--error-text, var(--fg))" }}>
            {error}
          </p>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {actors.length === 0 && (
            <p className="px-3 py-6 text-center text-xs" style={{ color: "var(--muted)" }}>
              {t("avatar.empty")}
            </p>
          )}
          {actors.map((actor) => {
            const current = avatarValueFor(actor.id) ?? avatarValueFor(actorName(actor.id));
            const busy = busyActor === actor.id;
            const emojiOpen = emojiFor === actor.id;
            const official = officialAvatarId(actorName(actor.id));
            return (
              <div key={actor.id} className="rounded-xl px-2 py-2">
                <div className="flex items-center gap-3">
                  <span className="relative">
                    <Avatar name={actor.id} kind={actor.kind} size={36} />
                    {busy && (
                      <span className="absolute inset-0 grid place-items-center rounded-full bg-black/40 text-[10px] text-white">…</span>
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-semibold">{actorName(actor.id)}</span>
                      {actor.me && (
                        <span className="rounded-full px-1.5 py-0.5 text-[10px]" style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent-soft-text, var(--fg))" }}>
                          {t("avatar.me")}
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[11px]" style={{ color: "var(--muted)" }}>
                      {official
                        ? officialAvatarLabel(official, locale)
                        : actor.kind === "agent"
                          ? t("avatar.agent")
                          : t("avatar.human")}
                      {savedAt === actor.id ? ` · ${t("avatar.saved")}` : ""}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <input
                      ref={(node) => {
                        fileRefs.current[actor.id] = node;
                      }}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={(event) => {
                        void pickFile(actor.id, event.target.files?.[0]);
                        event.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => fileRefs.current[actor.id]?.click()}
                      aria-label={t("avatar.photo")}
                      title={t("avatar.photo")}
                      className="stitch-btn grid size-9 place-items-center hover:opacity-80 disabled:opacity-40"
                    >
                      <ImagePlus className="size-4" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setEmojiFor(emojiOpen ? null : actor.id)}
                      aria-label={t("avatar.emoji")}
                      aria-expanded={emojiOpen}
                      title={t("avatar.emoji")}
                      className={`stitch-btn grid size-9 place-items-center hover:opacity-80 disabled:opacity-40 ${emojiOpen ? "stitch-accent-soft" : ""}`}
                    >
                      <Smile className="size-4" />
                    </button>
                    <button
                      type="button"
                      disabled={busy || !current}
                      onClick={() => void reset(actor.id)}
                      aria-label={t("avatar.reset")}
                      title={t("avatar.reset")}
                      className="stitch-btn grid size-9 place-items-center hover:opacity-80 disabled:opacity-30"
                    >
                      <RotateCcw className="size-4" />
                    </button>
                  </div>
                </div>

                {emojiOpen && (
                  <div
                    className="mt-2 grid grid-cols-8 gap-1 rounded-xl border p-1.5"
                    style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}
                  >
                    {EMOJI_CHOICES.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        disabled={busy}
                        onClick={() => void apply(actor.id, `emoji:${emoji}`)}
                        className="grid h-9 place-items-center rounded-lg text-lg hover:opacity-80"
                        aria-label={`${t("avatar.emoji")} ${emoji}`}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <p className="border-t px-4 py-2.5 text-[11px] leading-relaxed" style={{ borderColor: "var(--border)", color: "var(--muted)" }}>
          {t("avatar.photoHint")}
        </p>
      </div>
    </div>
  );
}
