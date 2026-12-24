/**
 * Bottom-right hybrid speed-dial FAB ("jjambbong" dial).
 *
 * Four actions stack straight up in one vertical column above the corner trigger
 * (새 글 · 음성 메모 · 사진·파일 · 빠른 검색): a 44px glass circle on the trigger's centre axis
 * with a dark-glass pill label to its left, 60px centre-to-centre, so no label can collide with
 * another row. Rows are closest-to-the-trigger at the bottom, farthest (새 글) at the top.
 *
 * The motion runs on `requestAnimationFrame` with a damped spring (see `lib/fab-menu-core.ts`)
 * instead of CSS transitions: the reader's phone keeps the OS "remove animations" flag on, and a
 * CSS-only dial would snap open. The app's own `sn2.motion` setting still decides — `on` (default)
 * plays the full motion even under OS reduced motion; `fade` / `system`+reduce gets a 150ms
 * opacity-only crossfade with no travel, scale, rotation or pulse. Only `transform` / `opacity`
 * are written per frame (no layout reads).
 *
 * Open: spring 360/20/1 (~13% overshoot), nearest row first 32ms apart, scale 0.72 → 1.0, labels
 * trail by 24ms sliding in 6px from the right, the `+` turns 0° → 135°, and a single accent pulse
 * ring spreads out of the trigger (scale 0.85 → 1.45, opacity 0.6 → 0). Close: reverse order,
 * 18ms stagger, 130ms ease-in with no overshoot. Scrim: dark blur, 180ms in / 120ms out.
 *
 * The component owns no workspace state: App passes the four action callbacks and a `hidden`
 * flag. Visibility (list/home only, never over a modal, never under the keyboard) is combined
 * here with the caller's `hidden`.
 */
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ImagePlus, Mic, PenLine, Plus, Search } from "lucide-react";
import type { createTranslator } from "../i18n";
import { motionFadeOnly } from "../lib/motion";
import { useBackLayer } from "../lib/back-stack";
import {
  FAB_CLOSE_ITEM_MS,
  FAB_CLOSE_PLUS_MS,
  FAB_FADE_CLOSE_MS,
  FAB_FADE_OPEN_MS,
  FAB_ITEM_COUNT,
  FAB_LABEL_DELAY_MS,
  FAB_LABEL_GAP_PX,
  FAB_LABEL_SLIDE_PX,
  FAB_OPEN_SPRING,
  FAB_PULSE_MS,
  FAB_ROTATE_DEG,
  FAB_SCRIM_BLUR_PX,
  FAB_SCRIM_COLOR,
  FAB_SCRIM_IN_MS,
  FAB_SCRIM_OUT_MS,
  clamp01,
  easeInCubic,
  easeInQuad,
  easeOutCubic,
  fabCloseDelay,
  fabItemOffset,
  fabItemOpacity,
  fabItemScale,
  fabLabelSlideX,
  fabOpenDelay,
  fabPulseOpacity,
  fabPulseScale,
  fabVisible,
  springSettled,
  stepSpring,
  type SpringState,
} from "../lib/fab-menu-core";

export interface FabMenuProps {
  t: ReturnType<typeof createTranslator>;
  /** True when the screen context says the FAB must not be shown (note open, modal, etc.). */
  hidden: boolean;
  onNewNote: () => void;
  onVoiceMemo: () => void;
  onAttach: () => void;
  onQuickSearch: () => void;
}

interface ItemEngine {
  x: number;
  v: number;
  labelX: number;
  labelV: number;
  from: number;
  labelFrom: number;
}

interface Engine {
  start: number;
  last: number;
  fadeOnly: boolean;
  items: ItemEngine[];
  angle: { x: number; v: number; from: number };
  scrim: number;
  scrimFrom: number;
  opacity: number;
  opacityFrom: number;
  /** Pulse ring progress 0 → 1 (1 = finished / hidden). */
  pulse: number;
}

type Phase = "closed" | "opening" | "open" | "closing";

