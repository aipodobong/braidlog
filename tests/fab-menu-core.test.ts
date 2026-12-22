/**
 * 2026-12-22 — the bottom-right RPG radial FAB: pure timing/geometry/visibility model.
 *
 * Pins the animation spec that the briefing settled on: a damped spring open (≈5% overshoot,
 * settles ~300ms), 35–45ms open stagger, a quicker reverse ease-in close, the quarter-arc
 * geometry for 4 items, and the visibility rule (list/home only; never under a modal, an input
 * with focus, or the phone keyboard).
 */
import { describe, expect, it } from "vitest";
import {
  FAB_ARC_END_DEG,
  FAB_ARC_START_DEG,
  FAB_CLOSE_ITEM_MS,
  FAB_CLOSE_PLUS_MS,
  FAB_CLOSE_STAGGER_MS,
  FAB_ITEM_COUNT,
  FAB_ITEM_SIZE_PX,
  FAB_LABEL_GAP_PX,
  FAB_LABEL_HEIGHT_PX,
  FAB_OPEN_SPRING,
  FAB_OPEN_STAGGER_MS,
  FAB_RADIUS_PX,
  FAB_ROTATE_DEG,
  FAB_SCRIM_IN_MS,
  FAB_SCRIM_OUT_MS,
  appendToDraft,
  clamp01,
  easeInCubic,
  easeInQuad,
  easeOutCubic,
  fabItemAngle,
  fabItemOffset,
  fabItemOpacity,
  fabItemScale,
  fabLabelShiftY,
  fabVisible,
  springSettled,
  stepSpring,
  type SpringState,
} from "../web/src/lib/fab-menu-core";

