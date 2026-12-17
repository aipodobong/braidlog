import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { yieldToMain } from "../web/src/lib/schedule.js";

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

// Batch 8-C took the remaining INP offenders off the press path. These assertions are about the
// shape of that work, because the numbers behind them were measured in a browser (390×844, CPU 4x)
// and cannot be re-measured in this process: the feed stays mounted behind an open note, the body
// is drawn one task after the pane's paint, and the search box paints its own characters.
describe("Batch 8-C — the press path is shorter", () => {
  it("keeps the list mounted while a note is open instead of rebuilding it on the way back", () => {
    const app = read("../web/src/App.tsx");
    // The feed is its own sibling in the column, hidden rather than unmounted.
    expect(app).toContain("const feedVisible =");
    expect(app).toContain("feedMountedRef");
    expect(app).toContain('style={{ display: feedVisible ? undefined : "none" }}');
    // The detail branch no longer owns the list's place in the ternary chain.
    expect(app).toContain(") : !selectedId ? null : detail ? (");
  });

  it("draws a note body one task after the pane's own paint", () => {
    const detail = read("../web/src/components/NoteDetail.tsx");
    expect(detail).toContain("yieldToMain");
    expect(detail).toContain("paintedBodyKey");
    expect(detail).toContain("detailBodyPending || !bodyReady ?");
    // `scheduler.yield()` where it exists; a frame plus a task everywhere else.
    const schedule = read("../web/src/lib/schedule.ts");
    expect(schedule).toContain("scheduler.yield");
    expect(schedule).toContain("requestAnimationFrame");
  });

  it("lets the search box paint its own characters and tells the workspace a pause later", () => {
    const feed = read("../web/src/components/NoteFeed.tsx");
    expect(feed).toContain("<SearchInput");
    const box = read("../web/src/components/SearchInput.tsx");
    expect(box).toContain("COMMIT_PAUSE_MS");
    // The box follows a value it did not push (a chip's ×, Escape, a cleared search).
    expect(box).toContain("committedRef");
  });

  it("does not build the desktop sidebar on a phone, and does not window a page it has not measured", () => {
    const app = read("../web/src/App.tsx");
    expect(app).toContain("useIsWide");
    expect(app).toContain("{wide && (");
    const feed = read("../web/src/components/NoteFeed.tsx");
    expect(feed).toContain("INITIAL_ROWS");
    expect(feed).toContain("list.offsetParent === null");
    // Batch 8-B's windowing is intact: every card that exists is painted.
    expect(feed).toContain("ESTIMATED_ROW_PX");
    expect(feed).toContain("visibleItems.slice(windowRange.start, windowRange.end)");
    expect(feed).not.toContain("contentVisibility");
  });

  it("still yields a task where the browser has no scheduler.yield", async () => {
    // Node has no `scheduler`, so this is the fallback path: it must resolve, and it must not
    // resolve synchronously inside the caller's task.
    let sync = true;
    const result = yieldToMain().then(() => sync);
    sync = false;
    await expect(result).resolves.toBe(false);
  });
});
