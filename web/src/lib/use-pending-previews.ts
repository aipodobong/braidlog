import { useSyncExternalStore } from "react";
import { getPendingPreviewsSnapshot, subscribePendingPreviews } from "./pending-previews";

const EMPTY: Record<string, string> = {};

/** Subscribe a component to the pending previews map (one snapshot, a few jobs at most). */
export function usePendingPreviews(): Record<string, string> {
  return useSyncExternalStore(subscribePendingPreviews, getPendingPreviewsSnapshot, () => EMPTY);
}
