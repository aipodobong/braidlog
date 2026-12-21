/**
 * Temporary thumbnails for images that are still being compressed or uploaded.
 *
 * The editor text only gets a `![name](pending://<jobId>)` placeholder the moment a paste lands;
 * this module holds the local object URL (or the same-origin proxy URL for a clipped web picture)
 * for that job so the strip under the editor can paint the real picture straight away. Entries
 * are removed when the upload settles; a `blob:` URL is revoked at that point so a phone session
 * never leaks the memory behind a pasted photo.
 */

import { useSyncExternalStore } from "react";

const entries = new Map<string, string>();
const listeners = new Set<() => void>();
let snapshot: Record<string, string> = {};
const EMPTY: Record<string, string> = {};

function revoke(url: string): void {
  if (!url.startsWith("blob:")) return;
  try {
    const api = typeof URL !== "undefined" ? (URL as unknown as { revokeObjectURL?: (value: string) => void }) : undefined;
    if (api && typeof api.revokeObjectURL === "function") api.revokeObjectURL(url);
  } catch {
    // Nothing to clean up in a runtime without object URLs (tests).
  }
}

function emit(): void {
  snapshot = Object.fromEntries(entries.entries());
  for (const listener of listeners) listener();
}

export function registerPendingPreview(jobId: string, url: string): void {
  if (!jobId || !url) return;
  const previous = entries.get(jobId);
  if (previous === url) return;
  if (previous) revoke(previous);
  entries.set(jobId, url);
  emit();
}

export function clearPendingPreview(jobId: string): void {
  const url = entries.get(jobId);
  if (url === undefined) return;
  entries.delete(jobId);
  revoke(url);
  emit();
}

export function getPendingPreview(jobId: string): string | undefined {
  return entries.get(jobId);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Subscribe a component to the whole pending map (a few jobs at most, so one snapshot is fine). */
export function usePendingPreviews(): Record<string, string> {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => EMPTY,
  );
}
