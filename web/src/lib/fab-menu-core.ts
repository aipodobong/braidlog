/**
 * Pure model for the bottom-right RPG radial FAB (speed-dial) on Braidlog.
 *
 * Kept free of React so the timing, the arc geometry and the visibility rule are unit-testable
 * from the contract suite (`tests/fab-menu-core.test.ts`).
 *
 * Motion reference (researched 2026-12-22): the "Stealth UI speed dial" + "Capture Motion radial
 * menu" + Motion Primitives / Motion `react-radial-menu` patterns agree on the same shape:
 *  - open: a staggered spring, nearest item first, 35–45ms apart, ~5% overshoot then settle;
 *  - close: roughly half the open time, reverse order, ease-in, no overshoot;
 *  - the `+` rotates 45° into `×` on the same spring;
 *  - scrim fades in 200ms and out 140ms; labels trail their button by ~40ms from 8px.
 *
 * The user's phone has the OS "remove animations" setting on (`prefers-reduced-motion: reduce`),
 * so the motion is driven by `requestAnimationFrame` in JS (not CSS transitions gated by that
 * media query). The app's own motion setting (`sn2.motion`, cf. af64e3f) decides: `on` (default)
 * plays the full rAF spring even when the OS asks for reduced motion; `fade` or `system`+reduce
 * gets a short opacity-only crossfade with no travel, scale or rotation (`motionFadeOnly()`).
 */

export const FAB_ITEM_COUNT = 4;

/** Radius from the FAB centre to the item centres (px). 44px items + a comfortable touch gap. */
export const FAB_RADIUS_PX = 128;

/** The circular action button (px) and the small pill label sits this far left of it. */
export const FAB_ITEM_SIZE_PX = 44;
export const FAB_LABEL_GAP_PX = 8;
export const FAB_LABEL_HEIGHT_PX = 22;

/**
 * A quarter-arc quarter fan in the bottom-right corner: screen angles (0° right, 90° down,
 * 180° left, 270° up). Item 0 sits straight above the FAB and the last one straight to its left,
 * reading clockwise from "new note" up top down to "search" on the left.
 */
export const FAB_ARC_START_DEG = 268;
export const FAB_ARC_END_DEG = 184;

/** Open: spacing between the items leaving, in ms (the 35–45ms sweet spot). */
export const FAB_OPEN_STAGGER_MS = 38;
/** Close: tighter reverse stagger, in ms (reverse order). */
export const FAB_CLOSE_STAGGER_MS = 20;
/** Labels trail their button by this many ms on open (from 8px to the side). */
export const FAB_LABEL_DELAY_MS = 40;

export const FAB_CLOSE_ITEM_MS = 170;
export const FAB_CLOSE_PLUS_MS = 180;
export const FAB_SCRIM_IN_MS = 200;
export const FAB_SCRIM_OUT_MS = 140;

/** Opacity-only timeline for `motionFadeOnly()` (matches motion.ts's 150ms fade). */
export const FAB_FADE_OPEN_MS = 150;
export const FAB_FADE_CLOSE_MS = 120;

export const FAB_ROTATE_DEG = 45;

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
}

/**
 * Damped spring for the open move — stiffness 420, damping 28, mass 1.
 * ω₀ ≈ 20.5 rad/s, ζ ≈ 0.68 → a ≈5.3% overshoot and a settle around 300ms: a visible pop that
 * does not wobble on a tight arc. (Motion / Stealth UI use the same "snappy" family.)
 */
export const FAB_OPEN_SPRING: SpringConfig = { stiffness: 420, damping: 28, mass: 1 };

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

/** Ease-out cubic: scrim fade-in, fade-only open. */
export function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - (1 - c) ** 3;
}

/** Ease-in quadratic: scrim fade-out, label fold-back. */
export function easeInQuad(t: number): number {
  const c = clamp01(t);
  return c * c;
}

/** Ease-in cubic: the quick fold-back of the items and the `×` rotation. */
export function easeInCubic(t: number): number {
  const c = clamp01(t);
  return c * c * c;
}

/** Angle (degrees) of item `index` on the fan arc. */
export function fabItemAngle(index: number, count = FAB_ITEM_COUNT): number {
  if (count <= 1) return FAB_ARC_START_DEG;
  const clamped = Math.max(0, Math.min(count - 1, index));
  return FAB_ARC_START_DEG + ((FAB_ARC_END_DEG - FAB_ARC_START_DEG) * clamped) / (count - 1);
}

/** Offset from the FAB centre to item `index` in CSS pixels (screen coords: +y is down). */
export function fabItemOffset(
  index: number,
  radius = FAB_RADIUS_PX,
  count = FAB_ITEM_COUNT,
): { x: number; y: number } {
  const rad = (fabItemAngle(index, count) * Math.PI) / 180;
  return { x: Math.cos(rad) * radius, y: Math.sin(rad) * radius };
}

/** Item opacity from its spring progress: fully visible a little past halfway out. */
export function fabItemOpacity(x: number): number {
  return clamp01(x / 0.55);
}

/** Item scale from its spring progress: 0.8 at the centre → 1 on the arc (slight pop past 1). */
export function fabItemScale(x: number): number {
  return 0.8 + 0.2 * x;
}

/**
 * Vertical nudge (px) for each item's left-hand label pill.
 *
 * On a quarter fan the top two buttons sit only ~17px apart vertically, so the top item's label
 * (which runs left from its own circle) would be hidden behind the button below-left. This
 * returns the offset that lifts that pill clear of the neighbour (all other items get 0). The
 * pill is anchored at the button's vertical centre + this shift; `paint` applies it together with
 * the `-50%` centring translate.
 */
export function fabLabelShiftY(index: number, count = FAB_ITEM_COUNT, radius = FAB_RADIUS_PX): number {
  const me = fabItemOffset(index, radius, count);
  const half = FAB_ITEM_SIZE_PX / 2;
  const labelRight = me.x - half - FAB_LABEL_GAP_PX;
  let shift = 0;
  for (let j = 0; j < count; j += 1) {
    if (j === index) continue;
    const other = fabItemOffset(j, radius, count);
    const otherLeft = other.x - half;
    const otherRight = other.x + half;
    // The pill is 45–90px wide depending on locale and runs left from `labelRight`; it can only
    // cross a neighbour that sits to the left of this button horizontally.
    if (labelRight > otherLeft + 1 && labelRight - 200 < otherRight) {
      const top = me.y + shift - FAB_LABEL_HEIGHT_PX / 2;
      const bottom = me.y + shift + FAB_LABEL_HEIGHT_PX / 2;
      if (bottom > other.y - half && top < other.y + half) {
        // Lift just enough to clear the neighbour with a 4px gap.
        shift -= bottom - (other.y - half) + 4;
      }
    }
  }
  return shift;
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
