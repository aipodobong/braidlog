/**
 * One back-button layer for every overlay (FAB · voice memo · modals · drawer · composer focus).
 *
 * The phone's Back button is a browser Back: the browser walks its own session history and
 * fires `popstate`. Before this module, only a note's `/memo/<id>` address had an entry of its
 * own — a FAB that was open, a voice-memo sheet, a share dialog or a focused composer had none,
 * so pressing Back on them left the app instead of closing what was on screen ("새글 누르고
 * 여차저차 하다보면 백버튼 눌르다가 튕김").
 *
 * ## How it works
 * - While **any** layer is open, one extra history entry — the *sentinel* — sits on top of the
 *   current address (`history.pushState({ ...state, __blSentinel: true }, "", location.href)`).
 *   One entry is enough for any number of layers: Back pops the sentinel, we close the top-most
 *   layer, and if another layer is still open the sentinel is pushed straight back (synchronously
 *   inside the popstate handler, so a double-tap Back lands on the second layer instead of
 *   leaving). The address itself never changes.
 * - Closing a layer from the UI (scrim tap, ×, Escape) is the other direction: when the last
 *   layer closes and the sentinel is still the current entry, `history.back()` removes it and
 *   its `popstate` is swallowed (it belongs to our own cleanup, not to a layer). When one layer
 *   closes while another opens in the same commit (FAB → 음성 메모), the sentinel simply stays.
 * - `useWorkspace`'s `popstate` handler calls {@link handleBackPop} first. `true` means an
 *   overlay consumed the Back press and the note/route handler must not act on it.
 *
 * The state machine is a small class ({@link BackStackController}) over an injected history
 * port, so the unit tests drive a fake session history, and the React side ({@link useBackLayer})
 * only registers/unregisters a layer id with its close callback.
 */
import { useEffect, useRef } from "react";

/** Key stored on the sentinel history entry. */
export const BACK_SENTINEL_KEY = "__blSentinel";

/** True when a history state is the overlay sentinel entry. */
export function isBackSentinelState(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    (state as Record<string, unknown>)[BACK_SENTINEL_KEY] === true
  );
}

/** The slice of `window.history` the controller needs. */
export interface BackHistoryPort {
  /** Current entry's state (`window.history.state`). */
  state(): unknown;
  /** Current address, pushed unchanged for the sentinel entry. */
  href(): string;
  pushState(state: unknown, url: string): void;
  back(): void;
  /** Runs a reconcile after the current commit has settled. */
  schedule(fn: () => void): void;
}

interface BackLayerEntry {
  id: string;
  close: () => void;
}

export class BackStackController {
  private layers: BackLayerEntry[] = [];
  /** `history.back()` calls we issued ourselves whose `popstate` is still on its way. */
  private pendingSelfPops = 0;
  /** True when the current session-history position is expected to be our sentinel entry. */
  private sentinelArmed = false;
  private scheduled = false;

  constructor(private readonly port: BackHistoryPort) {}

  /** Number of layers currently open. */
  get depth(): number {
    return this.layers.length;
  }

  /** Open layer ids, bottom → top. */
  get layerIds(): string[] {
    return this.layers.map((layer) => layer.id);
  }

  /** Register an open layer on top of the stack. Returns its unregister function. */
  register(id: string, close: () => void): () => void {
    const existing = this.layers.find((layer) => layer.id === id);
    if (existing) existing.close = close;
    else this.layers.push({ id, close });
    this.arm();
    return () => this.unregister(id);
  }

  /** Remove a layer closed from the UI (or unmounted). */
  unregister(id: string): void {
    const index = this.layers.findIndex((layer) => layer.id === id);
    if (index === -1) return;
    this.layers.splice(index, 1);
    this.arm();
  }

  /** Coalesce the history work of one commit into a single reconcile. */
  private arm(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    this.port.schedule(() => {
      this.scheduled = false;
      this.reconcile();
    });
  }

