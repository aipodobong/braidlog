// @vitest-environment jsdom
/**
 * 2026-12-22 — the bottom-right RPG radial FAB (rendered behaviour).
 *
 * 1. One round trigger; opening renders 4 labelled menuitems (새 글 · 음성 메모 · 사진·파일 · 빠른 검색).
 * 2. With OS `prefers-reduced-motion: reduce` and the app's default motion setting (`on`), the
 *    fan still animates on requestAnimationFrame: items travel from the centre to the arc over
 *    frames instead of snapping.
 * 3. `fade` mode is opacity-only: items appear at their arc spot with no travel.
 * 4. Escape closes and returns focus to the trigger; choosing an action runs it and closes.
 * 5. `hidden` and an input holding focus take the FAB off screen at once.
 */
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FabMenu } from "../web/src/components/FabMenu";
import { createTranslator } from "../web/src/i18n";
import { applyMotionSetting } from "../web/src/lib/motion";
import { FAB_RADIUS_PX, fabItemOffset } from "../web/src/lib/fab-menu-core";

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

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function transformDistance(el: HTMLElement): number {
  const m = /translate3d\((-?[\d.]+)px, *(-?[\d.]+)px/.exec(el.style.transform);
  if (!m) return 0;
  return Math.hypot(Number(m[1]), Number(m[2]));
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

describe("Braidlog radial FAB — rendered behaviour", () => {
  it("shows a round trigger and opens 4 labelled menu items", () => {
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
  });

  it("plays the rAF spring even when the OS reduced-motion flag is on (default setting = on)", () => {
    const { container } = renderFab();
    const trigger = triggerOf(container);
    click(trigger);
    expect(rafCbs.length).toBeGreaterThan(0); // scheduled on rAF, not a CSS/snap switch

    step(16);
    const wrap0 = container.querySelector<HTMLElement>('[role="menuitem"]')!.closest("div") as HTMLElement;
    const early = transformDistance(wrap0);
    expect(early).toBeGreaterThan(0.5); // already moving on the first frame
    expect(early).toBeLessThan(40); // …but far from the 128px arc: it travels over frames

    settleOpen();
    const off = fabItemOffset(0);
    const finalDist = transformDistance(wrap0);
    expect(finalDist).toBeCloseTo(FAB_RADIUS_PX, 0);
    expect(wrap0.style.transform).toContain(`${off.x.toFixed(2)}px`);
    // the + has rotated 45° into an × on the same spring
    const plus = trigger.firstElementChild as HTMLElement;
    expect(plus.style.transform).toMatch(/rotate\((44\.\d+|45\.0+)deg\)/);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  });

  it("fade mode is opacity-only: no travel or rotation", () => {
    applyMotionSetting("fade");
    const { container } = renderFab();
    const trigger = triggerOf(container);
    click(trigger);
    step(16);
    const wrap0 = container.querySelector<HTMLElement>('[role="menuitem"]')!.closest("div") as HTMLElement;
    expect(transformDistance(wrap0)).toBeCloseTo(FAB_RADIUS_PX, 0);
    const btn0 = container.querySelector<HTMLElement>('[role="menuitem"]')!;
    const op = Number(btn0.style.opacity);
    expect(op).toBeGreaterThan(0);
    expect(op).toBeLessThan(1);
    step(200);
    expect(Number(btn0.style.opacity)).toBeCloseTo(1, 2);
  });

  it("Escape closes the fan and hands focus back to the trigger", () => {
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
    for (let i = 0; i < 30; i += 1) step(16);
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it("picking an action runs it and closes the menu", () => {
    const { container, handlers } = renderFab();
    const trigger = triggerOf(container);
    click(trigger);
    settleOpen();
    const attach = container.querySelector<HTMLButtonElement>('[data-braidlog-fab-action="attach"]')!;
    click(attach);
    expect(handlers.onAttach).toHaveBeenCalledTimes(1);
    expect(handlers.onNewNote).not.toHaveBeenCalled();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    for (let i = 0; i < 30; i += 1) step(16);
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it("hidden removes the FAB at once and snaps an open fan shut", () => {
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
