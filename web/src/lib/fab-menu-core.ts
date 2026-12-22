/**
 * Pure model for the bottom-right hybrid speed-dial FAB on Braidlog.
 *
 * Kept free of React so the timing, the stacked-column geometry, the pulse ring and the
 * visibility rule are unit-testable from the contract suite (`tests/fab-menu-core.test.ts`).
 *
 * Layout (hybrid — the "jjambbong" speed dial): the four actions stack straight up in one
 * vertical column above the `+` trigger, on the trigger's centre axis. Each row is a 44px
 * circular icon with a dark-glass pill label to its left, so labels can never collide with a
 * neighbouring button (the quarter-arc fan did). Rows are 60px centre-to-centre; the bottom row
 * (빠른 검색) is nearest the trigger and the top row (새 글) is farthest.
 *
 * Motion (JS `requestAnimationFrame`, NOT CSS transitions — the reader's phone keeps the OS
 * "remove animations" flag on, so a CSS-only menu would snap open). The app's own `sn2.motion`
 * setting still decides: `on` (default) plays the full motion even under OS reduced motion;
 * `fade` / `system`+reduce gets a 150ms opacity-only crossfade, no travel, scale, rotation or
 * pulse (`motionFadeOnly()`).
 *
 * Asymmetric feel, approved 2026-12-23:
 *  - open (~240ms): one spring for every row (stiffness 360, damping 20, mass 1 → ζ≈0.53, a
 *    springy pop of ~13% overshoot); rows leave nearest-first, 32ms apart; the icon scales
 *    0.72 → 1.0 on the same spring; the label trails its row by 24ms, sliding in 6px from the
 *    right while fading in; the `+` turns 0° → 135° on the same spring.
 *  - close (~130ms per row, no wait): crisp ease-in, no overshoot, reverse order (top row
 *    folds first, 18ms apart).
 *  - scrim: rgba(10, 12, 24, 0.62) + backdrop blur 6px, 180ms in / 120ms out.
 *  - pulse ring: one wave from the trigger on open — scale 0.85 → 1.45, opacity 0.6 → 0.
 */

export const FAB_ITEM_COUNT = 4;

/** The circular action button (px), and the label pill geometry beside it. */
export const FAB_ITEM_SIZE_PX = 44;
export const FAB_LABEL_GAP_PX = 8;
export const FAB_LABEL_HEIGHT_PX = 26;

/** Centre-to-centre spacing of the stacked rows (px); row `i` sits `(count - i)` steps above. */
export const FAB_ITEM_SPACING_PX = 60;

/** The `+` turns this many degrees into an × on the open spring. */
export const FAB_ROTATE_DEG = 135;

/** The icon scales from this value up to 1 on the open spring. */
export const FAB_ITEM_SCALE_FROM = 0.72;

/** Open: spacing between rows leaving, nearest (bottom row) first, in ms. */
export const FAB_OPEN_STAGGER_MS = 32;
/** Close: tighter reverse stagger (top row first), in ms. */
export const FAB_CLOSE_STAGGER_MS = 18;
/** Labels trail their row by this many ms on open, sliding in from the right. */
export const FAB_LABEL_DELAY_MS = 24;
export const FAB_LABEL_SLIDE_PX = 6;

export const FAB_CLOSE_ITEM_MS = 130;
export const FAB_CLOSE_PLUS_MS = 130;
export const FAB_SCRIM_IN_MS = 180;
export const FAB_SCRIM_OUT_MS = 120;

/** The dark blurred scrim behind the open menu — separates the dial from the list (RPG menu). */
export const FAB_SCRIM_COLOR = "rgba(10, 12, 24, 0.62)";
export const FAB_SCRIM_BLUR_PX = 6;

/** One-shot pulse ring from the trigger on open: scale 0.85 → 1.45, opacity 0.6 → 0. */
export const FAB_PULSE_MS = 420;
export const FAB_PULSE_SCALE_FROM = 0.85;
export const FAB_PULSE_SCALE_TO = 1.45;
export const FAB_PULSE_OPACITY = 0.6;

/** Opacity-only timeline for `motionFadeOnly()` (matches motion.ts's 150ms fade). */
export const FAB_FADE_OPEN_MS = 150;
export const FAB_FADE_CLOSE_MS = 120;

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
}

/**
 * Damped spring for the open move — stiffness 360, damping 20, mass 1.
 * ω₀ ≈ 19.0 rad/s, ζ ≈ 0.53 → ~13% overshoot and a visibly settled pose within ~300ms:
 * a lively pop (the approved hybrid dial), not the tight 5% spring of the old arc.
 */
export const FAB_OPEN_SPRING: SpringConfig = { stiffness: 360, damping: 20, mass: 1 };

export interface SpringState {
  x: number;
  v: number;
}

