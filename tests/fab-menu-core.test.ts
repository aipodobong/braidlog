/**
 * 2026-12-23 — the bottom-right hybrid speed-dial FAB: pure timing/geometry/visibility model.
 *
 * Pins the approved hybrid spec: a stacked vertical column above the `+` (labels can never
 * collide), a springy asymmetric open (spring 360/20/1, 32ms nearest-first stagger, labels 24ms
 * behind sliding in 6px, `+` turning 135°, one pulse ring), a crisp reverse ease-in close
 * (18ms stagger, 130ms per row), the dark blurred scrim (180ms in / 120ms out) and the
 * visibility rule (list/home only; never under a modal, an input with focus, or the keyboard).
 */
import { describe, expect, it } from "vitest";
import {
  FAB_CLOSE_ITEM_MS,
  FAB_CLOSE_PLUS_MS,
  FAB_CLOSE_STAGGER_MS,
  FAB_FADE_CLOSE_MS,
  FAB_FADE_OPEN_MS,
  FAB_ITEM_COUNT,
  FAB_ITEM_SCALE_FROM,
  FAB_ITEM_SIZE_PX,
  FAB_ITEM_SPACING_PX,
  FAB_LABEL_DELAY_MS,
  FAB_LABEL_GAP_PX,
  FAB_LABEL_HEIGHT_PX,
  FAB_LABEL_SLIDE_PX,
  FAB_OPEN_SPRING,
  FAB_OPEN_STAGGER_MS,
  FAB_PULSE_MS,
  FAB_PULSE_OPACITY,
  FAB_PULSE_SCALE_FROM,
  FAB_PULSE_SCALE_TO,
  FAB_ROTATE_DEG,
  FAB_SCRIM_BLUR_PX,
  FAB_SCRIM_COLOR,
  FAB_SCRIM_IN_MS,
  FAB_SCRIM_OUT_MS,
  appendToDraft,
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
} from "../web/src/lib/fab-menu-core";

describe("FAB hybrid motion spec — constants", () => {
  it("pins the asymmetric timing: springy 32ms open, crisp 18ms reverse close", () => {
    expect(FAB_OPEN_STAGGER_MS).toBe(32);
    expect(FAB_CLOSE_STAGGER_MS).toBe(18);
    expect(FAB_CLOSE_STAGGER_MS).toBeLessThan(FAB_OPEN_STAGGER_MS);
    expect(FAB_LABEL_DELAY_MS).toBe(24);
    expect(FAB_LABEL_SLIDE_PX).toBe(6);
    expect(FAB_CLOSE_ITEM_MS).toBe(130);
    expect(FAB_CLOSE_PLUS_MS).toBe(130);
    expect(FAB_ROTATE_DEG).toBe(135);
  });

  it("uses the approved spring 360 / 20 / 1 and the dark blurred scrim timings", () => {
    expect(FAB_OPEN_SPRING).toEqual({ stiffness: 360, damping: 20, mass: 1 });
    expect(FAB_SCRIM_IN_MS).toBe(180);
    expect(FAB_SCRIM_OUT_MS).toBe(120);
    expect(FAB_SCRIM_IN_MS).toBeGreaterThan(FAB_SCRIM_OUT_MS);
    expect(FAB_SCRIM_COLOR).toBe("rgba(10, 12, 24, 0.62)");
    expect(FAB_SCRIM_BLUR_PX).toBe(6);
    expect(FAB_FADE_OPEN_MS).toBe(150);
    expect(FAB_FADE_CLOSE_MS).toBe(120);
  });

  it("opens the pulse ring once: scale 0.85 → 1.45, opacity 0.6 → 0 over 420ms", () => {
    expect(FAB_PULSE_MS).toBe(420);
    expect(FAB_PULSE_SCALE_FROM).toBe(0.85);
    expect(FAB_PULSE_SCALE_TO).toBe(1.45);
    expect(FAB_PULSE_OPACITY).toBe(0.6);
    expect(fabPulseScale(0)).toBeCloseTo(0.85, 6);
    expect(fabPulseScale(1)).toBeCloseTo(1.45, 6);
    expect(fabPulseOpacity(0)).toBeCloseTo(0.6, 6);
    expect(fabPulseOpacity(1)).toBeCloseTo(0, 6);
    let prev = -1;
    for (let p = 0; p <= 1; p += 0.1) {
      const s = fabPulseScale(p);
      expect(s).toBeGreaterThanOrEqual(prev);
      prev = s;
      expect(fabPulseOpacity(p)).toBeLessThanOrEqual(0.6);
    }
    // the ring spreads quickly at first (ease-out) while its opacity fades evenly
    expect(fabPulseScale(0.5)).toBeGreaterThan((0.85 + 1.45) / 2);
    expect(fabPulseOpacity(0.5)).toBeCloseTo(0.3, 6);
  });

  it("eases in on close: starts slowly, ends fast, never leaves [0,1]", () => {
    expect(easeInCubic(0.5)).toBeLessThan(0.5);
    expect(easeInCubic(1)).toBeCloseTo(1, 6);
    expect(easeInQuad(0.5)).toBeCloseTo(0.25, 6);
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(clamp01(-2)).toBe(0);
    expect(clamp01(2)).toBe(1);
  });
});

