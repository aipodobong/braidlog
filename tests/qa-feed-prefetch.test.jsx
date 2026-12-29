// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NoteFeed } from "../web/src/components/NoteFeed";
import { createTranslator } from "../web/src/i18n";

it("observes only eligible cards while touch still primes an oversized note", () => {
  const prefetchDetail = vi.fn();
  const items = [15000, 15001, undefined].map((content_chars, index) => ({
    id: String(index), title: "Card", content_chars, tags_json: "[]", summary_l0: "",
    updated_at: "2026-12-30T00:00:00Z", last_actor: "author",
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback) { this.callback = callback; }
    observe(target) { this.callback([{ target, isIntersecting: true }]); }
    unobserve() {}
    disconnect() {}
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    act(() => root.render(<NoteFeed t={createTranslator("ko")} locale="ko" readOnly
      items={items} visibleItems={items} viewMode="list" folderPaths={[]} search=""
      scope="all" prefetchDetail={prefetchDetail} />));
    expect(prefetchDetail.mock.calls).toEqual([["0"], ["2"]]);
    host.querySelector('[data-card-id="1"]').dispatchEvent(new Event("touchstart", { bubbles: true }));
    expect(prefetchDetail).toHaveBeenLastCalledWith("1");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