export function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/** Semi-implicit Euler with fixed sub-steps, so the result is frame-rate independent. */
export function stepSpring(
  state: SpringState,
  target: number,
  cfg: SpringConfig = FAB_OPEN_SPRING,
  dtSeconds: number,
): SpringState {
  const h = Math.max(0, Math.min(dtSeconds, 0.04));
  if (h === 0) return { x: state.x, v: state.v };
  const steps = Math.max(1, Math.ceil(h / (1 / 240)));
  const sub = h / steps;
  let { x, v } = state;
  const k = cfg.stiffness;
  const c = cfg.damping;
  const m = cfg.mass || 1;
  for (let i = 0; i < steps; i += 1) {
    const a = (-k * (x - target) - c * v) / m;
    v += a * sub;
    x += v * sub;
  }
  return { x, v };
}

/** True when a spring has come to rest on its target (used to end the rAF loop). */
export function springSettled(state: SpringState, target = 1): boolean {
  return Math.abs(state.x - target) < 0.0015 && Math.abs(state.v) < 0.02;
}

/** Ease-out cubic: scrim fade-in, fade-only open, pulse spread. */
export function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - (1 - c) ** 3;
}

/** Ease-in quadratic: scrim fade-out, label fold-back. */
export function easeInQuad(t: number): number {
  const c = clamp01(t);
  return c * c;
}

/** Ease-in cubic: the crisp fold-back of the rows and the `×` rotation. */
export function easeInCubic(t: number): number {
  const c = clamp01(t);
  return c * c * c;
}

/**
 * Offset from the trigger centre to row `index`, in CSS pixels (screen coords: +y is down).
 *
 * One vertical column on the trigger's centre axis (`x === 0`): index 0 (새 글) is the top row,
 * the last index (빠른 검색) sits one step (60px) above the trigger centre.
 */
export function fabItemOffset(index: number, count = FAB_ITEM_COUNT): { x: number; y: number } {
  const clamped = Math.max(0, Math.min(count - 1, index));
  return { x: 0, y: -(count - clamped) * FAB_ITEM_SPACING_PX };
}

/** Open delay for row `index` (ms): the bottom row nearest the trigger leaves first. */
export function fabOpenDelay(index: number, count = FAB_ITEM_COUNT): number {
  return (count - 1 - Math.max(0, Math.min(count - 1, index))) * FAB_OPEN_STAGGER_MS;
}

/** Close delay for row `index` (ms): the reverse of the open order — the top row folds first. */
export function fabCloseDelay(index: number, count = FAB_ITEM_COUNT): number {
  return Math.max(0, Math.min(count - 1, index)) * FAB_CLOSE_STAGGER_MS;
}

/** Row opacity from its spring progress: fully visible a little past halfway out. */
export function fabItemOpacity(x: number): number {
  return clamp01(x / 0.55);
}

/** Row scale from its spring progress: 0.72 at the trigger centre → 1 in the column (pops past 1). */
export function fabItemScale(x: number): number {
  return FAB_ITEM_SCALE_FROM + (1 - FAB_ITEM_SCALE_FROM) * x;
}

/** Label offset from its resting spot (px): starts 6px to the right and slides left to 0. */
export function fabLabelSlideX(q: number): number {
  return (1 - clamp01(q)) * FAB_LABEL_SLIDE_PX;
}

/** Pulse ring scale for progress 0→1: 0.85 → 1.45, quick at first then easing out. */
export function fabPulseScale(progress: number): number {
  return FAB_PULSE_SCALE_FROM + (FAB_PULSE_SCALE_TO - FAB_PULSE_SCALE_FROM) * easeOutCubic(progress);
}

/** Pulse ring opacity for progress 0→1: 0.6 → 0 (linear fade while the ring spreads). */
export function fabPulseOpacity(progress: number): number {
  return FAB_PULSE_OPACITY * (1 - clamp01(progress));
}

/** Add an action to the composer draft, separated from any text already typed. */
export function appendToDraft(previous: string, block: string): string {
  const trimmed = previous.replace(/\s+$/, "");
  const incoming = block.replace(/^\s+/, "");
  return trimmed ? `${trimmed}\n\n${incoming}` : incoming;
}

export interface FabVisibilityInput {
  /** The note list / home screen is the screen on display (note pane, graph, activity, stats off). */
  listVisible: boolean;
  readOnly: boolean;
  /** Any modal, drawer or menu overlay is open. */
  modalOpen: boolean;
  composerFull: boolean;
  /** An input/textarea/contenteditable holds focus (typing, or the phone keyboard is up). */
  editableFocused: boolean;
  /** The visual viewport shrank on a phone because the soft keyboard rose. */
  keyboardOpen: boolean;
}

/**
 * The FAB lives on the list/home screen only: never inside a note editor, never over a modal,
 * never under the on-screen keyboard. Hiding is immediate (no exit animation).
 */
export function fabVisible(v: FabVisibilityInput): boolean {
  if (!v.listVisible || v.readOnly || v.modalOpen || v.composerFull) return false;
  if (v.editableFocused || v.keyboardOpen) return false;
  return true;
}