describe("FAB hybrid open spring 360/20/1", () => {
  it("overshoots with a lively pop (~13%) and settles to 1 within ~700ms", () => {
    let state: SpringState = { x: 0, v: 0 };
    let peak = 0;
    let settledAt = -1;
    const dt = 1 / 60;
    for (let ms = 16; ms <= 1000; ms += 16) {
      state = stepSpring(state, 1, FAB_OPEN_SPRING, dt);
      if (state.x > peak) peak = state.x;
      if (settledAt < 0 && springSettled(state, 1)) settledAt = ms;
    }
    expect(peak).toBeGreaterThan(1.1);
    expect(peak).toBeLessThan(1.18);
    expect(settledAt).toBeGreaterThan(400);
    expect(settledAt).toBeLessThan(720);
    expect(state.x).toBeCloseTo(1, 1);
  });

  it("reaches the target once around ~120ms then pops past it by ~190ms", () => {
    // 60fps: 8 frames in (128ms) the spring has just crossed 1; the peak lands in the 11–13 frame range.
    let state: SpringState = { x: 0, v: 0 };
    let crossedAt = -1;
    let peakFrame = -1;
    let peak = 0;
    for (let f = 1; f <= 30; f += 1) {
      state = stepSpring(state, 1, FAB_OPEN_SPRING, 1 / 60);
      if (crossedAt < 0 && state.x >= 1) crossedAt = f;
      if (state.x > peak) {
        peak = state.x;
        peakFrame = f;
      }
    }
    expect(crossedAt).toBeGreaterThanOrEqual(7);
    expect(crossedAt).toBeLessThanOrEqual(10);
    expect(peakFrame).toBeGreaterThanOrEqual(10);
    expect(peakFrame).toBeLessThanOrEqual(14);
    expect(peak).toBeGreaterThan(1.1);
  });

  it("stays inside ±1% of the target once it has settled", () => {
    let state: SpringState = { x: 0, v: 0 };
    for (let i = 0; i < 120; i += 1) state = stepSpring(state, 1, FAB_OPEN_SPRING, 1 / 60);
    expect(Math.abs(state.x - 1)).toBeLessThan(0.01);
  });

  it("is frame-rate independent (60fps vs 30fps reach the same place at the same time)", () => {
    let a: SpringState = { x: 0, v: 0 };
    let b: SpringState = { x: 0, v: 0 };
    for (let i = 0; i < 24; i += 1) a = stepSpring(a, 1, FAB_OPEN_SPRING, 1 / 60); // 400ms
    for (let i = 0; i < 12; i += 1) b = stepSpring(b, 1, FAB_OPEN_SPRING, 1 / 30); // 400ms
    expect(a.x).toBeCloseTo(b.x, 1);
    expect(Math.abs(a.x - b.x)).toBeLessThan(0.05);
  });

  it("moves on the very first frame (not a snap)", () => {
    const state = stepSpring({ x: 0, v: 0 }, 1, FAB_OPEN_SPRING, 1 / 60);
    expect(state.x).toBeGreaterThan(0.01);
    expect(state.x).toBeLessThan(0.3);
  });

  it("scales rows 0.72 → 1.0 (popping past 1) and fades them in past halfway", () => {
    expect(FAB_ITEM_SCALE_FROM).toBe(0.72);
    expect(fabItemScale(0)).toBeCloseTo(0.72, 5);
    expect(fabItemScale(1)).toBeCloseTo(1, 5);
    expect(fabItemScale(1.05)).toBeGreaterThan(1);
    expect(fabItemScale(0.5)).toBeCloseTo(0.86, 5);
    expect(fabItemOpacity(0)).toBe(0);
    expect(fabItemOpacity(0.55)).toBe(1);
    expect(fabItemOpacity(1.05)).toBe(1);
  });

  it("slides labels in 6px from the right (q=0 → 6px, q=1 → 0)", () => {
    expect(fabLabelSlideX(0)).toBe(6);
    expect(fabLabelSlideX(1)).toBe(0);
    expect(fabLabelSlideX(0.5)).toBe(3);
    expect(fabLabelSlideX(2)).toBe(0);
  });
});

