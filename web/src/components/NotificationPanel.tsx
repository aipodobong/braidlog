/**
 * 알림 설정 — the phone-notification panel.
 *
 * It is deliberately three controls, in the order a person needs them: the switch, what the switch
 * sends (filter), and a test that proves it works. The message under the controls says why nothing
 * can be turned on when the server has no VAPID keys or the browser refused permission, instead of
 * leaving a dead button.
 */

import { useEffect, useRef } from "react";
import { Bell, BellOff, Send, X } from "lucide-react";
import type { createTranslator } from "../i18n";
import { usePushSettings, type PushFilter } from "../hooks/usePushSettings";

export interface NotificationPanelProps {
  open: boolean;
  onClose: () => void;
  t: ReturnType<typeof createTranslator>;
  token: string;
  readOnly?: boolean;
}

const FILTER_LABEL: Record<PushFilter, Parameters<ReturnType<typeof createTranslator>>[0]> = {
  all: "notify.filterAll",
  agents: "notify.filterAgents",
  comments: "notify.filterComments",
};

export function NotificationPanel({ open, onClose, t, token, readOnly }: NotificationPanelProps) {
  const push = usePushSettings(token, open);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, open]);

  if (!open) return null;

  const errorText = () => {
    switch (push.error) {
      case "unsupported":
        return t("notify.unsupported");
      case "denied":
        return t("notify.denied");
      case "notConfigured":
        return t("notify.notConfigured");
      default:
        return push.error ? `${t("notify.notConfigured")} (${push.error})` : null;
    }
  };
  const message = push.notice === "subscribed" ? t("notify.subscribed") : push.notice === "unsubscribed" ? t("notify.unsubscribed") : push.notice === "testSent" ? t("notify.testSent") : null;
  const unavailable = readOnly || !push.supported || !push.configured;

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
        aria-label={t("notify.title")}
        className="flex w-full max-w-md flex-col overflow-hidden rounded-t-2xl border shadow-2xl sm:rounded-2xl"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
      >
        <header className="flex items-center justify-between gap-2 border-b px-4 py-3" style={{ borderColor: "var(--border)" }}>
          <span className="flex items-center gap-2 text-sm font-bold">
            <Bell className="size-4" />
            {t("notify.title")}
          </span>
          <button type="button" onClick={onClose} aria-label={t("common.close")} className="stitch-btn h-8 w-8">
            <X className="size-4" />
          </button>
        </header>

        <div className="flex flex-col gap-3 px-4 py-4 text-[13px]">
          <p style={{ color: "var(--muted)" }}>{t("notify.desc")}</p>

          <button
            type="button"
            disabled={push.busy || unavailable || readOnly}
            onClick={() => void (push.subscribed ? push.disable() : push.enable())}
            className="stitch-btn flex h-10 items-center justify-center gap-2 text-sm font-semibold disabled:opacity-50"
            style={push.subscribed ? undefined : { backgroundColor: "var(--accent)", color: "#fff" }}
          >
            {push.subscribed ? <BellOff className="size-4" /> : <Bell className="size-4" />}
            {push.subscribed ? t("notify.disable") : t("notify.enable")}
          </button>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold" style={{ color: "var(--muted)" }}>
              {t("notify.filter")}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(FILTER_LABEL) as PushFilter[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  disabled={!push.subscribed || push.busy}
                  onClick={() => void push.setFilter(value)}
                  aria-pressed={push.filter === value}
                  className={`stitch-btn h-9 px-3 text-xs disabled:opacity-40 ${push.filter === value ? "stitch-accent-soft font-semibold" : ""}`}
                >
                  {t(FILTER_LABEL[value])}
                </button>
              ))}
            </div>
            <span className="text-[11px]" style={{ color: "var(--muted)" }}>
              {t("notify.selfNote")}
            </span>
          </div>

          <button
            type="button"
            disabled={!push.subscribed || push.busy}
            onClick={() => void push.sendTest()}
            className="stitch-btn flex h-9 items-center justify-center gap-2 text-xs disabled:opacity-40"
          >
            <Send className="size-3.5" />
            {t("notify.test")}
          </button>

          {message ? (
            <p className="rounded-xl px-3 py-2 text-xs stitch-accent-soft" role="status">
              {message}
            </p>
          ) : null}
          {errorText() ? (
            <p className="rounded-xl px-3 py-2 text-xs" role="alert" style={{ backgroundColor: "var(--surface-2)", color: "var(--muted)" }}>
              {errorText()}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
