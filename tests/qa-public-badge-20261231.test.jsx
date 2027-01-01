// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NoteFeed } from "../web/src/components/NoteFeed";
import { createTranslator } from "../web/src/i18n";

it.each(["gallery", "list"])("keeps only badges and tags in the %s card footer", (viewMode) => {
  const t = createTranslator("ko");
  const openDetail = vi.fn();
  const prefetchDetail = vi.fn();
  const note = { title: "Card", tags_json: "[]", summary_l0: "", updated_at: "2026-12-30T00:00:00Z", last_actor: "author" };
  const items = [
    { ...note, id: "public", shared: true },
    { ...note, id: "tagged", tags_json: '["work"]' },
    { ...note, id: "private" },
  ];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(<NoteFeed t={t} locale="ko" openDetail={openDetail} prefetchDetail={prefetchDetail}
      items={items} visibleItems={items} viewMode={viewMode} folderPaths={[]} search="" scope="all" />));
    for (const card of host.querySelectorAll("[data-card-id]")) {
      expect(card.textContent).not.toContain(t("note.expand"));
      expect(card.querySelector(`button[aria-label="${t("note.edit")}"]`)).toBeNull();
    }
    expect(host.querySelector('[data-card-id="public"]').textContent).toContain("🌐 공개 중");
    expect(host.querySelector('[data-card-id="tagged"]').textContent).toContain("#work");
    const card = host.querySelector('[data-card-id="private"]');
    expect(card.textContent).not.toContain("공개 중");
    expect(card.lastElementChild).toBe(card.querySelector("p"));

    act(() => card.click());
    expect(openDetail.mock.calls).toEqual([["private"]]);
    const title = card.querySelector("h3 button");
    prefetchDetail.mockClear();
    act(() => title.focus());
    expect(document.activeElement).toBe(title);
    expect(prefetchDetail).toHaveBeenCalledWith("private");
    act(() => title.click());
    expect(openDetail.mock.calls).toEqual([["private"], ["private"]]);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