describe("FAB hybrid geometry — one vertical column above the + trigger", () => {
  it("stacks 4 items straight up on the trigger's centre axis, 60px apart", () => {
    expect(FAB_ITEM_COUNT).toBe(4);
    expect(FAB_ITEM_SPACING_PX).toBeGreaterThanOrEqual(58);
    expect(FAB_ITEM_SPACING_PX).toBeLessThanOrEqual(62);
    const offsets = Array.from({ length: FAB_ITEM_COUNT }, (_, i) => fabItemOffset(i));
    for (const off of offsets) {
      expect(off.x).toBe(0); // perfectly aligned with the `+` centre axis
      expect(off.y).toBeLessThan(0); // all above the trigger
    }
    // bottom row (빠른 검색) is 60px above the trigger centre; top row (새 글) 240px above
    expect(offsets[3].y).toBe(-FAB_ITEM_SPACING_PX);
    expect(offsets[2].y).toBe(-2 * FAB_ITEM_SPACING_PX);
    expect(offsets[1].y).toBe(-3 * FAB_ITEM_SPACING_PX);
    expect(offsets[0].y).toBe(-4 * FAB_ITEM_SPACING_PX);
    // each later row sits closer to the trigger
    for (let i = 0; i < FAB_ITEM_COUNT - 1; i += 1) {
      expect(offsets[i + 1].y - offsets[i].y).toBe(FAB_ITEM_SPACING_PX);
      expect(offsets[i + 1].y).toBeGreaterThan(offsets[i].y);
    }
  });

  it("keeps a comfortable gap between the 44px circles (no overlap)", () => {
    for (let i = 0; i < FAB_ITEM_COUNT - 1; i += 1) {
      const a = fabItemOffset(i);
      const b = fabItemOffset(i + 1);
      const gap = Math.abs(a.y - b.y) - FAB_ITEM_SIZE_PX;
      expect(gap).toBeGreaterThanOrEqual(10); // ≥10px of air between rows
    }
  });

  it("keeps every row and label inside a 390×844 phone viewport (trigger centre at y=796)", () => {
    const triggerCentreY = 844 - 20 - 28; // bottom 20px + half of the 56px trigger
    const half = FAB_ITEM_SIZE_PX / 2;
    for (let i = 0; i < FAB_ITEM_COUNT; i += 1) {
      const off = fabItemOffset(i);
      const top = triggerCentreY + off.y - half;
      const bottom = triggerCentreY + off.y + half;
      expect(top).toBeGreaterThanOrEqual(0);
      expect(bottom).toBeLessThanOrEqual(844);
      // label pill (26px tall, centred on its row) also stays on screen
      expect(triggerCentreY + off.y - FAB_LABEL_HEIGHT_PX / 2).toBeGreaterThan(0);
    }
  });

  it("never lets a label pill touch a row circle or another label (any locale width)", () => {
    const half = FAB_ITEM_SIZE_PX / 2;
    for (const pillWidth of [70, 110]) {
      for (let i = 0; i < FAB_ITEM_COUNT; i += 1) {
        const me = fabItemOffset(i);
        const right = me.x - half - FAB_LABEL_GAP_PX; // pill right edge, 8px left of the circle
        const box = {
          left: right - pillWidth,
          right,
          top: me.y - FAB_LABEL_HEIGHT_PX / 2,
          bottom: me.y + FAB_LABEL_HEIGHT_PX / 2,
        };
        // the pill ends before every circle starts (all circles span x ∈ [-22, 22])
        expect(box.right).toBeLessThan(-half + 0.001);
        for (let j = 0; j < FAB_ITEM_COUNT; j += 1) {
          const o = fabItemOffset(j);
          const ix = Math.min(box.right, o.x + half) - Math.max(box.left, o.x - half);
          const iy = Math.min(box.bottom, o.y + half) - Math.max(box.top, o.y - half);
          expect(ix > 0 && iy > 0, `label ${i} overlaps row ${j}`).toBe(false);
        }
        // sibling labels 60px apart vertically never collide (26px pill)
        for (let j = 0; j < FAB_ITEM_COUNT; j += 1) {
          if (j === i) continue;
          const other = fabItemOffset(j);
          expect(Math.abs(other.y - me.y)).toBeGreaterThan(FAB_LABEL_HEIGHT_PX);
        }
      }
    }
  });

  it("staggers open nearest-first (bottom row leaves first) and close in reverse (top first)", () => {
    expect(fabOpenDelay(3)).toBe(0);
    expect(fabOpenDelay(2)).toBe(FAB_OPEN_STAGGER_MS);
    expect(fabOpenDelay(1)).toBe(2 * FAB_OPEN_STAGGER_MS);
    expect(fabOpenDelay(0)).toBe(3 * FAB_OPEN_STAGGER_MS);
    expect(fabCloseDelay(0)).toBe(0);
    expect(fabCloseDelay(1)).toBe(FAB_CLOSE_STAGGER_MS);
    expect(fabCloseDelay(2)).toBe(2 * FAB_CLOSE_STAGGER_MS);
    expect(fabCloseDelay(3)).toBe(3 * FAB_CLOSE_STAGGER_MS);
    // the close of the last row finishes well inside half a second
    expect(fabCloseDelay(3) + FAB_CLOSE_ITEM_MS).toBeLessThan(300);
  });
});

