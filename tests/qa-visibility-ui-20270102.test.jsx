// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NoteFeed } from "../web/src/components/NoteFeed";
import { createTranslator } from "../web/src/i18n";

it.each(["gallery", "list"])("renders visibility badges and shared filters in %s", (viewMode) => {
  const note = { title: "Card", tags_json: "[]", summary_l0: "", updated_at: "2026-12-30T00:00:00Z", last_actor: "author" };
  const items = [
    { ...note, id: "link", visibility: { link: "live", blog: "none" } },
    { ...note, id: "blog", visibility: { link: "none", blog: "published" } },
    { ...note, id: "both", visibility: { link: "live", blog: "published", modified: true } },
    { ...note, id: "scheduled", visibility: { link: "none", blog: "scheduled" } },
    { ...note, id: "private", shared: true, visibility: { link: "none", blog: "none" } },
    { ...note, id: "legacy", shared: true },
  ];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const select = vi.fn();
  const t = createTranslator("ko");
  const render = (scope) => act(() => root.render(
    <NoteFeed t={t} locale="ko" items={items} visibleItems={items} viewMode={viewMode}
      folderPaths={[]} folderFilter={null} search="" scope={scope} visibilityFilter="blog" setVisibilityFilter={select} />
  ));
  const card = (id) => host.querySelector(`[data-card-id="${id}"]`);
  const chips = () => [...host.querySelectorAll(`[role="group"][aria-label="${t("nav.shared")}"] button`)];
  try {
    render("all");
    expect(chips()).toHaveLength(0);
    expect(card("link").textContent).toContain("🔗 링크 공개");
    expect(card("blog").textContent).toContain("🌐 블로그 발행");
    expect(card("blog").textContent).not.toContain("수정");
    for (const badge of ["🔗 링크 공개", "🌐 블로그 발행", "🟠 공개본 이후 수정"]) {
      expect(card("both").textContent).toContain(badge);
    }
    expect(card("scheduled").textContent).toContain("🕒 발행 예약");
    expect(card("private").lastElementChild).toBe(card("private").querySelector("p"));
    expect(card("legacy").textContent).toContain("🌐 공개 중");
    render("shared");
    expect(chips().map((b) => b.textContent)).toEqual(["전체", "링크 공개", "블로그 발행", "발행 예약"]);
    expect(chips().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "true", "false"]);
    act(() => chips()[3].click());
    expect(select).toHaveBeenCalledWith("scheduled");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
