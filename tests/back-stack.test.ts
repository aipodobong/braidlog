/**
 * 2026-12-23 — mobile Back button protection (`web/src/lib/back-stack-core.ts`).
 *
 * The phone's Back button is the browser's Back: a `popstate` on the session history. These
 * tests drive the controller over a fake session history and hold the contract:
 *
 *  1. Any number of open layers (FAB · voice memo · modal · drawer · composer) share ONE extra
 *     history entry — the sentinel — pushed at the same address, carrying the state it sat on.
 *  2. Browser Back pops the sentinel, closes exactly the top-most layer (LIFO) and is consumed
 *     so the note address underneath is left untouched; a second layer is re-armed immediately
 *     so a double Back closes it instead of leaving the app.
 *  3. Closing from the UI removes the sentinel with `history.back()` (no ghost entry), and the
 *     `popstate` of that cleanup is swallowed without closing another layer.
 *  4. One layer closing while another opens in the same commit (FAB → 음성 메모) keeps the single
 *     sentinel with no back/push churn.
 *  5. With no layer open, Back is never consumed: the workspace route handler still closes the
 *     note and the address behaves exactly as before.
 */
import { describe, expect, it, vi } from "vitest";
import {
  BACK_SENTINEL_KEY,
  BackStackController,
  isBackSentinelState,
  type BackHistoryPort,
} from "../web/src/lib/back-stack-core";

const BASE_URL = "https://braidlog.example/";

/**
 * A session history the test drives by hand.
 *
 * `back()` is the controller's own cleanup call: like a real browser it does nothing until the
 * test delivers the traversal (`deliverCleanupBack`), which fires `popstate` (call handlePop).
 */
class FakeSessionHistory implements BackHistoryPort {
  entries: Array<{ state: unknown; url: string }> = [{ state: null, url: BASE_URL }];
  index = 0;
  backCalls = 0;
  queuedBacks = 0;
  private queue: Array<() => void> = [];

  state(): unknown {
    return this.entries[this.index].state;
  }

  href(): string {
    return this.entries[this.index].url;
  }

  pushState(state: unknown, url: string): void {
    this.entries.splice(this.index + 1);
    this.entries.push({ state: state === undefined ? null : JSON.parse(JSON.stringify(state)), url });
    this.index = this.entries.length - 1;
  }

  back(): void {
    this.backCalls += 1;
    this.queuedBacks += 1;
  }

  schedule(fn: () => void): void {
    this.queue.push(fn);
  }

  /** Flush the coalesced reconcile of the last commit. */
  flush(): void {
    while (this.queue.length > 0) this.queue.shift()!();
  }

  /** The user presses Back: the session moves one entry back and popstate fires. */
  browserBack(controller: BackStackController): { moved: boolean; consumed: boolean } {
    if (this.index === 0) return { moved: false, consumed: false };
    this.index -= 1;
    return { moved: true, consumed: controller.handlePop() };
  }

  /** Deliver a pending `history.back()` cleanup as its popstate. */
  deliverCleanupBack(controller: BackStackController): boolean | null {
    if (this.queuedBacks === 0) return null;
    this.queuedBacks -= 1;
    if (this.index === 0) return null;
    this.index -= 1;
    return controller.handlePop();
  }
}

function setup() {
  const history = new FakeSessionHistory();
  const controller = new BackStackController(history);
  return { history, controller };
}

describe("back-stack — sentinel state", () => {
  it("recognises only our own sentinel marker", () => {
    expect(isBackSentinelState({ [BACK_SENTINEL_KEY]: true })).toBe(true);
    expect(isBackSentinelState({ [BACK_SENTINEL_KEY]: true, memoId: "n1" })).toBe(true);
    expect(isBackSentinelState({ memoId: "n1" })).toBe(false);
    expect(isBackSentinelState({ [BACK_SENTINEL_KEY]: "yes" })).toBe(false);
    expect(isBackSentinelState(null)).toBe(false);
    expect(isBackSentinelState(undefined)).toBe(false);
    expect(isBackSentinelState("sentinel")).toBe(false);
  });
});

