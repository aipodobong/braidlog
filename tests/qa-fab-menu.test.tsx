// @vitest-environment jsdom
/**
 * 2026-12-23 — the bottom-right hybrid speed-dial FAB (rendered behaviour).
 *
 * 1. One round trigger; opening renders 4 labelled menuitems (새 글 · 음성 메모 · 사진·파일 · 빠른 검색)
 *    stacked in one vertical column on the trigger's centre axis (60px apart, labels to the left).
 * 2. With OS `prefers-reduced-motion: reduce` and the app's default motion setting (`on`), the
 *    dial still animates on requestAnimationFrame: nearest row (빠른 검색) leaves first, the top
 *    row waits its 96ms turn, a dark blurred scrim fades in and a single pulse ring spreads out.
 * 3. `fade` mode is opacity-only: rows appear at their column spot with no travel, scale,
 *    rotation or pulse.
 * 4. Escape closes in reverse order (top row first) and returns focus to the trigger; tapping the
 *    scrim closes; choosing an action runs it and closes.
 * 5. `hidden` and an input holding focus take the FAB off screen at once.
 */
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FabMenu } from "../web/src/components/FabMenu";
import { createTranslator } from "../web/src/i18n";
import { applyMotionSetting } from "../web/src/lib/motion";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const t = createTranslator("ko");
const mounted: Array<{ root: Root; container: HTMLElement }> = [];

let clock = 1000;
let rafCbs: Array<(time: number) => void> = [];
let rafSeq = 0;

function mockMatchMedia(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? (query.includes("reduce") ? reduce : false) : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  }));
}

function installRaf() {
  clock = 1000;
  rafCbs = [];
  rafSeq = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    rafSeq += 1;
    rafCbs.push((time: number) => cb(time));
    return rafSeq;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
}

/** Advance the fake clock and flush the queued animation frame(s) inside act(). */
function step(ms: number) {
  clock += ms;
  const cbs = rafCbs;
  rafCbs = [];
  act(() => {
    for (const cb of cbs) cb(clock);
  });
}

function mount(node: ReactNode): { container: HTMLElement; root: Root } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  mounted.push({ root, container });
  return { container, root };
}

function unmountAll() {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
}

function renderFab(overrides: Partial<Parameters<typeof FabMenu>[0]> = {}) {
  const handlers = {
    onNewNote: vi.fn(),
    onVoiceMemo: vi.fn(),
    onAttach: vi.fn(),
    onQuickSearch: vi.fn(),
  };
  const mountedFab = mount(<FabMenu t={t} hidden={false} {...handlers} {...overrides} />);
  return { ...mountedFab, handlers };
}

function triggerOf(container: HTMLElement): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
  if (!el) throw new Error("FAB trigger not rendered");
  return el;
}

function slotOf(container: HTMLElement, id: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(`[data-braidlog-fab-slot="${id}"]`);
  if (!el) throw new Error(`FAB slot not rendered: ${id}`);
  return el;
}

function scaleOf(container: HTMLElement, id: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(`[data-braidlog-fab-scale="${id}"]`);
  if (!el) throw new Error(`FAB scale wrapper not rendered: ${id}`);
  return el;
}

function btnOf(container: HTMLElement, id: string): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>(`[data-braidlog-fab-action="${id}"]`);
  if (!el) throw new Error(`FAB action not rendered: ${id}`);
  return el;
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

