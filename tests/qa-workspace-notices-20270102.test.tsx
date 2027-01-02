// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { App } from "../web/src/App";
import * as workspace from "../web/src/hooks/useWorkspace";
import { decideUpdate, dismissUpdateFor, isUpdateDismissed, UPDATE_DISMISSED_KEY } from "../web/src/lib/app-update";

it("dismisses only the current revision and tolerates blocked storage", () => {
  const input = { runningSha: "abc1234", serverSha: "abc1235", hasUnsavedWork: true };
  dismissUpdateFor(input.serverSha);
  expect(decideUpdate(input)).toBe("none");
  expect(decideUpdate({ ...input, serverSha: "abc1236" })).toBe("prompt");
  expect(decideUpdate({ ...input, serverSha: input.runningSha })).toBe("none");
  expect(sessionStorage.getItem(UPDATE_DISMISSED_KEY)).toBeNull();
  const fail = () => { throw Error("blocked"); };
  const storage = { getItem: fail, setItem: fail, removeItem: fail };
  dismissUpdateFor(input.serverSha, storage);
  expect(isUpdateDismissed(input.serverSha, storage)).toBe(false);
  expect(decideUpdate({ ...input, storage })).toBe("prompt");
  expect(decideUpdate({ ...input, storage, serverSha: input.runningSha })).toBe("none");
});

async function mount(code = "not_found") {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  sessionStorage.setItem("sn2.token", crypto.randomUUID());
  vi.stubGlobal("fetch", async (url: string) => url.includes("/pages/")
    ? new Response(code, { status: 404 })
    : Response.json({ items: [], total: 0, paths: [], tags: [], actors: [] }));
  const useWorkspace = workspace.useWorkspace;
  let ws!: ReturnType<typeof useWorkspace>;
  vi.spyOn(workspace, "useWorkspace").mockImplementation(() => ws = useWorkspace());
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    localStorage.clear();
    window.history.replaceState(null, "", "/");
  });
  await act(async () => root.render(<App />));
  return { host, current: () => ws };
}

it("places a dismissible update between header and main", async () => {
  const { host, current } = await mount();
  const { t, setUpdateReady } = current();
  act(() => setUpdateReady("abc1235"));
  const banner = host.querySelector("header + [role=status]")!;
  expect(banner.nextElementSibling?.tagName).toBe("MAIN");
  expect(banner.className).not.toMatch(/fixed|pointer-events-none/);
  expect(banner.textContent).toContain(t("update.available"));
  expect(banner.textContent).toContain(t("update.action"));
  act(() => banner.querySelector<HTMLButtonElement>('button[aria-label="' + t("common.close") + '"]')!.click());
  expect(host.contains(banner)).toBe(false);
  expect(isUpdateDismissed("abc1235")).toBe(true);
});

it.each(["not_found", "page_trashed"])("keeps %s visible until return to list", async code => {
  const { host, current } = await mount(code);
  const key = code === "page_trashed" ? "error.pageTrashed" : "error.noteNotFound";
  const { t, openDetail } = current();
  const main = host.querySelector("main")!;
  main.scrollTo = vi.fn();
  vi.useFakeTimers();
  await act(async () => { await openDetail("abc12345"); });
  expect(current().missingNoteNotice).toBe(key);
  expect(current().toast).toBeFalsy();
  expect(location.pathname).toBe("/");
  act(() => { vi.advanceTimersByTime(6000); });
  const notice = host.querySelector("header + [role=status]")!;
  expect(notice.textContent).toContain(t(key));
  expect(notice.textContent).toContain(t("note.backToList"));
  act(() => notice.querySelector("button")!.click());
  expect(current().missingNoteNotice).toBeNull();
  expect(main.scrollTo).toHaveBeenCalledWith({ top: 0 });
});
