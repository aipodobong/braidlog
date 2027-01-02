declare const window: { localStorage: Storage; sessionStorage: Storage };

const TOKEN = "sn2.token";

export function browserStorage(persistent: boolean): Storage | undefined {
  try {
    return persistent ? window.localStorage : window.sessionStorage;
  } catch { return undefined; }
}

export function stored(key: string, persistent = true) {
  try { return browserStorage(persistent)?.getItem(key) ?? null; }
  catch { return null; }
}

export function store(key: string, value: string | null, persistent = true) {
  try {
    const storage = browserStorage(persistent);
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, value);
  } catch { /* Storage blocked or full. The workspace can still run in memory. */ }
}

export function sessionCredential() {
  return stored(TOKEN, false);
}

export function sessionToken() {
  return sessionCredential() || stored(TOKEN) || "";
}

// The credential location doubles as the preference, including legacy logins.
export function remembered(token = sessionToken()) {
  return !!token && !sessionCredential() && stored(TOKEN) === token;
}

export function noteStorage() {
  return browserStorage(remembered());
}

export function clearReaderData() {
  for (const persistent of [false, true]) {
    store(TOKEN, null, persistent);
    const storage = browserStorage(persistent);
    if (!storage) continue;
    try {
      for (let i = storage.length - 1; i >= 0; i--) {
        const key = storage.key(i);
        if (key && key !== "sn2.editRecovery.off" &&
            /^sn2\.(editRecovery|body|lc|composerDraft)\./.test(key)) store(key, null, persistent);
      }
    } catch { /* Try the other storage even when enumeration is blocked. */ }
  }
}

export function saveSession(token: string, remember = false) {
  if (sessionToken() !== token || remembered() !== remember) clearReaderData();
  store(TOKEN, null, !remember);
  store(TOKEN, token, remember);
}
