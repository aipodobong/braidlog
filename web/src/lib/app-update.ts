declare const __BRAIDLOG_SHA__: string;

/** Git revision injected by the app build. */
export const RUNNING_BUILD_SHA = typeof __BRAIDLOG_SHA__ === "string" ? __BRAIDLOG_SHA__ : "";
export const UPDATE_RELOAD_KEY = "sn2.updateReloadedFor";

export const UPDATE_DISMISSED_KEY = "sn2.updateDismissedFor";

type GuardStorage = Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;

// The root tests compile this browser module with Workers globals.
declare const window: { sessionStorage: GuardStorage };

function isBuildSha(value: string | null | undefined): value is string {
  return typeof value === "string" && /^[0-9a-f]{4,64}$/i.test(value);
}

export function isNewBuildRunning(runningSha: string, serverSha: string | null | undefined): boolean {
  return isBuildSha(runningSha) && isBuildSha(serverSha) && runningSha !== serverSha;
}

export async function fetchServerBuildSha(fetchImpl?: typeof fetch): Promise<string | null> {
  try {
    const options: RequestInit & { cache: "no-store" } = { cache: "no-store" };
    const response = await (fetchImpl ?? fetch)("/api/v1/health", options);
    if (!response.ok) return null;
    const health = (await response.json()) as { build_sha?: unknown };
    return typeof health.build_sha === "string" ? health.build_sha : null;
  } catch {
    return null;
  }
}

/** Claim one attempt per target. Even accessing window.sessionStorage can throw. */
export function claimAutoReload(targetSha: string, storage?: GuardStorage): boolean {
  try {
    const store = storage === undefined ? window.sessionStorage : storage;
    if (!store || store.getItem(UPDATE_RELOAD_KEY) === targetSha) return false;
    store.setItem(UPDATE_RELOAD_KEY, targetSha);
    return true;
  } catch {
    return false;
  }
}

export function clearAutoReloadGuard(storage?: GuardStorage): void {
  try {
    const store = storage === undefined ? window.sessionStorage : storage;
    store?.removeItem(UPDATE_RELOAD_KEY);
    store?.removeItem(UPDATE_DISMISSED_KEY);
  } catch {
    // Storage unavailable. Automatic reloads will also be disabled.
  }
}

export function dismissUpdateFor(serverSha: string, storage?: GuardStorage): void {
  try {
    (storage === undefined ? window.sessionStorage : storage)?.setItem(UPDATE_DISMISSED_KEY, serverSha);
  } catch {
    // The current banner still closes when storage is blocked.
  }
}

export function isUpdateDismissed(serverSha: string, storage?: GuardStorage): boolean {
  try {
    return (storage === undefined ? window.sessionStorage : storage)?.getItem(UPDATE_DISMISSED_KEY) === serverSha;
  } catch {
    return false;
  }
}

export type UpdateDecision = "none" | "reload" | "prompt";

export function decideUpdate(input: {
  runningSha: string;
  serverSha: string | null | undefined;
  hasUnsavedWork: boolean;
  storage?: GuardStorage;
}): UpdateDecision {
  const { runningSha, serverSha, hasUnsavedWork, storage } = input;
  if (!serverSha || !isNewBuildRunning(runningSha, serverSha)) {
    if (isBuildSha(serverSha) && runningSha === serverSha) clearAutoReloadGuard(storage);
    return "none";
  }
  if (isUpdateDismissed(serverSha, storage)) return "none";
  if (hasUnsavedWork || !claimAutoReload(serverSha, storage)) return "prompt";
  return "reload";
}