  /** Line the browser history up with the layers that are open now. */
  reconcile(): void {
    const atSentinel = isBackSentinelState(this.port.state());
    if (this.layers.length > 0) {
      if (atSentinel) {
        this.sentinelArmed = true;
        return;
      }
      // A cleanup `back()` is still travelling to the entry underneath: the popstate that follows
      // will heal this (see `handlePop`), so do not stack a second push on top of it.
      if (this.pendingSelfPops > 0) return;
      this.pushSentinel();
      return;
    }
    if (!atSentinel) {
      this.sentinelArmed = false;
      return;
    }
    if (this.pendingSelfPops > 0) return;
    this.pendingSelfPops += 1;
    this.sentinelArmed = false;
    this.port.back();
  }

  private pushSentinel(): void {
    const current = this.port.state();
    const base =
      typeof current === "object" && current !== null ? (current as Record<string, unknown>) : {};
    this.port.pushState({ ...base, [BACK_SENTINEL_KEY]: true }, this.port.href());
    this.sentinelArmed = true;
  }

  /**
   * Feed a `popstate` here before the route handler runs.
   *
   * @returns `true` when an overlay layer owned this Back press (the event is consumed);
   *          `false` when the workspace should handle the address as before.
   */
  handlePop(): boolean {
    const atSentinel = isBackSentinelState(this.port.state());

    if (this.pendingSelfPops > 0) {
      // Our own history.back() that removed a closed layer's sentinel.
      this.pendingSelfPops -= 1;
      this.sentinelArmed = atSentinel;
      // A layer may have re-opened while that back was in flight: put the sentinel back.
      this.arm();
      return true;
    }

    if (atSentinel) {
      // Landing *on* a sentinel entry (e.g. a leftover one from an address change): the address
      // is what the route handler must look at, so the press is not consumed.
      this.sentinelArmed = true;
      return false;
    }

    if (!this.sentinelArmed) return false;

    this.sentinelArmed = false;
    if (this.layers.length === 0) {
      // A stale sentinel with nothing open: the workspace owns this Back.
      return false;
    }

    const top = this.layers.pop()!;
    top.close();
    if (this.layers.length > 0) {
      // Another layer is still open: arm the sentinel right now so a double Back closes it
      // instead of leaving the app.
      this.pushSentinel();
    }
    return true;
  }

  /** Test helper: drop all state. */
  reset(): void {
    this.layers = [];
    this.pendingSelfPops = 0;
    this.sentinelArmed = false;
    this.scheduled = false;
  }
}

function browserPort(): BackHistoryPort {
  return {
    state: () => window.history.state,
    href: () => window.location.href,
    pushState: (state, url) => window.history.pushState(state, "", url),
    back: () => window.history.back(),
    schedule: (fn) => {
      if (typeof queueMicrotask === "function") queueMicrotask(fn);
      else Promise.resolve().then(fn);
    },
  };
}

let sharedController: BackStackController | null = null;

/** The one controller the app uses (created lazily against `window.history`). */
export function getBackStack(): BackStackController {
  if (!sharedController) sharedController = new BackStackController(browserPort());
  return sharedController;
}

/** Swap the controller in tests (pass `null` to get the browser-backed one back). */
export function __setBackStackControllerForTests(controller: BackStackController | null): void {
  sharedController = controller;
}

/**
 * Register an overlay layer while `active` is true.
 *
 * - Opening pushes the shared sentinel history entry (once for any number of layers).
 * - Browser Back pops it, calls `onClose` (always the latest closure) and keeps the app on its
 *   address.
 * - `active` turning false from the UI removes the layer; when it was the last one the sentinel
 *   entry is popped with `history.back()` so no ghost entry is left behind.
 */
export function useBackLayer(id: string, active: boolean, onClose: () => void): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!active) return;
    return getBackStack().register(id, () => closeRef.current());
  }, [id, active]);
}

/**
 * Called by the workspace's `popstate` handler before it touches the route.
 *
 * @returns `true` when an overlay consumed this Back press.
 */
export function handleBackPop(): boolean {
  if (typeof window === "undefined") return false;
  return getBackStack().handlePop();
}
