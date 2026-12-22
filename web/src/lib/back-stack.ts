/**
 * React side of the mobile Back-button layer stack: the browser history port, the
 * `useBackLayer` hook that overlays call, and `handleBackPop` for the workspace's popstate
 * handler. The state machine itself is in `lib/back-stack-core` (and re-exported here).
 *
 * See `back-stack-core.ts` for how the single shared sentinel entry works.
 */
import { useEffect, useRef } from "react";
import {
  BACK_SENTINEL_KEY,
  BackStackController,
  isBackSentinelState,
  type BackHistoryPort,
} from "./back-stack-core";

export { BACK_SENTINEL_KEY, BackStackController, isBackSentinelState };
export type { BackHistoryPort };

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
