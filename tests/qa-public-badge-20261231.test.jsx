// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NoteFeed } from "../web/src/components/NoteFeed";
import { createTranslator } from "../web/src/i18n";

it("shows 공개 중 only on a publicly shared card", () => {
  const note = { title: "Card", tags_json: "[]", summary_l0: "", updated_at: "2026-12-30T00:00:00Z", last_actor: "author" };
  const items = [{ ...note, id: "public", shared: true }, { ...note, id: "private" }];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    act(() => root.render(<NoteFeed t={createTranslator("ko")} locale="ko" readOnly
      items={items} visibleItems={items} viewMode="list" folderPaths={[]} search="" scope="all" />));
    expect(host.querySelector('[data-card-id="public"]').textContent).toContain("🌐 공개 중");
    expect(host.querySelector('[data-card-id="private"]').textContent).not.toContain("공개 중");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
