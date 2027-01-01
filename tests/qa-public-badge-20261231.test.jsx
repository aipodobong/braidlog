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
  const src = "/api/v1/files/" + "a".repeat(120) + ".jpg";
  const image = "![Screenshot.jpg](" + src + ")";
  const items = [
    { ...note, id: "public", shared: true },
    { ...note, id: "tagged", tags_json: '["work"]' },
    { ...note, id: "private" },
    { ...note, id: "photo", title: image.slice(0, 120), summary_l0: image, cover_image_url: src },
    { ...note, id: "external", title: "앞 ![원격](https://example.org/a) 뒤", cover_image_url: "https://example.org/a" },
    { ...note, id: "unsafe", cover_image_url: "/\\example.org/a" },
    { ...note, id: "data", cover_image_url: "data:image/png,x" },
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
    expect(card.querySelector("h3 button").textContent).toBe("Card");
    const photo = host.querySelector('[data-card-id="photo"]');
    expect(photo.textContent).not.toMatch(/!\[|Screenshot|\/api\/v1\/files\//);
    expect(photo.querySelector("h3 button").textContent).toBe("사진 메모");
    expect(photo.querySelector("h3 button").title).toBe("사진 메모");
    expect(photo.querySelector("img[data-cover]").getAttribute("src")).toBe(src);
    expect(host.querySelector('[data-card-id="external"] h3 button').textContent).toBe("앞 뒤");
    expect(host.querySelectorAll("[data-card-id] img")).toHaveLength(1);
    act(() => photo.querySelector("img").click());
    expect(openDetail).toHaveBeenCalledWith("photo");
    openDetail.mockClear();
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