/** The y translation (px, negative = above the trigger) the rAF engine wrote on the slot. */
function translateY(el: HTMLElement): number {
  const m = /translate3d\(\s*(-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(el.style.transform);
  if (!m) return 0;
  return Number(m[2]);
}

function scaleValue(el: HTMLElement): number {
  const m = /scale\(([\d.]+)\)/.exec(el.style.transform);
  return m ? Number(m[1]) : NaN;
}

function settleOpen() {
  for (let i = 0; i < 60; i += 1) step(16);
}

beforeEach(() => {
  installRaf();
  mockMatchMedia(true); // the user's phone: OS "remove animations" on
  applyMotionSetting("on");
  document.documentElement.setAttribute("data-motion", "on");
});

afterEach(() => {
  unmountAll();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("Braidlog hybrid speed-dial FAB — rendered behaviour", () => {
  it("shows a round trigger and opens 4 labelled items stacked in one vertical column", () => {
    const { container } = renderFab();
    const trigger = triggerOf(container);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[role="menu"]')).toBeNull();

    click(trigger);

    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const menu = container.querySelector('[role="menu"]');
    expect(menu).toBeTruthy();
    const items = Array.from(container.querySelectorAll('[role="menuitem"]'));
    expect(items).toHaveLength(4);
    expect(items.map((el) => (el.textContent || "").trim())).toEqual(["새 글", "음성 메모", "사진·파일", "빠른 검색"]);
    // icons are decorative; the label text names each item
    expect(items[1].getAttribute("data-braidlog-fab-action")).toBe("voice");

    settleOpen();

    // one vertical column on the `+` centre axis: x=0, 60px apart, bottom row nearest the trigger
    const ids = ["new", "voice", "attach", "search"];
    expect(ids.map((id) => translateY(slotOf(container, id)))).toEqual([-240, -180, -120, -60]);
    for (const id of ids) {
      expect(slotOf(container, id).style.transform).toMatch(/^translate3d\(0px, -/);
      const scale = scaleOf(container, id);
      expect(Number(scale.style.opacity)).toBeCloseTo(1, 2);
      expect(scale.style.transform).toBe("scale(1.0000)");
      // label slid home (0px) and is visible, sitting left of its circle
      const label = btnOf(container, id).querySelector("span") as HTMLElement;
      expect(Number(label.style.opacity)).toBeCloseTo(1, 2);
      expect(label.style.transform).toContain("translate3d(0.00px, 0px, 0) translateY(-50%)");
      expect(label.style.right).toBe("100%");
    }
    // the + has turned 135° into a close glyph on the same spring
    const plus = trigger.firstElementChild as HTMLElement;
    expect(plus.style.transform).toMatch(/rotate\((13[0-9]\.\d+|135\.0+)deg\)/);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  });

  it("plays the rAF spring nearest-first even when the OS reduced-motion flag is on (setting = on)", () => {
    const { container } = renderFab();
    const trigger = triggerOf(container);
    click(trigger);
    expect(rafCbs.length).toBeGreaterThan(0); // scheduled on rAF, not a CSS/snap switch

    step(16);
    const searchEarly = translateY(slotOf(container, "search"));
    expect(searchEarly).toBeLessThan(-0.5); // the bottom row is already moving on the first frame
    expect(searchEarly).toBeGreaterThan(-40); // …but far from its -60px resting spot
    expect(translateY(slotOf(container, "new"))).toBe(0); // the top row waits its 96ms turn

    step(16);
    step(16); // t = 48ms (uniform 16ms frames)
    const d3 = Math.abs(translateY(slotOf(container, "search")));
    const d2 = Math.abs(translateY(slotOf(container, "attach")));
    const d1 = Math.abs(translateY(slotOf(container, "voice")));
    const d0 = Math.abs(translateY(slotOf(container, "new")));
    expect(d3).toBeGreaterThan(d2); // nearer row leads
    expect(d2).toBeGreaterThan(0.5); // 32ms-delayed row has left too
    expect(d3).toBeGreaterThan(d2 * 2);
    expect(d1).toBe(0); // 64ms delay not reached yet
    expect(d0).toBe(0);

    // the icon scale springs from 0.72 toward 1 (it pops past 1 before settling)
    const midScale = scaleValue(scaleOf(container, "search"));
    expect(midScale).toBeGreaterThan(0.72);
    expect(midScale).toBeLessThan(1.2);

    settleOpen();
    expect(translateY(slotOf(container, "search"))).toBeCloseTo(-60, 0);
    expect(translateY(slotOf(container, "new"))).toBeCloseTo(-240, 0);
    expect(scaleValue(scaleOf(container, "search"))).toBeCloseTo(1, 3);
  });

  it("opens with a dark blurred scrim and a single pulse ring spreading from the trigger", () => {
    const { container } = renderFab();
    const trigger = triggerOf(container);
    click(trigger);

    const scrim = container.querySelector<HTMLElement>("[data-braidlog-fab-scrim]")!;
    expect(scrim).toBeTruthy();
    expect(scrim.style.backgroundColor).toBe("rgba(10, 12, 24, 0.62)");
    expect(scrim.style.backdropFilter).toBe("blur(6px)");
    const pulse = container.querySelector<HTMLElement>("[data-braidlog-fab-pulse]")!;
    expect(pulse).toBeTruthy();
    expect(pulse.getAttribute("aria-hidden")).toBe("true");

    step(60); // 60ms into the open
    const scrimMid = Number(scrim.style.opacity);
    expect(scrimMid).toBeGreaterThan(0);
    expect(scrimMid).toBeLessThan(1);
    const pulseMidOpacity = Number(pulse.style.opacity);
    expect(pulseMidOpacity).toBeGreaterThan(0.2);
    expect(pulseMidOpacity).toBeLessThan(0.6);
    const pulseMidScale = scaleValue(pulse);
    expect(pulseMidScale).toBeGreaterThan(0.85); // the ring is spreading
    expect(pulseMidScale).toBeLessThan(1.45);

    settleOpen();
    expect(Number(scrim.style.opacity)).toBeCloseTo(1, 2);
    expect(Number(pulse.style.opacity)).toBeCloseTo(0, 3); // one wave only: gone when open lands
    expect(scaleValue(pulse)).toBeCloseTo(1.45, 2);

    // tapping the scrim closes the dial
    click(scrim);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    for (let i = 0; i < 30; i += 1) step(16);
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(container.querySelector("[data-braidlog-fab-scrim]")).toBeNull();
  });

  it("fades the dark scrim back in from 0 on a re-open (not from the last close's value)", () => {
    const { container } = renderFab();
    const trigger = triggerOf(container);
    click(trigger);
    settleOpen();
    expect(Number(container.querySelector<HTMLElement>("[data-braidlog-fab-scrim]")!.style.opacity)).toBeCloseTo(1, 2);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    for (let i = 0; i < 30; i += 1) step(16);
    expect(container.querySelector("[data-braidlog-fab-scrim]")).toBeNull();

    click(trigger); // re-open
    step(16);
    const scrim = container.querySelector<HTMLElement>("[data-braidlog-fab-scrim]")!;
    const op = Number(scrim.style.opacity);
    expect(op).toBeGreaterThan(0);
    expect(op).toBeLessThan(0.6); // still fading in over 180ms
    settleOpen();
    expect(Number(scrim.style.opacity)).toBeCloseTo(1, 2);
  });

  it("Escape folds the dial in reverse order (top row first, ease-in) and hands focus back", () => {
    const { container } = renderFab();
    const trigger = triggerOf(container);
    click(trigger);
    settleOpen();
    expect(container.querySelector('[role="menu"]')).toBeTruthy();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
    expect(rafCbs.length).toBeGreaterThan(0); // closing animates

    step(40); // 40ms into the close
    expect(Math.abs(translateY(slotOf(container, "new")))).toBeLessThan(240 - 2); // top row folding
    expect(Math.abs(translateY(slotOf(container, "search")))).toBeCloseTo(60, 1); // bottom waits 54ms
    // the + is turning back from 135° (never past it)
    const plus = trigger.firstElementChild as HTMLElement;
    const angle = Number(/rotate\((-?[\d.]+)deg\)/.exec(plus.style.transform)![1]);
    expect(angle).toBeGreaterThan(0);
    expect(angle).toBeLessThan(135);

    for (let i = 0; i < 30; i += 1) step(16);
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it("picking an action runs it and closes the menu", () => {
    const { container, handlers } = renderFab();
    const trigger = triggerOf(container);
    click(trigger);
    settleOpen();
    const attach = btnOf(container, "attach");
    click(attach);
    expect(handlers.onAttach).toHaveBeenCalledTimes(1);
    expect(handlers.onNewNote).not.toHaveBeenCalled();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    for (let i = 0; i < 30; i += 1) step(16);
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it("tapping a pill label runs its row's action too", () => {
    const { container, handlers } = renderFab();
    const trigger = triggerOf(container);
    click(trigger);
    settleOpen();
    const label = btnOf(container, "voice").querySelector("span") as HTMLElement;
    click(label);
    expect(handlers.onVoiceMemo).toHaveBeenCalledTimes(1);
    expect(handlers.onNewNote).not.toHaveBeenCalled();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    for (let i = 0; i < 30; i += 1) step(16);
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it("fade mode is opacity-only: no travel, scale, rotation or pulse", () => {
    applyMotionSetting("fade");
    const { container } = renderFab();
    const trigger = triggerOf(container);
    click(trigger);
    step(16);
    // rows are already at their resting column spots
    expect(translateY(slotOf(container, "new"))).toBeCloseTo(-240, 1);
    expect(translateY(slotOf(container, "search"))).toBeCloseTo(-60, 1);
    const scale = scaleOf(container, "new");
    const op = Number(scale.style.opacity);
    expect(op).toBeGreaterThan(0);
    expect(op).toBeLessThan(1);
    expect(scale.style.transform).toBe("scale(1.0000)");
    // no pulse ring in fade mode
    expect(Number(container.querySelector<HTMLElement>("[data-braidlog-fab-pulse]")!.style.opacity)).toBe(0);
    // the + snaps to its open angle with no spring
    const plus = trigger.firstElementChild as HTMLElement;
    expect(plus.style.transform).toContain("rotate(135.00deg)");
    // the label fades with its row, no slide
    const label = btnOf(container, "new").querySelector("span") as HTMLElement;
    expect(label.style.transform).toContain("translate3d(0.00px, 0px, 0) translateY(-50%)");

    step(200);
    expect(Number(scale.style.opacity)).toBeCloseTo(1, 2);
  });

  it("hidden removes the FAB at once and snaps an open dial shut", () => {
    const { container, root } = renderFab();
    click(triggerOf(container));
    settleOpen();
    expect(container.querySelector('[role="menu"]')).toBeTruthy();
    act(() => {
      root.render(
        <FabMenu t={t} hidden onNewNote={() => {}} onVoiceMemo={() => {}} onAttach={() => {}} onQuickSearch={() => {}} />,
      );
    });
    expect(container.innerHTML).toBe("");
  });

  it("hides while a text field holds focus (keyboard up) and comes back on blur", async () => {
    const { container } = renderFab();
    expect(container.querySelector('button[aria-haspopup="menu"]')).toBeTruthy();
    const input = document.createElement("input");
    document.body.appendChild(input);
    act(() => {
      input.focus();
    });
    expect(container.innerHTML).toBe("");
    await act(async () => {
      input.blur();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(container.querySelector('button[aria-haspopup="menu"]')).toBeTruthy();
    input.remove();
  });
});
