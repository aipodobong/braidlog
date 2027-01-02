// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { createBraidlogApp } from "../src/app";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter";
import { Modals } from "../web/src/components/Modals";
import { createTranslator } from "../web/src/i18n";
import { useCollabSurfaces } from "../web/src/hooks/workspace/useCollabSurfaces";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
it("compares each snapshot to its successor and keeps bodies opt-in", async () => {
  const storage = new NodeSqliteAdapter(":memory:", readFileSync("migrations/0001_init.sql", "utf8"));
  const auth = crypto.randomUUID();
  const app = createBraidlogApp({ storage, bootstrapTokens: { [auth]: { agentId: "writer", role: "write" } } });
  const headers = { Authorization: "Bearer " + auth, "Content-Type": "application/json" };
  const request = async (path, method = "GET", data?) => {
    const res = await app.request("/api/v1/" + path, { method, headers, body: JSON.stringify(data) });
    expect(res.ok).toBe(true);
    return res.json();
  };
  try {
    const { id } = await request("ingest", "POST", { content: "# Title\nA" });
    const path = "pages/" + id;
    await request(path, "PUT", { expected_version: 1, content_md: "# Title\nA\nB" });
    await request(path, "PUT", { expected_version: 2, content_md: "# Title\nC" });
    const { items } = await request(path + "/history");
    expect(items.map(row => row.change_summary)).toEqual([
      { lines_added: 1, lines_removed: 2 }, { lines_added: 1, lines_removed: 0 },
    ]);
    for (const row of items) expect(row).not.toHaveProperty("content");
    expect((await request(path + "/history?version=1")).item.content).toBe("# Title\nA");
  } finally { storage.close(); }
});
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
    t, detail, historyRows: rows, historyPick: pick, authHeaders: () => ({}), openNoteIdRef: { current: "n" },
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
