/**
 * Hand the main thread back to the browser.
 *
 * A click handler that parses and draws a whole note body keeps the interaction open for as long
 * as that render takes; on a CPU-throttled phone that is seconds, and the reader sees the press
 * "hang" (Batch 8-C: 노트 열기 1.5–4.3 s, 뒤로 2.7–3.6 s at CPU 4x). Waiting for the frame that is
 * already committed lets the paint the reader is owed — the note's header, its title, its
 * skeleton — reach the screen first, so the heavy work starts in a task of its own and the
 * interaction ends at that paint.
 *
 * `scheduler.yield()` is the standard way to do this where the browser has it (Chromium 129+); a
 * frame plus a timer lands in the same place everywhere else — after a paint, in a new task.
 */
type YieldCapable = { yield?: () => Promise<void> };

export function yieldToMain(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  const scheduler = (globalThis as { scheduler?: YieldCapable }).scheduler;
  if (scheduler && typeof scheduler.yield === "function") {
    return scheduler.yield().catch(() => undefined);
  }
  return new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame !== "function") {
      window.setTimeout(resolve, 0);
      return;
    }
    // The animation frame callback runs before the paint; the timer callback after it.
    requestAnimationFrame(() => {
      window.setTimeout(resolve, 0);
    });
  });
}

/** After the frame that is being drawn now, then a task — the same point `yieldToMain` lands on. */
export function afterPaint(): Promise<void> {
  return yieldToMain();
}
