// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Modals } from "../web/src/components/Modals";
import { createTranslator } from "../web/src/i18n";
import { useCollabSurfaces } from "../web/src/hooks/workspace/useCollabSurfaces";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
it("renders metadata first and loads only the chosen snapshot with retry", async () => {
  const t = createTranslator("ko");
  const row = { id: "s", version: 2, actor: "Editor", actor_kind: "agent", created_at: "2027-01-01T12:00:00Z",
    edit_reason: "교정", reason: "edit", change_summary: { lines_added: 3, lines_removed: 2 } };
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ items: [row] }))
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(Response.json({ item: { ...row, content: "old text" } }));
  vi.stubGlobal("fetch", fetcher);
  const host = document.createElement("div");
  const root = createRoot(host);
  let rows = [], pick = null;
  const noop = () => {};
  const detail = { id: "n", version: 3, content_md: "now" };
  const actions = () => useCollabSurfaces({
    t, detail, noteUnauthorized: () => false, historyRows: rows, historyPick: pick, authHeaders: () => ({}), openNoteIdRef: { current: "n" },
    setHistoryPick: id => { pick = id; }, setHistoryRows: value => { rows = typeof value === "function" ? value(rows) : value; },
    setHistoryBusy: noop, setHistoryOpen: noop, setHistoryCurrent: noop, showToast: noop,
  } as never);
  const draw = () => act(() => root.render(<Modals {...{
    historyOpen: true, historyRows: rows, historyPick: pick, historyCurrent: 3, historyPreview: rows.find(r => r.id === pick),
    setHistoryPick: actions().selectHistory, t, locale: "ko", detail,
  } as never} />));
  try {
    await actions().openHistory();
    draw();
    expect(fetcher.mock.calls.map(c => c[0])).toEqual(["/api/v1/pages/n/history?fields=meta"]);
    for (const value of ["v2", "🤖", "Editor", "교정", "+3 −2"]) expect(host.textContent).toContain(value);
    expect(host.querySelector("time")?.dateTime).toBe(row.created_at);
    await act(async () => host.querySelector("button[aria-pressed]").click());
    draw();
    expect(host.textContent).toContain(t("error.actionFailed"));
    await act(async () => host.querySelector("button[aria-pressed]").click());
    draw();
    expect(fetcher.mock.calls.slice(1).map(c => c[0])).toEqual(Array(2).fill("/api/v1/pages/n/history?version=2"));
    expect(host.textContent).toContain("old text");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