describe("FAB motion spec — rAF spring / stagger / close", () => {
  it("open stagger sits in the 35–45ms sweet spot and close is tighter and reverse", () => {
    expect(FAB_OPEN_STAGGER_MS).toBeGreaterThanOrEqual(35);
    expect(FAB_OPEN_STAGGER_MS).toBeLessThanOrEqual(45);
    expect(FAB_CLOSE_STAGGER_MS).toBeGreaterThan(0);
    expect(FAB_CLOSE_STAGGER_MS).toBeLessThan(FAB_OPEN_STAGGER_MS);
  });

  it("the close is roughly half the open move and eases in without overshoot", () => {
    expect(FAB_CLOSE_ITEM_MS).toBeLessThan(260);
    expect(FAB_CLOSE_PLUS_MS).toBeLessThan(260);
    expect(FAB_SCRIM_IN_MS).toBeGreaterThan(FAB_SCRIM_OUT_MS);
    // ease-in: starts slowly, ends fast; never leaves [0,1]
    expect(easeInCubic(0.5)).toBeLessThan(0.5);
    expect(easeInCubic(1)).toBeCloseTo(1, 6);
    expect(easeInQuad(0.5)).toBeCloseTo(0.25, 6);
  });

  it("the open spring overshoots a little (~3–8%) and settles to 1 within ~400ms", () => {
    let state: SpringState = { x: 0, v: 0 };
    let peak = 0;
    let settledAt = -1;
    const dt = 1 / 60;
    for (let ms = 16; ms <= 1000; ms += 16) {
      state = stepSpring(state, 1, FAB_OPEN_SPRING, dt);
      if (state.x > peak) peak = state.x;
      if (settledAt < 0 && springSettled(state, 1)) settledAt = ms;
    }
    expect(peak).toBeGreaterThan(1.03);
    expect(peak).toBeLessThan(1.08);
    expect(settledAt).toBeGreaterThan(150);
    expect(settledAt).toBeLessThan(450);
    expect(state.x).toBeCloseTo(1, 1);
  });

  it("stays inside ±5% of the target once it has settled", () => {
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

  it("moves on the very first frames (not a snap) and the label trails its button", () => {
    let state: SpringState = { x: 0, v: 0 };
    state = stepSpring(state, 1, FAB_OPEN_SPRING, 1 / 60);
    expect(state.x).toBeGreaterThan(0.01);
    expect(state.x).toBeLessThan(0.3);
    expect(FAB_ROTATE_DEG).toBe(45);
  });

  it("helpers clamp opacity/scale predictably", () => {
    expect(clamp01(-2)).toBe(0);
    expect(clamp01(2)).toBe(1);
    expect(fabItemOpacity(0)).toBe(0);
    expect(fabItemOpacity(0.55)).toBe(1);
    expect(fabItemOpacity(1.05)).toBe(1);
    expect(fabItemScale(0)).toBeCloseTo(0.8, 5);
    expect(fabItemScale(1)).toBeCloseTo(1, 5);
    expect(fabItemScale(1.05)).toBeGreaterThan(1);
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
  });
});

describe("FAB quarter-arc geometry (4 items, thumb reach from the bottom-right corner)", () => {
  it("fans 4 items across the up-left quarter arc at one radius", () => {
    expect(FAB_ITEM_COUNT).toBe(4);
    expect(FAB_ARC_START_DEG).toBeGreaterThan(180);
    expect(FAB_ARC_START_DEG).toBeLessThan(280);
    expect(FAB_ARC_END_DEG).toBeGreaterThan(170);
    expect(FAB_ARC_END_DEG).toBeLessThan(200);
    const offsets = Array.from({ length: FAB_ITEM_COUNT }, (_, i) => fabItemOffset(i));
    // every item is up-left of the FAB centre, on the same radius
    for (const off of offsets) {
      expect(off.x).toBeLessThan(0);
      expect(off.y).toBeLessThan(0);
      expect(Math.hypot(off.x, off.y)).toBeCloseTo(FAB_RADIUS_PX, 4);
    }
    // item 0 is at the top, the last one is to the left
    expect(offsets[0].y).toBeLessThan(-120);
    expect(Math.abs(offsets[0].x)).toBeLessThan(20);
    expect(offsets[3].x).toBeLessThan(-120);
    expect(Math.abs(offsets[3].y)).toBeLessThan(20);
  });

  it("keeps a touch gap between neighbouring 44px buttons", () => {
    const a = fabItemOffset(0);
    const b = fabItemOffset(1);
    const gap = Math.hypot(a.x - b.x, a.y - b.y);
    expect(gap).toBeGreaterThan(44 + 6); // > one item diameter + a visible gap
  });

  it("is sorted: each later item sits further left on the fan", () => {
    for (let i = 0; i < FAB_ITEM_COUNT - 1; i += 1) {
      expect(fabItemOffset(i).x).toBeGreaterThan(fabItemOffset(i + 1).x);
      expect(fabItemAngle(i)).toBeGreaterThan(fabItemAngle(i + 1));
    }
  });

  it("nudges only the top label up so no pill is hidden behind another button", () => {
    const shifts = Array.from({ length: FAB_ITEM_COUNT }, (_, i) => fabLabelShiftY(i));
    expect(shifts[0]).toBeLessThan(-10);
    expect(shifts.slice(1)).toEqual([0, 0, 0]);

    const half = FAB_ITEM_SIZE_PX / 2;
    for (let i = 0; i < FAB_ITEM_COUNT; i += 1) {
      const me = fabItemOffset(i);
      const right = me.x - half - FAB_LABEL_GAP_PX;
      // A wide (90px) pill for the longest locale; a narrower one only reduces the box.
      const box = {
        left: right - 90,
        right,
        top: me.y + shifts[i] - FAB_LABEL_HEIGHT_PX / 2,
        bottom: me.y + shifts[i] + FAB_LABEL_HEIGHT_PX / 2,
      };
      for (let j = 0; j < FAB_ITEM_COUNT; j += 1) {
        if (j === i) continue;
        const o = fabItemOffset(j);
        const ix = Math.min(box.right, o.x + half) - Math.max(box.left, o.x - half);
        const iy = Math.min(box.bottom, o.y + half) - Math.max(box.top, o.y - half);
        expect(ix > 0 && iy > 0, `label ${i} overlaps button ${j}`).toBe(false);
      }
    }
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