function makeEngine(): Engine {
  return {
    start: 0,
    last: 0,
    fadeOnly: false,
    items: Array.from({ length: FAB_ITEM_COUNT }, () => ({ x: 0, v: 0, labelX: 0, labelV: 0, from: 0, labelFrom: 0 })),
    angle: { x: 0, v: 0, from: 0 },
    scrim: 0,
    scrimFrom: 0,
    opacity: 0,
    opacityFrom: 0,
    pulse: 1,
  };
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return (el as HTMLElement).isContentEditable === true;
}

/** Keyboard is up when the visual viewport lost >120px on a phone-sized window. */
function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return;
    const update = () => {
      const phone = window.matchMedia?.("(max-width: 767px)").matches ?? false;
      setOpen(phone && window.innerHeight - vv.height > 120);
    };
    update();
    vv.addEventListener("resize", update);
    window.addEventListener("resize", update);
    return () => {
      vv.removeEventListener("resize", update);
      window.removeEventListener("resize", update);
    };
  }, []);
  return open;
}

/** True while an input / textarea / contenteditable holds focus (typing, or phone keyboard). */
function useEditableFocused(): boolean {
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    let timer = 0;
    const sync = () => setFocused(isEditableElement(document.activeElement));
    const onFocusIn = (event: FocusEvent) => setFocused(isEditableElement(event.target as Element | null));
    const onFocusOut = () => {
      // focusout fires before the next focusin; read activeElement on the next tick.
      window.clearTimeout(timer);
      timer = window.setTimeout(sync, 0);
    };
    sync();
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);
  return focused;
}

