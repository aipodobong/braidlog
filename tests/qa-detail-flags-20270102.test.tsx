// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi, onTestFinished } from "vitest";
import { NoteDetail } from "../web/src/components/NoteDetail";
import { useWorkspace } from "../web/src/hooks/useWorkspace";
import { detailProps } from "./qa-note-detail-fixture";

function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
    sessionStorage.clear();
    localStorage.clear();
    window.history.replaceState(null, "", "/");
    vi.unstubAllGlobals();
  });
  return { host, root };
}

it.each([7999, 8000, 8001, 50000])("preserves the painted %i-character body on metadata updates", async size => {
  const { host, root } = mount();
  const note = { ...detailProps().detail, content_md: "A".repeat(size) };
  const draw = () => act(() => root.render(<NoteDetail {...detailProps({ detail: { ...note } }) as never} />));
  vi.stubGlobal("scheduler", { yield: async () => {} });
  const settle = () => act(async () => {});
  draw();
  await settle();
  expect(host.textContent).toContain(note.content_md);
  host.scrollTop = 325;
  for (const field of ["pinned", "pinned", "status", "status"]) {
    note.version++;
    if (field === "pinned") note.pinned = !note.pinned;
    else note.status = note.status === "archived" ? "normal" : "archived";
    draw();
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(host.textContent).toContain(note.content_md);
    expect(host.scrollTop).toBe(325);
  }
  note.content_md = "B".repeat(size);
  draw();
  expect(host.textContent).not.toContain("A".repeat(size));
  if (size > 8000) expect(host.querySelector('[aria-busy="true"]')).toBeTruthy();
  await settle();
  expect(host.textContent).toContain(note.content_md);
  note.id = "another";
  note.content_md = "next";
  draw();
  expect(host.textContent).not.toContain("B".repeat(size));
});

it.each(["pin", "archive", "restore", "purge", "revoke", "trash"])("ends a rejected session for %s", async action => {
  const { root } = mount();
  const note = detailProps().detail;
  sessionStorage.setItem("sn2.token", crypto.randomUUID());
  let ws: ReturnType<typeof useWorkspace>;
  function Workspace() { ws = useWorkspace(); return null; }
  let denied = false;
  vi.stubGlobal("confirm", () => true);
  vi.stubGlobal("fetch", async (url: string) => {
    if (denied) return new Response(null, { status: 401 });
    return Response.json(url.includes("/pages/") ? note : { items: [], total: 0, paths: [], tags: [], actors: [] });
  });
  await act(async () => root.render(<Workspace />));
  await act(async () => { await ws.openDetail(note.id); });
  const event = vi.fn();
  window.addEventListener("sn2-unauthorized", event, { once: true });
  denied = true;
  await act(async () => {
    if (action === "pin" || action === "archive") await ws.setMemoFlag(action === "pin" ? "pinned" : "status");
    if (action === "restore") await ws.restoreTrashed(note.id);
    if (action === "purge") await ws.purgeTrashed(note.id);
    if (action === "revoke") await ws.revokeToken({ id: "test" } as never);
    if (action === "trash") await ws.openTrash();
  });
  expect(event).toHaveBeenCalledOnce();
});

it("patches a long open note without fetching it again or resetting scroll when list length changes", async () => {
  const { root, host } = mount();
  const note = { ...detailProps().detail, content_md: "long ".repeat(10000), pinned: false, status: "normal" };
  let ws: ReturnType<typeof useWorkspace>;
  function Workspace() {
    ws = useWorkspace();
    return <main ref={ws.mainRef}>{ws.detail?.content_md}</main>;
  }
  sessionStorage.setItem("sn2.token", crypto.randomUUID());
  let reads = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST" && url.includes("/pages/")) {
      note.version++;
      if (url.endsWith("pin")) note.pinned = !note.pinned;
      else note.status = note.status === "normal" ? "archived" : "normal";
      return Response.json({ version: note.version, status: note.status, pinned: note.pinned });
    }
    if (url.includes("/pages/") && !url.includes("comments")) {
      reads++;
      return Response.json(note);
    }
    const items = url.includes("/query") && note.status === "normal" ? [note] : [];
    return Response.json({ items, total: items.length, paths: [], tags: [], actors: [] });
  });
  await act(async () => root.render(<Workspace />));
  await act(async () => { await ws.openDetail(note.id); });
  const before = reads;
  const main = host.querySelector("main")!;
  main.scrollTop = 450;
  for (const flag of ["pinned", "pinned", "status", "status"] as const) {
    await act(async () => { await ws.setMemoFlag(flag); });
    expect(ws!.detail).toMatchObject({ version: note.version, pinned: note.pinned, status: note.status });
    expect(main.textContent).toBe(note.content_md);
    expect(main.scrollTop).toBe(450);
    expect(reads).toBe(before);
  }
});
