// @vitest-environment jsdom
import { listCacheFor } from "../web/src/hooks/useListCache";
import { useShare } from "../web/src/hooks/workspace/useShare";
import { act, useState, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { Modals } from "../web/src/components/Modals";
import { createTranslator } from "../web/src/i18n";

it("renders expiry presets, custom time and expired recovery independently of the share toggle", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  const setShareEnabled = vi.fn(), setShareExpiry = vi.fn();
  const t = createTranslator("ko");
  const render = (days: number | null, shared = true) => {
    const expires_at = days === null ? null : new Date(Date.now() + days * 86_400_000).toISOString();
    const props = {
      t, locale: "ko", shareOpen: true, shareState: "ready", shareInfo: { shared, expires_at },
      shareUrl: "/example", setShareEnabled, setShareExpiry,
    } as ComponentProps<typeof Modals>;
    act(() => root.render(<Modals {...props} />));
    return Array.from(host.querySelectorAll<HTMLButtonElement>('[aria-label="링크 만료"] button'));
  };
  const buttons = render(null);
  expect(buttons.map(b => b.textContent)).toEqual(["영구", "1일", "7일", "30일"]);
  expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
  act(() => buttons[2].click());
  expect(setShareExpiry).toHaveBeenCalledWith({ expires_in_days: 7 });
  expect(render(7)[2].getAttribute("aria-pressed")).toBe("true");
  expect(render(12).every(b => b.getAttribute("aria-pressed") === "false")).toBe(true);
  expect(host.textContent).toContain("만료: ");
  const expired = render(-1, false);
  expect(host.textContent).toContain(t("share.expiredHint"));
  expect(host.querySelector("input[readonly]")).toBeNull();
  act(() => expired[0].click());
  expect(setShareExpiry).toHaveBeenLastCalledWith({ expires_at: null });
  expect(setShareEnabled).not.toHaveBeenCalled();
});

it.each(["timer", "visibilitychange", "pageshow", "online"])("expires a list without a detail via %s", trigger => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const listCache = listCacheFor(crypto.randomUUID())!;
  const row = { id: "n", shared: true, expires_at: new Date(Date.now() + 1000).toISOString(), visibility: { link: "live" } };
  listCache.put("surface=query", { items: [row] }, "old");
  let rows: unknown[];
  function List() {
    const [items, setItems] = useState([row]);
    const [allItems, setAllItems] = useState([row]);
    rows = [...items, ...allItems];
    useShare({ state: { items, allItems, setItems, setAllItems, openNoteIdRef: { current: null },
      setDetail: vi.fn(), cache: { detailOf: () => null }, listCache } as never });
    return null;
  }
  act(() => root.render(<List />));
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  act(() => {
    if (trigger === "timer") vi.advanceTimersByTime(1000);
    else {
      vi.setSystemTime(Date.now() + 2000);
      (trigger === "visibilitychange" ? document : window).dispatchEvent(new Event(trigger));
    }
  });
  for (const item of rows!) expect(item).toMatchObject({ shared: false, share_state: "private", visibility: { link: "expired" } });
  expect(listCache.peek("surface=query")).toMatchObject({ etag: null, body: { items: [{ shared: false, visibility: { link: "expired" } }] } });
  listCache.forget("surface=query");
});