export function FabMenu({ t, hidden, onNewNote, onVoiceMemo, onAttach, onQuickSearch }: FabMenuProps) {
  const menuId = useId();
  const keyboardOpen = useKeyboardOpen();
  const editableFocused = useEditableFocused();
  const visible = fabVisible({
    listVisible: !hidden,
    readOnly: false,
    modalOpen: false,
    composerFull: false,
    editableFocused,
    keyboardOpen,
  });

  const actions = [
    { id: "new", label: t("fab.newNote"), Icon: PenLine, run: onNewNote },
    { id: "voice", label: t("fab.voice"), Icon: Mic, run: onVoiceMemo },
    { id: "attach", label: t("fab.attach"), Icon: ImagePlus, run: onAttach },
    { id: "search", label: t("fab.search"), Icon: Search, run: onQuickSearch },
  ];

  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const plusRef = useRef<HTMLSpanElement | null>(null);
  const pulseRef = useRef<HTMLSpanElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const slotRefs = useRef<Array<HTMLDivElement | null>>([]);
  const scaleRefs = useRef<Array<HTMLDivElement | null>>([]);
  const itemBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const labelRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const phaseRef = useRef<Phase>("closed");
  const openRef = useRef(false);
  const rafRef = useRef(0);
  const engineRef = useRef<Engine>(makeEngine());
  const frameRef = useRef<(now: number) => void>(() => {});

  const paint = useCallback(() => {
    const eng = engineRef.current;
    for (let i = 0; i < FAB_ITEM_COUNT; i += 1) {
      const item = eng.items[i];
      const slot = slotRefs.current[i];
      const scaleWrap = scaleRefs.current[i];
      const label = labelRefs.current[i];
      const off = fabItemOffset(i);
      if (slot) {
        slot.style.transform = `translate3d(0px, ${(off.y * item.x).toFixed(2)}px, 0)`;
      }
      if (scaleWrap) {
        const opacity = eng.fadeOnly ? eng.opacity : fabItemOpacity(item.x);
        scaleWrap.style.opacity = clamp01(opacity).toFixed(3);
        scaleWrap.style.transform = `scale(${(eng.fadeOnly ? 1 : fabItemScale(item.x)).toFixed(4)})`;
      }
      if (label) {
        const q = eng.fadeOnly ? eng.opacity : item.labelX;
        const labelOpacity = eng.fadeOnly ? eng.opacity : clamp01(q * 1.6);
        const tx = eng.fadeOnly ? 0 : fabLabelSlideX(q);
        label.style.opacity = clamp01(labelOpacity).toFixed(3);
        label.style.transform = `translate3d(${tx.toFixed(2)}px, 0px, 0) translateY(-50%)`;
      }
    }
    if (plusRef.current) plusRef.current.style.transform = `rotate(${eng.angle.x.toFixed(2)}deg)`;
    if (scrimRef.current) scrimRef.current.style.opacity = clamp01(eng.fadeOnly ? eng.opacity : eng.scrim).toFixed(3);
    if (pulseRef.current) {
      pulseRef.current.style.opacity = fabPulseOpacity(eng.pulse).toFixed(3);
      pulseRef.current.style.transform = `scale(${fabPulseScale(eng.pulse).toFixed(4)})`;
    }
  }, []);

  const schedule = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame((now) => {
      rafRef.current = 0;
      frameRef.current(now);
    });
  }, []);

  const frame = (now: number) => {
    const eng = engineRef.current;
    const phase = phaseRef.current;
    if (phase !== "opening" && phase !== "closing") return;
    if (!eng.last) eng.last = now;
    const elapsed = now - eng.start;
    const dt = Math.max(0.001, Math.min(0.04, (now - eng.last) / 1000));
    eng.last = now;
    let allDone = true;

    if (eng.fadeOnly) {
      const total = phase === "opening" ? FAB_FADE_OPEN_MS : FAB_FADE_CLOSE_MS;
      const tl = clamp01(elapsed / total);
      eng.opacity =
        phase === "opening"
          ? eng.opacityFrom + (1 - eng.opacityFrom) * easeOutCubic(tl)
          : eng.opacityFrom * (1 - easeInQuad(tl));
      if (tl < 1) allDone = false;
    } else if (phase === "opening") {
      for (let i = 0; i < FAB_ITEM_COUNT; i += 1) {
        const item = eng.items[i];
        const e = elapsed - fabOpenDelay(i);
        if (e <= 0) {
          if (!springSettled(item, 1)) allDone = false;
          if (!springSettled({ x: item.labelX, v: item.labelV }, 1)) allDone = false;
          continue;
        }
        const cur: SpringState = { x: item.x, v: item.v };
        if (springSettled(cur, 1)) {
          item.x = 1;
          item.v = 0;
        } else {
          const next = stepSpring(cur, 1, FAB_OPEN_SPRING, dt);
          item.x = next.x;
          item.v = next.v;
          if (!springSettled(next, 1)) allDone = false;
        }
        const le = e - FAB_LABEL_DELAY_MS;
        if (le <= 0) {
          allDone = false;
        } else {
          const lcur: SpringState = { x: item.labelX, v: item.labelV };
          if (springSettled(lcur, 1)) {
            item.labelX = 1;
            item.labelV = 0;
          } else {
            const lnext = stepSpring(lcur, 1, FAB_OPEN_SPRING, dt);
            item.labelX = lnext.x;
            item.labelV = lnext.v;
            if (!springSettled(lnext, 1)) allDone = false;
          }
        }
      }
      const aCur: SpringState = { x: eng.angle.x, v: eng.angle.v };
      if (springSettled(aCur, FAB_ROTATE_DEG)) {
        eng.angle.x = FAB_ROTATE_DEG;
        eng.angle.v = 0;
      } else {
        const aNext = stepSpring(aCur, FAB_ROTATE_DEG, FAB_OPEN_SPRING, dt);
        eng.angle.x = aNext.x;
        eng.angle.v = aNext.v;
        if (!springSettled(aNext, FAB_ROTATE_DEG)) allDone = false;
      }
      const st = clamp01(elapsed / FAB_SCRIM_IN_MS);
      eng.scrim = eng.scrimFrom + (1 - eng.scrimFrom) * easeOutCubic(st);
      if (st < 1) allDone = false;
      eng.pulse = clamp01(elapsed / FAB_PULSE_MS);
      if (eng.pulse < 1) allDone = false;
    } else {
      // closing: fast reverse ease-in, reverse stagger (top row first), no overshoot.
      for (let i = 0; i < FAB_ITEM_COUNT; i += 1) {
        const item = eng.items[i];
        const tl = clamp01((elapsed - fabCloseDelay(i)) / FAB_CLOSE_ITEM_MS);
        item.x = item.from * (1 - easeInCubic(tl));
        item.labelX = item.labelFrom * (1 - easeInQuad(tl));
        if (tl < 1) allDone = false;
      }
      const at = clamp01(elapsed / FAB_CLOSE_PLUS_MS);
      eng.angle.x = eng.angle.from * (1 - easeInCubic(at));
      if (at < 1) allDone = false;
      const st = clamp01(elapsed / FAB_SCRIM_OUT_MS);
      eng.scrim = eng.scrimFrom * (1 - easeInQuad(st));
      if (st < 1) allDone = false;
    }

    // Safety net: never leave the loop running forever.
    if (elapsed > 1500) allDone = true;

    if (allDone) {
      if (phase === "opening") {
        for (const item of eng.items) {
          item.x = 1;
          item.v = 0;
          item.labelX = 1;
          item.labelV = 0;
        }
        eng.angle.x = FAB_ROTATE_DEG;
        eng.angle.v = 0;
        eng.scrim = 1;
        eng.opacity = 1;
        eng.pulse = 1;
        phaseRef.current = "open";
        paint();
      } else {
        for (const item of eng.items) {
          item.x = 0;
          item.v = 0;
          item.labelX = 0;
          item.labelV = 0;
        }
        eng.angle.x = 0;
        eng.angle.v = 0;
        eng.scrim = 0;
        eng.opacity = 0;
        eng.pulse = 1;
        phaseRef.current = "closed";
        paint();
        setOpen(false);
        setMounted(false);
      }
      return;
    }
    paint();
    schedule();
  };
  frameRef.current = frame;

  const beginOpen = () => {
    const eng = engineRef.current;
    eng.fadeOnly = motionFadeOnly();
    eng.start = performance.now();
    eng.last = eng.start;
    eng.opacityFrom = eng.opacity;
    // The scrim fades in from wherever it is now (0 after a finished close) — not from the
    // previous close's starting value, or a re-open would snap the dark scrim back to 1.
    eng.scrimFrom = eng.scrim;
    if (eng.fadeOnly) {
      for (const item of eng.items) {
        item.x = 1;
        item.v = 0;
        item.labelX = 1;
        item.labelV = 0;
      }
      eng.angle.x = FAB_ROTATE_DEG;
      eng.angle.v = 0;
      eng.scrim = 1;
      eng.pulse = 1;
    } else {
      eng.pulse = 0;
    }
    phaseRef.current = "opening";
    setMounted(true);
    setOpen(true);
    openRef.current = true;
    try {
      navigator.vibrate?.(10);
    } catch {
      // Vibration is a nicety; a browser without it still opens the dial.
    }
    paint();
    schedule();
  };

  const beginClose = (returnFocus = false) => {
    const phase = phaseRef.current;
    if (phase === "closed" || phase === "closing") return;
    const eng = engineRef.current;
    eng.fadeOnly = motionFadeOnly();
    eng.start = performance.now();
    eng.last = eng.start;
    eng.opacityFrom = eng.opacity;
    for (const item of eng.items) {
      item.from = item.x;
      item.labelFrom = item.labelX;
    }
    eng.angle.from = eng.angle.x;
    eng.scrimFrom = eng.scrim;
    eng.pulse = 1;
    if (eng.fadeOnly) {
      for (const item of eng.items) {
        item.x = 1;
        item.labelX = 1;
      }
      eng.angle.x = FAB_ROTATE_DEG;
      eng.scrim = 1;
    }
    phaseRef.current = "closing";
    setOpen(false);
    openRef.current = false;
    if (returnFocus) triggerRef.current?.focus();
    schedule();
  };

  const snapClosed = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    const eng = engineRef.current;
    eng.start = 0;
    eng.last = 0;
    eng.opacity = 0;
    eng.opacityFrom = 0;
    eng.scrim = 0;
    eng.scrimFrom = 0;
    eng.angle.x = 0;
    eng.angle.v = 0;
    eng.angle.from = 0;
    eng.pulse = 1;
    for (const item of eng.items) {
      item.x = 0;
      item.v = 0;
      item.labelX = 0;
      item.labelV = 0;
      item.from = 0;
      item.labelFrom = 0;
    }
    phaseRef.current = "closed";
    openRef.current = false;
    setOpen(false);
    setMounted(false);
  }, []);

  // Hidden (note opened, keyboard up, modal open…) → snap shut at once, no exit animation.
  useEffect(() => {
    if (hidden && phaseRef.current !== "closed") snapClosed();
  }, [hidden, snapClosed]);

  // Phone Back while the dial is open: close the dial only (never leave the app). The layer is
  // registered while the dial is on screen; closing it from the UI (scrim · Escape · an action)
  // pops the shared back-stack sentinel so no ghost history entry is left behind.
  useBackLayer("fab", open && visible, () => beginClose(true));

  // Escape closes the dial and hands focus back to the trigger.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      beginClose(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const onTriggerClick = () => {
    if (phaseRef.current === "opening" || phaseRef.current === "open") beginClose();
    else beginOpen();
  };

  const runAction = (index: number) => {
    const action = actions[index];
    // Close first, then run immediately: the attach action's file input must stay inside the
    // click's user activation, or mobile browsers refuse to open the picker.
    beginClose();
    action.run();
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    const buttons = itemBtnRefs.current.filter(Boolean) as HTMLButtonElement[];
    if (buttons.length === 0) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const nextIndex = current === -1 ? (step > 0 ? 0 : buttons.length - 1) : (current + step + buttons.length) % buttons.length;
      buttons[nextIndex]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      buttons[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      buttons[buttons.length - 1]?.focus();
    }
  };

  if (!visible) return null;

  return (
    <>
      {mounted && (
        <div
          ref={scrimRef}
          aria-hidden="true"
          data-braidlog-fab-scrim=""
          onClick={() => beginClose()}
          className="fixed inset-0 z-30"
          style={{
            backgroundColor: FAB_SCRIM_COLOR,
            backdropFilter: `blur(${FAB_SCRIM_BLUR_PX}px)`,
            WebkitBackdropFilter: `blur(${FAB_SCRIM_BLUR_PX}px)`,
            opacity: 0,
            pointerEvents: open ? "auto" : "none",
            willChange: "opacity",
          }}
        />
      )}
      <div
        data-braidlog-fab=""
        className="sn2-fab fixed z-40 h-14 w-14"
        style={{
          right: "calc(16px + env(safe-area-inset-right, 0px))",
          bottom: "calc(20px + env(safe-area-inset-bottom, 0px))",
        }}
      >
        <span
          ref={pulseRef}
          aria-hidden="true"
          data-braidlog-fab-pulse=""
          className="pointer-events-none absolute inset-0 rounded-full"
          style={{
            border: "2px solid color-mix(in srgb, var(--accent) 78%, white)",
            boxShadow: "0 0 22px 2px color-mix(in srgb, var(--accent) 52%, transparent)",
            opacity: 0,
            transform: "scale(0.85)",
            willChange: "transform, opacity",
          }}
        />
        <button
          ref={triggerRef}
          type="button"
          aria-label={open ? t("fab.close") : t("fab.open")}
          aria-expanded={open}
          aria-haspopup="menu"
          // Only while the menu element exists: a closed FAB used to point aria-controls at an id
          // that was not in the DOM (the 2026-12-25 a11y scan's one dangling reference).
          aria-controls={open ? menuId : undefined}
          data-braidlog-fab-trigger=""
          onClick={onTriggerClick}
          className="grid h-14 w-14 cursor-pointer place-items-center rounded-full text-white transition-transform duration-150 ease-out active:scale-90"
          style={{
            backgroundColor: "var(--accent)",
            border: "1px solid color-mix(in srgb, var(--accent) 72%, white)",
            boxShadow:
              "0 12px 26px -10px color-mix(in srgb, var(--accent) 62%, transparent), 0 4px 10px rgba(0,0,0,0.28)",
          }}
        >
          <span
            ref={plusRef}
            aria-hidden="true"
            className="grid place-items-center"
            style={{ transform: "rotate(0deg)", willChange: "transform" }}
          >
            <Plus className="size-6" strokeWidth={2.25} />
          </span>
        </button>

        {mounted && (
          <div
            id={menuId}
            role="menu"
            aria-label={t("fab.menu")}
            onKeyDown={onMenuKeyDown}
            className="pointer-events-none absolute inset-0"
          >
            {actions.map((action, index) => {
              const Icon = action.Icon;
              return (
                <div
                  key={action.id}
                  ref={(el) => {
                    slotRefs.current[index] = el;
                  }}
                  data-braidlog-fab-slot={action.id}
                  className="absolute left-1/2 top-1/2 h-11 w-11"
                  style={{
                    marginLeft: -22,
                    marginTop: -22,
                    transform: "translate3d(0px, 0px, 0)",
                    willChange: "transform",
                  }}
                >
                  <div
                    ref={(el) => {
                      scaleRefs.current[index] = el;
                    }}
                    data-braidlog-fab-scale={action.id}
                    className="h-11 w-11"
                    style={{
                      transform: "scale(0.72)",
                      opacity: 0,
                      willChange: "transform, opacity",
                    }}
                  >
                    <button
                      ref={(el) => {
                        itemBtnRefs.current[index] = el;
                      }}
                      type="button"
                      role="menuitem"
                      tabIndex={open ? 0 : -1}
                      data-braidlog-fab-action={action.id}
                      onClick={() => runAction(index)}
                      className="relative grid h-11 w-11 cursor-pointer place-items-center rounded-full border transition-transform duration-150 ease-out hover:scale-[1.06] active:scale-[0.92]"
                      style={{
                        backgroundColor: "color-mix(in srgb, var(--surface) 82%, transparent)",
                        borderColor: "color-mix(in srgb, var(--accent) 48%, var(--border))",
                        color: "var(--text)",
                        boxShadow:
                          "0 10px 22px -10px color-mix(in srgb, var(--accent) 58%, transparent), 0 3px 8px rgba(0,0,0,0.36), inset 0 1px 0 rgba(255,255,255,0.08)",
                        backdropFilter: "blur(10px)",
                        WebkitBackdropFilter: "blur(10px)",
                        pointerEvents: open ? "auto" : "none",
                      }}
                    >
                      <Icon className="size-[18px]" strokeWidth={2} aria-hidden="true" />
                      <span
                        ref={(el) => {
                          labelRefs.current[index] = el;
                        }}
                        className="absolute top-1/2 whitespace-nowrap rounded-full px-3 py-1.5 text-[12.5px] font-medium leading-none"
                        style={{
                          right: "100%",
                          marginRight: FAB_LABEL_GAP_PX,
                          backgroundColor: "rgba(13, 16, 32, 0.86)",
                          border: "1px solid rgba(158, 148, 255, 0.30)",
                          color: "#eef0ff",
                          boxShadow: "0 6px 16px -6px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.06)",
                          backdropFilter: "blur(8px)",
                          WebkitBackdropFilter: "blur(8px)",
                          opacity: 0,
                          transform: `translate3d(${FAB_LABEL_SLIDE_PX}px, 0px, 0) translateY(-50%)`,
                          willChange: "transform, opacity",
                        }}
                      >
                        {action.label}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