describe("back-stack — one sentinel entry for any number of layers", () => {
  it("opening a layer pushes one entry at the same address and keeps the state underneath", () => {
    const { history, controller } = setup();
    controller.register("fab", vi.fn());
    history.flush();

    expect(history.entries).toHaveLength(2);
    expect(history.index).toBe(1);
    expect(history.entries[1].url).toBe(BASE_URL);
    expect(isBackSentinelState(history.state())).toBe(true);
    expect(controller.depth).toBe(1);
    expect(history.backCalls).toBe(0);
  });

  it("keeps the note state (memoId) under the sentinel so Back lands on the same note address", () => {
    const { history, controller } = setup();
    history.pushState({ memoId: "n1" }, `${BASE_URL}memo/n1`);
    controller.register("share", vi.fn());
    history.flush();

    expect(history.entries).toHaveLength(3);
    expect(history.index).toBe(2);
    expect(history.entries[2]).toEqual({
      state: { memoId: "n1", [BACK_SENTINEL_KEY]: true },
      url: `${BASE_URL}memo/n1`,
    });
    expect(history.entries[1]).toEqual({ state: { memoId: "n1" }, url: `${BASE_URL}memo/n1` });
  });

  it("flushing twice does not push a second sentinel", () => {
    const { history, controller } = setup();
    const off = controller.register("fab", vi.fn());
    history.flush();
    history.flush();
    expect(history.entries).toHaveLength(2);
    // A re-registered layer while active also leaves the sentinel alone.
    controller.register("voice", vi.fn());
    history.flush();
    expect(history.entries).toHaveLength(2);
    off();
    history.flush();
    expect(history.entries).toHaveLength(2);
  });

  it("a second layer opening on top of the first does not add another history entry", () => {
    const { history, controller } = setup();
    controller.register("drawer", vi.fn());
    history.flush();
    controller.register("account-menu", vi.fn());
    history.flush();

    expect(history.entries).toHaveLength(2);
    expect(controller.layerIds).toEqual(["drawer", "account-menu"]);
  });
});

