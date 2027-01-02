// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoteDetail } from "../web/src/components/NoteDetail";
import { Modals } from "../web/src/components/Modals";
import { createTranslator } from "../web/src/i18n";
import { useWorkspace } from "../web/src/hooks/useWorkspace";
import { detailProps } from "./qa-note-detail-fixture";

const t = createTranslator("ko");
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
let ws: ReturnType<typeof useWorkspace>;
const button = () => host.querySelector<HTMLButtonElement>("[data-share-state]")!;
beforeEach(() => {
  root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

it.each(["unknown", "public"])("renders %s without a background", detailShareState => {
  act(() => root.render(<NoteDetail {...detailProps({ detailShareState }) as never} />));
  const unknown = detailShareState === "unknown";
  expect(button().textContent).toBe(unknown ? "?" : "");
  expect(button().style.color).toBe(unknown ? "var(--muted)" : "var(--success-text)");
  expect(button().style.backgroundColor).toBe("");
  expect(button().getAttribute("aria-label")).toContain(t(unknown ? "share.toolbarUnknown" : "share.liveLink"));
});

it.each(["none", "published"])("distinguishes link and blog (%s) in both surfaces", blog => {
  const detail = { ...detailProps().detail, visibility: { blog, link: "live" } };
  const modal = { t, detail, shareOpen: true, shareState: "ready", shareInfo: { shared: true } };
  act(() => root.render(<>
    <NoteDetail {...detailProps({ detail, detailShareState: "public" }) as never} />
    <Modals {...modal as ComponentProps<typeof Modals>} />
  </>));
  for (const text of [button().getAttribute("aria-label")!, host.textContent!]) {
    expect(text).toContain(t("share.liveLink"));
    expect(text.includes(t("share.liveBlog"))).toBe(blog === "published");
  }
});

function Harness() {
  ws = useWorkspace();
  return ws.detail ? <>
    <NoteDetail {...detailProps({ detail: ws.detail, detailShareState: ws.detailShareState }) as never} />
    <Modals {...{ t, shareOpen: ws.shareOpen, shareInfo: ws.shareInfo, shareState: ws.shareState } as ComponentProps<typeof Modals>} />
  </> : null;
}

it("expires a detail response without opening the panel", async () => {
  vi.useFakeTimers();
  sessionStorage.setItem("sn2.token", crypto.randomUUID());
  const note = { ...detailProps().detail, shared: true, share_state: "public",
    expires_at: new Date(Date.now() + 2000).toISOString() };
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.includes("?with_share") ? note :
    { ok: true, items: url.includes("/query") ? [note] : [], total: 1, paths: [], tags: [], actors: [] }));
  await act(async () => root.render(<Harness />));
  await act(async () => { await ws.openDetail(note.id); });
  expect(button().dataset.shareState).toBe("public");
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(button().dataset.shareState).toBe("private");
  expect(ws.items[0].shared).toBe(false);
});

it("patches list badges and expires an open panel and toolbar without refetching", async () => {
  vi.useFakeTimers();
  sessionStorage.setItem("sn2.token", crypto.randomUUID());
  const note = { ...detailProps().detail, shared: false, share_state: "private" };
  const api = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/share")) return Response.json({ shared: init?.method === "POST",
      expires_at: new Date(Date.now() + 1500).toISOString() });
    if (url.includes("?with_share")) return Response.json(note);
    return Response.json({ ok: true, items: url.includes("/query") ? [note] : [],
      total: 1, paths: [], tags: [], actors: [] });
  });
  vi.stubGlobal("fetch", api);
  await act(async () => root.render(<Harness />));
  await act(async () => { await ws.openDetail(note.id); });
  await act(async () => { await ws.openShare(); });
  for (const enabled of [true, false, true]) {
    await act(async () => { await ws.setShareEnabled(enabled); });
    expect(ws.items[0].shared).toBe(enabled);
    expect(ws.items[0].visibility?.link).toBe(enabled ? "live" : "none");
  }
  expect(button().dataset.shareState).toBe("public");
  const shareCalls = () => api.mock.calls.filter(([url]) => url.endsWith("/share")).length;
  const before = shareCalls();
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(shareCalls()).toBe(before);
  expect(button().dataset.shareState).toBe("private");
  expect(button().getAttribute("aria-label")).toBe(t("share.button"));
  expect(ws.items[0].visibility?.link).toBe("expired");
  expect(host.textContent).toContain(t("share.expiredHint"));
});
