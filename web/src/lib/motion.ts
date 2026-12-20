/**
 * Enter motion for surfaces that appear on demand.
 *
 * Timing follows the X-sourced spec (`@Leviwoyun` / `@define_app`): a slow, natural deceleration
 * on a phone (`cubic-bezier(0.32, 0.72, 0, 1)`) and the same move at roughly two thirds of the
 * duration on a desktop, so a cached 0ms open still reads as a transition instead of a flash.
 * Small surfaces (popovers, menus) use 150ms with a tighter curve.
 *
 * The reader's own setting (`sn2.motion`, stamped on `<html data-motion>`) decides what motion
 * plays, because the app is opened on phones whose OS "remove animations" setting is on:
 * - `on` (default) — the full motion, even when the OS asks for reduced motion. The Braidlog
 *   setting wins here, so opening a note on such a phone still reads as a transition.
 * - `fade` — a 150ms opacity crossfade with no travel, for every surface.
 * - `system` — follows the OS `prefers-reduced-motion`: reduce gets the same 150ms fade, and
 *   everything else gets the full motion.
 *
 * Only `transform`/`opacity` is animated so the compositor keeps it at 60fps, and the end state is
 * committed before the animation is torn down so nothing snaps back (the flicker this replaces).
 */

/** The primary curve: an iOS-like deceleration that starts quick and settles slowly. */
export const EASE_PRIMARY = "cubic-bezier(0.32, 0.72, 0, 1)";
/** A light spring for surfaces that should feel physical. */
export const EASE_SPRING = "cubic-bezier(0.22, 1.10, 0.36, 1)";
/** Popups, dropdowns, toasts: 150ms and a curve that does not overshoot. */
export const EASE_POPOVER = "cubic-bezier(0.215, 0.61, 0.355, 1)";
export const DURATION_POPOVER = 150;
/** The fade-only path: any fade in `fade` mode, and the reduced/system-reduce fade. */
export const DURATION_REDUCED = 150;
/** The note body's own fade (full motion). One constant, so the pane and the body cannot drift. */
export const DURATION_BODY_FADE = 160;

export type MotionSetting = "on" | "fade" | "system";
export const MOTION_KEY = "sn2.motion";
export const MOTION_DEFAULT: MotionSetting = "on";
export const MOTION_SETTINGS: readonly MotionSetting[] = ["on", "fade", "system"];

export function normalizeMotionSetting(raw: string | null | undefined): MotionSetting {
  return raw === "fade" || raw === "system" ? raw : MOTION_DEFAULT;
}

/** The reader's chosen setting; anything unset or unrecognized is the default, `on`. */
export function readMotionSetting(): MotionSetting {
  if (typeof window === "undefined") return MOTION_DEFAULT;
  try {
    return normalizeMotionSetting(window.localStorage?.getItem(MOTION_KEY));
  } catch {
    return MOTION_DEFAULT;
  }
}

/** Store the setting and stamp it on `<html>` so the CSS rules follow the same choice. */
export function applyMotionSetting(setting: MotionSetting): void {
  const next = normalizeMotionSetting(setting);
  if (typeof document !== "undefined") document.documentElement.setAttribute("data-motion", next);
  if (typeof window !== "undefined") {
    try {
      window.localStorage?.setItem(MOTION_KEY, next);
    } catch {
      // private mode or full storage: the attribute still applies for this session
    }
  }
}

/** The OS-level query, untouched by the app setting. */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

/** True when the chosen setting asks for the fade-only path (150ms opacity, no travel). */
export function motionFadeOnly(): boolean {
  const setting = readMotionSetting();
  if (setting === "fade") return true;
  return setting === "system" && prefersReducedMotion();
}

function isPhone(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(max-width: 767px)").matches);
}

/**
 * Duration of a full-pane move: 350–400ms on a phone, 240–270ms on a desktop (2/3).
 * A 390px screen gets the longer end; a wide window does not need the extra 100ms of travel.
 */
export function paneDuration(): number {
  if (isPhone()) return 380;
  return 255;
}

function settle(anim: Animation): void {
  anim.finished
    .then(() => {
      try {
        anim.commitStyles();
      } catch {
        // commitStyles can refuse on a detached node; the end state is still the rendered one.
      }
      anim.cancel();
    })
    .catch(() => {
      /* a cancelled animation is not an error */
    });
}

/**
 * One-shot enter motion, on `transform`/`opacity` only so the compositor keeps it at 60fps.
 *
 * The last frame matters more than the first: `fill: "both"` holds the end state while the
 * animation finishes, then `commitStyles()` writes that same state into the element's own style
 * before enabling it, so removing the animation cannot snap the element back (the flicker this
 * replaces). `cancel()` afterwards leaves nothing running and no stale inline transform.
 *
 * In the fade-only path the travel is dropped and only a 150ms opacity fade plays.
 */
export function animateIn(
  el: Element | null,
  opts?: { from?: Keyframe; duration?: number; delay?: number; easing?: string },
): void {
  if (!el || typeof (el as HTMLElement).animate !== "function") return;
  if (motionFadeOnly()) {
    animateFade(el, DURATION_REDUCED);
    return;
  }
  const node = el as HTMLElement;
  const anim = node.animate(
    [opts?.from ?? { transform: "translateY(8px) scale(0.99)", opacity: 0 }, { transform: "translateY(0) scale(1)", opacity: 1 }],
    {
      duration: opts?.duration ?? 240,
      delay: opts?.delay ?? 0,
      easing: opts?.easing ?? EASE_SPRING,
      fill: "both",
    },
  );
  settle(anim);
}

/** The body text fades in as it is drawn (opacity only, 160ms in full motion, 150ms fade). */
export function animateBodyIn(el: Element | null): void {
  animateIn(el, { from: { opacity: 0 }, duration: DURATION_BODY_FADE, delay: 0, easing: EASE_PRIMARY });
}

/**
 * The note pane rises into place: one move on the phone (380ms) and a shorter one on desktop.
 * The body (when handed in) uses the same fade it gets when it arrives later — one timeline,
 * whether the note was cached or came off the wire.
 */
export function animateDetailIn(el: Element | null, content?: Element | null): void {
  if (!el && !content) return;
  if (motionFadeOnly()) {
    animateFade(el, DURATION_REDUCED);
    if (content) animateFade(content, DURATION_REDUCED);
    return;
  }
  animateIn(el, {
    from: isPhone() ? { opacity: 0, transform: "translateY(14px) scale(0.985)" } : { opacity: 0, transform: "translateY(8px) scale(0.995)" },
    duration: paneDuration(),
    easing: EASE_PRIMARY,
  });
  if (content) animateBodyIn(content);
}

/** Popover/dropdown entrance: 150ms, no travel beyond a few pixels, and it never overshoots. */
export function animatePopover(el: Element | null): void {
  animateIn(el, {
    from: { opacity: 0, transform: "translateY(-4px) scale(0.985)" },
    duration: DURATION_POPOVER,
    easing: EASE_POPOVER,
  });
}

/** Backdrop fade — opacity alone, so a full-screen layer never triggers layout work. */
export function animateFade(el: Element | null, duration = 200): void {
  if (!el || typeof (el as HTMLElement).animate !== "function") return;
  const fadeOnly = motionFadeOnly();
  // The fade-only path still gets its 150ms fade: an instant appearance reads as a glitch.
  const length = fadeOnly ? DURATION_REDUCED : duration;
  const anim = (el as HTMLElement).animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: length,
    easing: fadeOnly ? "linear" : EASE_POPOVER,
    fill: "both",
  });
  settle(anim);
}