describe("back-stack — browser Back closes the top layer (LIFO)", () => {
  it("closes the layer, consumes the press, and leaves the address at the base entry", () => {
    const { history, controller } = setup();
    const close = vi.fn();
    controller.register("fab", close);
    history.flush();

    const back = history.browserBack(controller);
    expect(back).toEqual({ moved: true, consumed: true });
    expect(close).toHaveBeenCalledTimes(1);
    expect(controller.depth).toBe(0);
    expect(history.index).toBe(0);
    expect(history.state()).toBeNull();
    expect(history.backCalls).toBe(0);
  });

  it("closes only the top-most layer of a stack and re-arms the sentinel for the next Back", () => {
    const { history, controller } = setup();
    const closed: string[] = [];
    controller.register("drawer", () => closed.push("drawer"));
    history.flush();
    controller.register("account-menu", () => closed.push("account-menu"));
    history.flush();

    const first = history.browserBack(controller);
    expect(first.consumed).toBe(true);
    expect(closed).toEqual(["account-menu"]);
    expect(controller.layerIds).toEqual(["drawer"]);
    // The sentinel is back on top synchronously, ready for a double-tap Back.
    expect(isBackSentinelState(history.state())).toBe(true);
    expect(history.entries).toHaveLength(2);

    const second = history.browserBack(controller);
    expect(second.consumed).toBe(true);
    expect(closed).toEqual(["account-menu", "drawer"]);
    expect(controller.depth).toBe(0);
    expect(isBackSentinelState(history.state())).toBe(false);
    expect(history.state()).toBeNull();
    expect(history.backCalls).toBe(0);
  });

  it("three layers close one per Back without ever leaving the app", () => {
    const { history, controller } = setup();
    const closed: string[] = [];
    for (const id of ["a", "b", "c"]) {
      controller.register(id, () => closed.push(id));
      history.flush();
    }
    expect(closed).toEqual([]);

    expect(history.browserBack(controller).consumed).toBe(true);
    expect(closed).toEqual(["c"]);
    expect(history.browserBack(controller).consumed).toBe(true);
    expect(closed).toEqual(["c", "b"]);
    expect(history.browserBack(controller).consumed).toBe(true);
    expect(closed).toEqual(["c", "b", "a"]);
    expect(history.index).toBe(0);
    expect(history.entries).toHaveLength(2);
  });

  it("a Back over an open note closes the layer and leaves the note state intact", () => {
    const { history, controller } = setup();
    history.pushState({ memoId: "n1" }, `${BASE_URL}memo/n1`);
    const close = vi.fn();
    controller.register("history", close);
    history.flush();

    const first = history.browserBack(controller);
    expect(first).toEqual({ moved: true, consumed: true });
    expect(close).toHaveBeenCalledTimes(1);
    expect(history.state()).toEqual({ memoId: "n1" });
    expect(history.entries[history.index].url).toBe(`${BASE_URL}memo/n1`);

    // With no layer open the next Back is the route handler's (it closes the note).
    const second = history.browserBack(controller);
    expect(second).toEqual({ moved: true, consumed: false });
    expect(history.index).toBe(0);
    expect(history.state()).toBeNull();
  });

  it("a Back with no layer open is never consumed", () => {
    const { history, controller } = setup();
    history.pushState({ memoId: "n1" }, `${BASE_URL}memo/n1`);
    const back = history.browserBack(controller);
    expect(back).toEqual({ moved: true, consumed: false });
  });

  it("always closes with the latest callback registered for the id", () => {
    const { history, controller } = setup();
    const first = vi.fn();
    const second = vi.fn();
    controller.register("fab", first);
    history.flush();
    controller.register("fab", second);
    history.flush();

    history.browserBack(controller);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe("back-stack — closing from the UI removes the sentinel (no ghost entry)", () => {
  it("closing the last layer calls history.back() once and swallows its popstate", () => {
    const { history, controller } = setup();
    const close = vi.fn();
    const unregister = controller.register("fab", close);
    history.flush();

    unregister();
    history.flush();
    expect(history.backCalls).toBe(1);
    expect(controller.depth).toBe(0);

    const consumed = history.deliverCleanupBack(controller);
    expect(consumed).toBe(true);
    expect(close).not.toHaveBeenCalled(); // the layer was closed by the UI, not by Back
    expect(history.index).toBe(0);
    expect(isBackSentinelState(history.state())).toBe(false);
    expect(history.entries).toHaveLength(2); // one entry, not a second push

    // A later Back (nothing open) is the route handler's.
    controller.reset();
    expect(controller.handlePop()).toBe(false);
  });

  it("closing one layer while another stays open keeps the sentinel and does not call back()", () => {
    const { history, controller } = setup();
    const closeA = vi.fn();
    controller.register("a", closeA);
    const offB = controller.register("b", vi.fn());
    history.flush();

    offB();
    history.flush();
    expect(history.backCalls).toBe(0);
    expect(isBackSentinelState(history.state())).toBe(true);
    expect(controller.layerIds).toEqual(["a"]);

    const back = history.browserBack(controller);
    expect(back.consumed).toBe(true);
    expect(closeA).toHaveBeenCalledTimes(1);
  });

  it("FAB → voice memo (one closes while another opens in the same commit) keeps the sentinel", () => {
    const { history, controller } = setup();
    const closeFab = vi.fn();
    const closeVoice = vi.fn();
    const offFab = controller.register("fab", closeFab);
    history.flush();
    expect(history.entries).toHaveLength(2);

    // Same commit: FabMenu unregisters and SpeechMemoModal registers before reconcile runs.
    offFab();
    controller.register("voice", closeVoice);
    history.flush();

    expect(history.backCalls).toBe(0);
    expect(history.entries).toHaveLength(2);
    expect(isBackSentinelState(history.state())).toBe(true);
    expect(controller.layerIds).toEqual(["voice"]);

    const back = history.browserBack(controller);
    expect(back.consumed).toBe(true);
    expect(closeVoice).toHaveBeenCalledTimes(1);
    expect(closeFab).not.toHaveBeenCalled();
    expect(controller.depth).toBe(0);
    expect(isBackSentinelState(history.state())).toBe(false);
  });

  it("a layer that re-opens while the cleanup back is in flight is armed again after the swallow", () => {
    const { history, controller } = setup();
    const offA = controller.register("a", vi.fn());
    history.flush();
    offA();
    history.flush();
    expect(history.backCalls).toBe(1);

    // The user opens the FAB again before the cleanup popstate has landed.
    const closeB = vi.fn();
    controller.register("b", closeB);
    history.flush();
    expect(isBackSentinelState(history.state())).toBe(true); // the old sentinel is still current

    const swallowed = history.deliverCleanupBack(controller);
    expect(swallowed).toBe(true);
    history.flush(); // the swallow re-arms
    expect(isBackSentinelState(history.state())).toBe(true);
    expect(history.entries).toHaveLength(2);

    const back = history.browserBack(controller);
    expect(back.consumed).toBe(true);
    expect(closeB).toHaveBeenCalledTimes(1);
    expect(controller.depth).toBe(0);
  });

  it("does not call history.back() twice while a cleanup back is pending", () => {
    const { history, controller } = setup();
    const offA = controller.register("a", vi.fn());
    history.flush();
    offA();
    history.flush();
    history.flush();
    controller.reconcile();
    expect(history.backCalls).toBe(1);
  });
});

describe("back-stack — leftover sentinels never trap or skip the route handler", () => {
  it("landing on a leftover sentinel entry is left for the route handler and does not close a layer", () => {
    const { history, controller } = setup();
    // Voice memo open at home (sentinel over "/"), then saving opens the note: pushState on top.
    controller.register("voice", vi.fn());
    history.flush();
    history.pushState({ memoId: "n1" }, `${BASE_URL}memo/n1`);
    controller.unregister("voice");
    history.flush();
    expect(isBackSentinelState(history.state())).toBe(false);

    // Back from the note lands on the old sentinel entry ("/"), which the route handler reads
    // to close the note (not consumed).
    const first = history.browserBack(controller);
    expect(first).toEqual({ moved: true, consumed: false });
    expect(isBackSentinelState(history.state())).toBe(true);
    expect(history.entries[history.index].url).toBe(BASE_URL);

    // One more Back with nothing open is the route handler's again.
    const second = history.browserBack(controller);
    expect(second).toEqual({ moved: true, consumed: false });
    expect(history.index).toBe(0);
  });

  it("reconcile with nothing open and no sentinel does nothing", () => {
    const { history, controller } = setup();
    history.flush();
    controller.reconcile();
    expect(history.backCalls).toBe(0);
    expect(history.entries).toHaveLength(1);
  });
});
