import { noteStorage, store, stored } from "./session-store";

// The root test program has Node storage types but no DOM globals.
declare const window: { location: { origin: string } };

export interface EditRecovery {
  workspaceId: string;
  identityId: string;
  memoId: string;
  baseVersion: number;
  content: string;
  folder: string;
  updatedAt: number;
}

const PREFIX = "sn2.editRecovery.v1:";
const OFF = "sn2.editRecovery.off";
const MAX_AGE = 7 * 24 * 3600 * 1000;

export function editRecoveryKey(workspaceId: string, identityId: string, memoId: string) {
  return `${PREFIX}${workspaceId}:${identityId}:${memoId}`;
}

export function isEditRecoveryEnabled() {
  return typeof window !== "undefined" && stored(OFF) !== "1";
}

export function setEditRecoveryEnabled(on: boolean) {
  store(OFF, on ? null : "1");
}

export function saveEditRecovery(rec: EditRecovery): boolean {
  if (rec.content.length > 200_000 || !isEditRecoveryEnabled()) return false;
  try {
    const storage = noteStorage();
    if (!storage) return false;
    storage.setItem(editRecoveryKey(rec.workspaceId, rec.identityId, rec.memoId), JSON.stringify(rec));
    return true;
  } catch {
    return false;
  }
}

export function readEditRecovery(workspaceId: string, identityId: string, memoId: string): EditRecovery | null {
  if (!isEditRecoveryEnabled()) return null;
  try {
    const key = editRecoveryKey(workspaceId, identityId, memoId);
    const raw = noteStorage()?.getItem(key);
    if (!raw) return null;
    const rec = JSON.parse(raw);
    if (!rec || rec.workspaceId !== workspaceId || rec.identityId !== identityId || rec.memoId !== memoId ||
        !Number.isFinite(rec.updatedAt) || !Number.isFinite(rec.baseVersion) ||
        typeof rec.content !== "string" || rec.content.length > 200_000 || typeof rec.folder !== "string") return null;
    if (Date.now() - rec.updatedAt > MAX_AGE) {
      noteStorage()?.removeItem(key);
      return null;
    }
    return rec;
  } catch {
    return null;
  }
}

export function clearEditRecovery(workspaceId: string, identityId: string, memoId: string) {
  try {
    if (typeof window !== "undefined") noteStorage()?.removeItem(editRecoveryKey(workspaceId, identityId, memoId));
  } catch { /* Storage may be blocked. */ }
}

export function clearAllEditRecoveries() {
  if (typeof window === "undefined") return;
  try {
    const storage = noteStorage();
    if (!storage) return;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(PREFIX)) storage.removeItem(key);
    }
  } catch { /* Storage may be blocked. */ }
}

// All edit entry points, including cached and deferred opens, use the same comparison.
export function recoveryForNote(identityId: string, note: {
  id: string; version: number; content_md: string; folder?: string | null;
}) {
  if (typeof window === "undefined") return null;
  const rec = readEditRecovery(window.location.origin, identityId, note.id);
  const folder = note.folder ?? "";
  if (!rec || (rec.content === note.content_md && rec.folder === folder)) return null;
  const conflict = rec.baseVersion === note.version ? null : {
    baseVersion: rec.baseVersion, draft: rec.content, latest: note.content_md, folderMine: rec.folder, folderTheirs: folder,
  };
  return { rec, conflict };
}
