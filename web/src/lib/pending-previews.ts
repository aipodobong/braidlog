/**
 * Temporary thumbnails for images that are still being compressed or uploaded.
 *
 * The editor text only gets a `![name](pending://<jobId>)` placeholder the moment a paste lands;
 * this module holds the local object URL (or the same-origin proxy URL for a clipped web picture)
 * for that job so the strip under the editor can paint the real picture straight away. Entries
 * are removed when the upload settles; a `blob:` URL is revoked at that point so a phone session
 * never leaks the memory behind a pasted photo.
 *
 * Pure store (no React import) so Node contract tests can import it; the React binding lives in
 * `use-pending-previews.ts` (kept out of the root `tsc` program, which has no react types).
 */

const entries = new Map<string, string>();
const listeners = new Set<() => void>();
let snapshot: Record<string, string> = {};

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

/** The current jobId -> preview URL map (stable reference until the next change). */
export function getPendingPreviewsSnapshot(): Record<string, string> {
  return snapshot;
}

export function subscribePendingPreviews(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
