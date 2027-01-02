// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { detailProps } from "./qa-note-detail-fixture";
import { useWorkspace } from "../web/src/hooks/useWorkspace";
import { NoteDetail } from "../web/src/components/NoteDetail";
import { merge3, hasMergeMarkers } from "../web/src/lib/merge3";
import { getDraftText, setDraftText } from "../web/src/lib/draft-store";
import { createTranslator } from "../web/src/i18n";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const t = createTranslator("ko");
const host = document.createElement("div");
host.style.width = "390px";
const token = crypto.randomUUID();
let root: ReturnType<typeof createRoot>;
function Pane({ version, latest }) {
  const [editing, setEditing] = useState(false);
  const [editConflict, setEditConflict] = useState(null);
  const props = detailProps({
    detail: { ...detailProps().detail, id: "n", version, content_md: latest, last_actor: "Agent" },
    identityId: "user", mergeToken: token, t, editing, setEditing, editConflict, setEditConflict,
  });
  return <NoteDetail {...props as never} />;
}
const button = (label: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent?.trim() === label)!;
async function collide(latest: string, version = 2) {
  await act(async () => root.render(<Pane version={version} latest={latest} />));
  await act(async () => button(t("note.editSave")).click());
}
function start(draft: string) {
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<Pane version={1} latest={"A\nB\nC"} />));
  act(() => host.querySelector<HTMLButtonElement>('[data-toolbar-primary="edit"]')!.click());
  act(() => setDraftText("edit", draft));
}
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  setDraftText("edit", "", "reset");
  vi.unstubAllGlobals();
});
it("stacks cards, applies choices to the draft and fetches the new base on another conflict", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ item: { content: "A\nB\nC" } }))
    .mockResolvedValueOnce(Response.json({ item: { content: "X\nB\nZ" } }));
  vi.stubGlobal("fetch", fetcher);
  start("a\nB\nc");
  await collide("X\nB\nZ");
  expect(fetcher.mock.calls[0][0]).toBe("/api/v1/pages/n/history?version=1");
  const cards = host.querySelectorAll("section.flex-col");
  expect(cards.length).toBe(2);
  expect(host.textContent).toContain("최신 변경 · Agent");
  expect(button("직접 수정").className).toContain("min-h-11");
  expect(button(t("note.conflictUseMine"))).toBeUndefined();
  act(() => button("내 변경").click());
  expect(button("병합본 적용").disabled).toBe(true);
  act(() => cards[1].querySelectorAll("button")[1].click());
  act(() => button("병합본 적용").click());
  expect(getDraftText("edit")).toBe("a\nB\nZ");
  await collide("other\nB\nZ", 3);
  expect(fetcher.mock.calls.at(-1)[0]).toBe("/api/v1/pages/n/history?version=2");
  act(() => button("직접 수정").click());
  act(() => button("병합본 적용").click());
  expect(getDraftText("edit")).toContain("<<<<<<< mine\na\n=======\nother\n>>>>>>> theirs");
});
it("applies a clean merge without a whole-document choice", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ item: { content: "A\nB\nC" } })));
  start("a\nB\nC");
  await collide("A\nB\nz");
  act(() => button("병합본 적용").click());
  expect(getDraftText("edit")).toBe("a\nB\nz");
});
it("keeps the manual comparison when history is missing", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
  start("mine");
  await collide("latest");
  expect(host.textContent).toContain(t("merge.missing"));
  expect(button(t("note.conflictUseTheirs"))).toBeTruthy();
  act(() => button(t("note.conflictUseMine")).click());
  expect(getDraftText("edit")).toBe("mine");
});

it("re-reads the winning note on consecutive PUT conflicts and advances expected_version", async () => {
  let ws: ReturnType<typeof useWorkspace>;
  function Workspace() {
    ws = useWorkspace();
    if (!ws.detail) return null;
    const props = detailProps({
      detail: ws.detail, identityId: "user", mergeToken: token, editing: ws.editing, setEditing: ws.setEditing,
      editConflict: ws.editConflict, setEditConflict: ws.setEditConflict, handleSaveEdit: ws.handleSaveEdit,
    });
    return <NoteDetail {...props as never} />;
  }
  const note = { ...detailProps().detail, version: 1, content_md: "base" };
  const events: string[] = [];
  sessionStorage.setItem("sn2.token", token);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      events.push("put" + body.expected_version);
      note.version++;
      note.content_md = "winner" + note.version;
      return Response.json({ current_version: note.version }, { status: 409 });
    }
    if (url.includes("/history?version=")) {
      events.push("base" + url.split("version=")[1]);
      return Response.json({ item: { content: note.version === 2 ? "base" : "winner2" } });
    }
    if (url.endsWith("/pages/" + note.id)) events.push("get" + note.version);
    if (url.includes("/pages/" + note.id)) return Response.json(note);
    return Response.json({ ok: true, items: [], total: 0, paths: [], tags: [], actors: [] });
  });
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Workspace />));
  await act(async () => { await ws.openDetail(note.id); });
  act(() => host.querySelector<HTMLButtonElement>('[data-toolbar-primary="edit"]')!.click());
  act(() => setDraftText("edit", "mine"));
  events.length = 0;
  await act(async () => button(t("note.editSave")).click());
  act(() => button("내 변경").click());
  act(() => button("병합본 적용").click());
  await act(async () => button(t("note.editSave")).click());
  expect(events).toEqual(["put1", "get2", "base1", "put2", "get3", "base2"]);
  expect(host.textContent).toContain("winner3");
});

it("requires confirmation for a manual conflict and ignores Markdown examples", async () => {
  const draft = merge3("base", "mine", "theirs").merged;
  expect(hasMergeMarkers(draft)).toBe(true);
  for (const wrapper of ["```", "~~~", "`"]) {
    expect(hasMergeMarkers(wrapper + "\n" + draft + "\n" + wrapper)).toBe(false);
  }
  expect(hasMergeMarkers("Example <<<<<<< mine\n=======\n>>>>>>> theirs")).toBe(false);
  let ws: ReturnType<typeof useWorkspace>;
  function Workspace() { ws = useWorkspace(); return null; }
  const note = detailProps().detail;
  sessionStorage.setItem("sn2.token", token);
  const put = vi.fn();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") put();
    return Response.json(url.includes("/pages/") ? note : { items: [], paths: [], tags: [], actors: [], total: 0 });
  });
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm", confirm);
  root = createRoot(host);
  await act(async () => root.render(<Workspace />));
  await act(async () => { await ws.openDetail(note.id); });
  act(() => setDraftText("edit", draft));
  await act(async () => { await ws.handleSaveEdit(); });
  expect(confirm).toHaveBeenCalledWith(t("merge.unresolved"));
  expect(put).not.toHaveBeenCalled();
  await act(async () => { await ws.handleSaveEdit(); });
  expect(put).toHaveBeenCalledTimes(1);
});
