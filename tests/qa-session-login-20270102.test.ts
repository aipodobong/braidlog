// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { LoginPanel } from "../web/src/components/LoginPanel";
import { createTranslator } from "../web/src/i18n";
import { useWorkspace } from "../web/src/hooks/useWorkspace";
import { saveEditRecovery } from "../web/src/lib/edit-recovery";
import { saveSession, sessionToken } from "../web/src/lib/session-store";
import { getDraftText, setDraftText } from "../web/src/lib/draft-store";
import { fileAuthCookie } from "../web/src/lib/file-auth-cookie";

let ws: ReturnType<typeof useWorkspace>;
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const credential = crypto.randomUUID();
function Harness() {
  ws = useWorkspace();
  return null;
}
async function mount() {
  await act(async () => { root.render(createElement(Harness)); });
}
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.includes("/pages/a?")
    ? { id: "a", content_md: "body", version: 1, share_state: "private", title: "a" }
    : { items: [], paths: [], tags: [], actors: [], ok: true, total: 0 }));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  sessionStorage.clear();
});

it("defaults to an accessible unchecked remember control", () => {
  act(() => root.render(createElement(LoginPanel, { t: createTranslator("ko"), onSignedIn: vi.fn() })));
  const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(box.checked).toBe(false);
  expect(box.labels?.[0].textContent).toBe("이 기기에서 로그인 유지");
});

it.each([false, true])("scopes credentials, recovery and cached bodies (remember=%s)", async remember => {
  await mount();
  await act(async () => ws.signIn(credential, remember));
  const [active, other] = remember ? [localStorage, sessionStorage] : [sessionStorage, localStorage];
  expect(active.getItem("sn2.token") === credential).toBe(true);
  expect(other.getItem("sn2.token") === null).toBe(true);
  act(() => root.unmount());
  root = createRoot(host);
  await mount();
  expect(ws.token === credential).toBe(true);
  await act(async () => { await ws.openDetail("a"); });
  expect(ws.detail?.id).toBe("a");
  expect(Object.keys(localStorage).some(k => k.startsWith("sn2.body.v1."))).toBe(remember);
  expect(saveEditRecovery({ workspaceId: "w", identityId: "i", memoId: "a", baseVersion: 1,
    content: "draft", folder: "", updatedAt: Date.now() })).toBe(true);
  expect(Object.keys(active).some(k => k.startsWith("sn2.editRecovery."))).toBe(true);
  expect(Object.keys(other).some(k => k.startsWith("sn2.editRecovery."))).toBe(false);
});

it.each(["logout", "401"])("clears both stores and mounted data on %s", async reason => {
  saveSession(credential, true);
  await mount();
  await act(async () => { await ws.openDetail("a"); });
  const keys = ["sn2.token", "sn2.body.v1.a", "sn2.editRecovery.v1:a", "sn2.lc.v1.a"];
  for (const storage of [localStorage, sessionStorage]) for (const key of keys) storage.setItem(key, "x");
  await act(async () => {
    if (reason === "logout") await ws.signOut();
    else window.dispatchEvent(new Event("sn2-unauthorized"));
  });
  for (const storage of [localStorage, sessionStorage]) expect(keys.every(k => !storage.getItem(k))).toBe(true);
  expect(ws.detail).toBeNull();
  expect(ws.items).toHaveLength(0);
  expect(!ws.token).toBe(true);
});

it("survives blocked storage and prefers session credentials", async () => {
  localStorage.setItem("sn2.token", "old");
  sessionStorage.setItem("sn2.token", credential);
  expect(sessionToken() === credential).toBe(true);
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw Error("blocked"); });
  saveSession(credential);
  await mount();
  expect(ws.token === credential).toBe(true);
});

it("expires a mounted session at the deadline returned by auth/me", async () => {
  vi.useFakeTimers();
  saveSession(credential, true);
  vi.stubGlobal("fetch", async () => Response.json({ items: [], paths: [], actors: [], tags: [],
    expires_at: new Date(Date.now() + 1000).toISOString() }));
  await mount();
  expect(!!ws.token).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(!ws.token && !sessionToken()).toBe(true);
});

it.each([503, 0])("preserves draft and reports a failed write (%s)", async status => {
  saveSession(credential);
  await mount();
  await act(async () => { await ws.openDetail("a"); });
  act(() => {
    ws.setEditing(true);
    setDraftText("edit", "unsent", "reset");
  });
  saveEditRecovery({ workspaceId: location.origin, identityId: "local", memoId: "a", baseVersion: 1,
    content: "unsent", folder: "", updatedAt: Date.now() });
  vi.stubGlobal("fetch", async () => {
    if (!status) throw Error("offline");
    return new Response(null, { status });
  });
  await act(async () => { await ws.handleSaveEdit(); });
  expect(ws.editError).toBeTruthy();
  expect(ws.editing).toBe(true);
  expect(getDraftText("edit")).toBe("unsent");
  expect(Object.keys(sessionStorage).some(k => k.startsWith("sn2.editRecovery."))).toBe(true);
});

it("uses matching cookie lifetimes", () => {
  expect(fileAuthCookie(credential, true, false).includes("Max-Age")).toBe(false);
  expect(fileAuthCookie(credential, true, true).includes("Max-Age=2592000")).toBe(true);
  expect(fileAuthCookie(null, true, false).includes("Max-Age=0")).toBe(true);
});