describe("FAB visibility rule — list/home only", () => {
  const base = {
    listVisible: true,
    readOnly: false,
    modalOpen: false,
    composerFull: false,
    editableFocused: false,
    keyboardOpen: false,
  };

  it("shows on the list/home screen", () => {
    expect(fabVisible(base)).toBe(true);
  });

  it("hides inside a note / graph / stats, while read-only, or when composer is full screen", () => {
    expect(fabVisible({ ...base, listVisible: false })).toBe(false);
    expect(fabVisible({ ...base, readOnly: true })).toBe(false);
    expect(fabVisible({ ...base, composerFull: true })).toBe(false);
  });

  it("hides over a modal/drawer/menu, while typing, and when the phone keyboard is up", () => {
    expect(fabVisible({ ...base, modalOpen: true })).toBe(false);
    expect(fabVisible({ ...base, editableFocused: true })).toBe(false);
    expect(fabVisible({ ...base, keyboardOpen: true })).toBe(false);
  });
});

describe("appendToDraft", () => {
  it("starts clean when the composer is empty", () => {
    expect(appendToDraft("", "block")).toBe("block");
    expect(appendToDraft("   \n", "block")).toBe("block");
  });

  it("keeps what was already typed and puts the block in its own paragraph", () => {
    expect(appendToDraft("이미 쓴 글", "block")).toBe("이미 쓴 글\n\nblock");
    expect(appendToDraft("이미 쓴 글\n", "block")).toBe("이미 쓴 글\n\nblock");
  });
});
