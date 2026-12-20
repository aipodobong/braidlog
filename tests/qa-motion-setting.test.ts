// @vitest-environment jsdom
/**
 * 2026-12-21 — the app motion setting (`켜기 / 페이드 / 시스템`, default `켜기`).
 *
 * The user's phone has the OS "remove animations" setting on. With the app's own default (`on`),
 * the motion still has to play on that phone; only `fade` (always) or `system` with the OS asking
 * for reduced motion gets the 150ms opacity-only path. These tests pin the JS decision and the CSS
 * gate (themes.css must scope the reduced-motion block to `html[data-motion="system"]`).
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  animateDetailIn,
  animateIn,
  applyMotionSetting,
  DURATION_REDUCED,
  motionFadeOnly,
  MOTION_KEY,
  normalizeMotionSetting,
  readMotionSetting,
} from "../web/src/lib/motion";

function mockMatchMedia(reduce: boolean, phone = true) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion")
      ? query.includes("reduce")
        ? reduce
        : false
      : query.includes("max-width") && query.includes("767") ? phone : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function installAnimateSpy() {
  const calls: Array<{ keyframes: unknown; opts: unknown }> = [];
  const animate = vi.fn(function (this: Element, keyframes: unknown, opts: unknown) {
    calls.push({ keyframes, opts });
    return {
      finished: Promise.resolve(),
      commitStyles: () => {},
      cancel: () => {},
      playState: "finished",
    } as unknown as Animation;
  });
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, writable: true, value: animate });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.removeAttribute("data-motion");
});

describe("motion setting — on (default) / fade / system", () => {
  it("defaults to on and normalizes unknown values to on", () => {
    expect(readMotionSetting()).toBe("on");
    expect(normalizeMotionSetting(null)).toBe("on");
    expect(normalizeMotionSetting("weird")).toBe("on");
    expect(normalizeMotionSetting("fade")).toBe("fade");
    expect(normalizeMotionSetting("system")).toBe("system");
  });

  it("applyMotionSetting persists the key and stamps <html data-motion>", () => {
    applyMotionSetting("fade");
    expect(localStorage.getItem(MOTION_KEY)).toBe("fade");
    expect(document.documentElement.getAttribute("data-motion")).toBe("fade");
    applyMotionSetting("system");
    expect(localStorage.getItem(MOTION_KEY)).toBe("system");
    expect(document.documentElement.getAttribute("data-motion")).toBe("system");
    applyMotionSetting("on");
    expect(document.documentElement.getAttribute("data-motion")).toBe("on");
  });

  it("on ignores OS reduce; fade always fades; system follows OS reduce", () => {
    mockMatchMedia(true); // the user's phone: OS animations removed
    applyMotionSetting("on");
    expect(motionFadeOnly()).toBe(false);
    applyMotionSetting("fade");
    expect(motionFadeOnly()).toBe(true);
    applyMotionSetting("system");
    expect(motionFadeOnly()).toBe(true);

    mockMatchMedia(false); // OS animations allowed
    applyMotionSetting("on");
    expect(motionFadeOnly()).toBe(false);
    applyMotionSetting("fade");
    expect(motionFadeOnly()).toBe(true);
    applyMotionSetting("system");
    expect(motionFadeOnly()).toBe(false);
  });

  it("with OS reduce, the default setting plays the full WAAPI move (not a return, not a fade)", () => {
    mockMatchMedia(true);
    applyMotionSetting("on");
    const calls = installAnimateSpy();
    const el = document.createElement("div");
    animateDetailIn(el);
    expect(calls.length).toBe(1);
    const kf = calls[0].keyframes as Array<Record<string, unknown>>;
    expect(kf[0]).toHaveProperty("transform");
    expect(kf[0]).toHaveProperty("opacity", 0);
    expect((calls[0].opts as { duration: number }).duration).toBe(380);
    expect((calls[0].opts as { fill: string }).fill).toBe("both");
  });

  it("fade mode turns every entrance into a 150ms opacity-only fade", () => {
    mockMatchMedia(true);
    applyMotionSetting("fade");
    const calls = installAnimateSpy();
    const pane = document.createElement("div");
    animateDetailIn(pane);
    expect(calls.length).toBe(1);
    expect(calls[0].keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(calls[0].opts).toMatchObject({ duration: DURATION_REDUCED, easing: "linear", fill: "both" });

    calls.length = 0;
    animateIn(document.createElement("div"), { from: { opacity: 0, transform: "translateY(8px)" }, duration: 240 });
    expect(calls.length).toBe(1);
    expect(calls[0].keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect((calls[0].opts as { duration: number }).duration).toBe(DURATION_REDUCED);
  });

  it("system mode with OS reduce fades rather than snapping", () => {
    mockMatchMedia(true);
    applyMotionSetting("system");
    const calls = installAnimateSpy();
    animateDetailIn(document.createElement("div"));
    expect(calls.length).toBe(1);
    expect(calls[0].keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect((calls[0].opts as { duration: number }).duration).toBe(DURATION_REDUCED);
  });

  it("themes.css scopes the reduced-motion overrides to data-motion=system and adds the fade path", () => {
    // jsdom's `import.meta.url` is not a file: URL, so read from the project root.
    const css = readFileSync("web/src/themes.css", "utf8");
    expect(css).toContain('html[data-motion="fade"] .sn2-card');
    expect(css).toContain('html[data-motion="fade"] .sn2-skeleton');
    expect(css).toContain('html[data-motion="system"] .sn2-card');
    expect(css).toContain("sn2-card-fade");
    // No bare reduced-motion rule may switch the default (on) setting's motion off.
    const media = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(media).not.toMatch(/\n\s*\.sn2-card\s*[,{]/);
    expect(media).not.toMatch(/\n\s*\.sn2-skeleton\s*\{/);
  });
});
