// @vitest-environment jsdom
/**
 * 2026-12-23 — phone Back button over the real components (jsdom).
 *
 * `tests/back-stack.test.ts` holds the history state machine; this file renders the real
 * `FabMenu`, `NoteComposer` and `useWorkspace` and presses Back the way the browser does:
 * a history entry is restored and `popstate` fires on `window`. The workspace's own popstate
 * handler is what calls `handleBackPop()`, so these tests also prove the wiring between the
 * overlay layers and the note-detail route handler:
 *
 *  - FAB open → Back closes the FAB (sentinel popped; page stays on `/`).
 *  - FAB closed from the UI removes the sentinel with `history.back()` (no ghost entry).
 *  - Composer focus (FAB 「새 글」) → Back drops focus and keeps the typed draft.
 *  - Note open → overlay open → Back closes only the overlay and keeps the note; the next
 *    Back is the route's own and returns home.
 *  - Two layers close one per Back (LIFO).
 */
import { act, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FabMenu } from "../web/src/components/FabMenu";
import { NoteComposer } from "../web/src/components/NoteComposer";
import { createTranslator } from "../web/src/i18n";
import { applyMotionSetting } from "../web/src/lib/motion";
import {
  __setBackStackControllerForTests,
  getBackStack,
  handleBackPop,
  isBackSentinelState,
  useBackLayer,
} from "../web/src/lib/back-stack";
import { setDraftText } from "../web/src/lib/draft-store";
import { useWorkspace } from "../web/src/hooks/useWorkspace";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const t = createTranslator("ko");
const TOKEN = "back-stack-token";
const NOTE_ID = "note-back-1";
const NOTE = {
  id: NOTE_ID,
  title: "뒤로가기 테스트 메모",
  content_md: "# 뒤로가기 테스트 메모\n\n본문입니다.",
  version: 3,
  last_actor: "podobong",
  actor_kind: "human",
  updated_at: "2026-12-23T00:00:00.000Z",
  folder: "",
  pinned: false,
  status: "normal",
};

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

function mount(node: ReactNode): { container: HTMLElement; root: Root } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  mounted.push({ root, container });
  return { container, root };
}

function unmountAll() {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/**
 * Press the browser's Back button as far as the page can see it: the current entry becomes
 * the entry underneath (whose state/address the test passes) and `popstate` fires.
 */
async function pressBack(toState: unknown, toUrl: string) {
  window.history.replaceState(toState, "", toUrl);
  await act(async () => {
    window.dispatchEvent(new PopStateEvent("popstate", { state: toState }));
    await Promise.resolve();
  });
}

// --- FAB --------------------------------------------------------------------------------------

let clock = 1000;
let rafCbs: Array<(time: number) => void> = [];
let rafSeq = 0;

function installRaf() {
  clock = 1000;
  rafCbs = [];
  rafSeq = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    rafSeq += 1;
    rafCbs.push((time: number) => cb(time));
    return rafSeq;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
}

function step(ms: number) {
  clock += ms;
  const cbs = rafCbs;
  rafCbs = [];
  act(() => {
    for (const cb of cbs) cb(clock);
  });
}

function mockMatchMedia(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? (query.includes("reduce") ? reduce : false) : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  }));
}

function fabTrigger(container: HTMLElement): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
  if (!el) throw new Error("FAB trigger not rendered");
  return el;
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

/** In the real app useWorkspace's popstate listener calls handleBackPop(); components alone
 *  need the same bridge for pressBack() to reach the controller. */
const popBridge = () => {
  handleBackPop();
};

describe("FAB back layer", () => {
  beforeEach(() => {
    installRaf();
    mockMatchMedia(true);
    applyMotionSetting("on");
    document.documentElement.setAttribute("data-motion", "on");
    localStorage.clear();
    window.history.replaceState(null, "", "/");
    __setBackStackControllerForTests(null);
    getBackStack().reset();
    window.addEventListener("popstate", popBridge);
  });

  afterEach(() => {
    window.removeEventListener("popstate", popBridge);
    unmountAll();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("opening the dial pushes one sentinel entry; Back closes the dial and stays at home", async () => {
    const onNewNote = vi.fn();
    const { container } = mount(
      <FabMenu
        t={t}
        hidden={false}
        onNewNote={onNewNote}
        onVoiceMemo={vi.fn()}
        onAttach={vi.fn()}
        onQuickSearch={vi.fn()}
      />,
    );
    const trigger = fabTrigger(container);
    expect(isBackSentinelState(window.history.state)).toBe(false);

    click(trigger);
    await flushMicrotasks();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(isBackSentinelState(window.history.state)).toBe(true);
    expect(window.location.pathname).toBe("/");
    expect(getBackStack().depth).toBe(1);

    await pressBack(null, "/");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(getBackStack().depth).toBe(0);
    expect(isBackSentinelState(window.history.state)).toBe(false);
    expect(window.location.pathname).toBe("/");
    expect(onNewNote).not.toHaveBeenCalled();

    // Let the closing animation finish so the menu is really gone.
    for (let i = 0; i < 40; i += 1) step(16);
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it("closing the dial from the UI removes the sentinel with history.back()", async () => {
    const { container } = mount(
      <FabMenu t={t} hidden={false} onNewNote={vi.fn()} onVoiceMemo={vi.fn()} onAttach={vi.fn()} onQuickSearch={vi.fn()} />,
    );
    const trigger = fabTrigger(container);
    click(trigger);
    await flushMicrotasks();
    expect(isBackSentinelState(window.history.state)).toBe(true);

    const backSpy = vi.spyOn(window.history, "back").mockImplementation(() => {});
    click(trigger); // close from the UI
    await flushMicrotasks();
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(getBackStack().depth).toBe(0);

    // The popstate of that cleanup is swallowed: nothing else closes and the route stays.
    const consumed = handleBackPop();
    expect(consumed).toBe(true);
    expect(window.location.pathname).toBe("/");
  });

  it("two FAB-owned layers (dial + composer focus) close one per Back", async () => {
    const { container } = mount(
      <FabMenu t={t} hidden={false} onNewNote={vi.fn()} onVoiceMemo={vi.fn()} onAttach={vi.fn()} onQuickSearch={vi.fn()} />,
    );
    const trigger = fabTrigger(container);
    click(trigger);
    await flushMicrotasks();
    expect(getBackStack().layerIds).toEqual(["fab"]);

    // A second layer opening on top (e.g. a modal launched from the dial action).
    const offSecond = getBackStack().register("voice", vi.fn());
    expect(getBackStack().layerIds).toEqual(["fab", "voice"]);
    expect(isBackSentinelState(window.history.state)).toBe(true);

    await pressBack(null, "/");
    expect(getBackStack().layerIds).toEqual(["fab"]);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(isBackSentinelState(window.history.state)).toBe(true);

    await pressBack(null, "/");
    expect(getBackStack().layerIds).toEqual([]);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    offSecond();
  });
});

// --- Composer focus ---------------------------------------------------------------------------

function ComposerHost({ onRef }: { onRef: (el: HTMLTextAreaElement | null) => void }) {
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const noop = () => {};
  return (
    <NoteComposer
      t={t}
      readOnly={false}
      demoMode={false}
      blobEnabled
      uploading={false}
      submitting={false}
      composerFolder=""
      setComposerFolder={noop as never}
      folderPaths={[]}
      composerTab="write"
      setComposerTab={noop as never}
      composerFull={false}
      setComposerFull={noop as never}
      draftRef={draftRef}
      keepOriginal={false}
      setKeepOriginal={noop as never}
      handleCreate={noop}
      handleEditorPaste={noop}
      handleEditorDrop={noop}
      runToolbarAction={noop}
      pickEditorFile={noop}
      handleWikiClick={noop}
      setLightbox={noop as never}
    />
  );
}

describe("composer back layer", () => {
  beforeEach(() => {
    localStorage.clear();
    setDraftText("draft", "");
    window.history.replaceState(null, "", "/");
    __setBackStackControllerForTests(null);
    getBackStack().reset();
    window.addEventListener("popstate", popBridge);
  });

  afterEach(() => {
    window.removeEventListener("popstate", popBridge);
    unmountAll();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
    setDraftText("draft", "");
  });

  it("focus (FAB 「새 글」) arms Back; Back drops focus and keeps the typed draft", async () => {
    const { container } = mount(<ComposerHost onRef={() => {}} />);
    const textarea = container.querySelector("textarea")!;
    expect(isBackSentinelState(window.history.state)).toBe(false);

    act(() => {
      textarea.focus();
    });
    await flushMicrotasks();
    expect(document.activeElement).toBe(textarea);
    expect(isBackSentinelState(window.history.state)).toBe(true);
    expect(getBackStack().layerIds).toEqual(["composer-focus"]);

    // The reader has typed something: it must survive the Back press.
    act(() => {
      setDraftText("draft", "초안 내용 보존 확인");
    });
    expect(textarea.value).toBe("초안 내용 보존 확인");

    await pressBack(null, "/");
    expect(document.activeElement).not.toBe(textarea);
    expect(textarea.value).toBe("초안 내용 보존 확인");
    expect(getBackStack().depth).toBe(0);
    expect(isBackSentinelState(window.history.state)).toBe(false);
  });

  it("blurring by tapping elsewhere removes the sentinel (no ghost entry)", async () => {
    const { container } = mount(<ComposerHost onRef={() => {}} />);
    const textarea = container.querySelector("textarea")!;
    act(() => {
      textarea.focus();
    });
    await flushMicrotasks();
    expect(isBackSentinelState(window.history.state)).toBe(true);

    const backSpy = vi.spyOn(window.history, "back").mockImplementation(() => {});
    act(() => {
      textarea.blur();
    });
    await flushMicrotasks();
    expect(getBackStack().depth).toBe(0);
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(handleBackPop()).toBe(true); // the cleanup pop is swallowed
  });
});

// --- Workspace popstate + a layer over an open note -------------------------------------------

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ETag: '"e1"' },
  });
}

function mockApi() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes(`/api/v1/pages/${NOTE_ID}/comments`)) return json(200, { items: [] });
    if (url.includes(`/api/v1/pages/${NOTE_ID}`)) return json(200, NOTE);
    if (url.includes("/api/v1/query")) {
      return json(200, {
        ok: true,
        items: [{ id: NOTE_ID, title: NOTE.title, summary_l0: "요약", version: NOTE.version }],
        total: 1,
        next_cursor: null,
      });
    }
    if (url.includes("/api/v1/health")) return json(200, { ok: true, read_only_demo: false, blob_enabled: false });
    if (url.includes("/api/v1/auth/me")) return json(200, { role: "admin", username: "podobong", agent_id: "podobong" });
    if (url.includes("/api/v1/summary")) {
      return json(200, { ok: true, notes: 1, archived: 0, pinned: 0, tags: [], actors: [], humans: 1, agents: 0 });
    }
    if (url.includes("/api/v1/folders")) return json(200, { ok: true, items: [], paths: [] });
    if (url.includes("/api/v1/tags")) return json(200, { ok: true, items: [] });
    if (url.includes("/api/v1/avatars")) return json(200, { avatars: {} });
    return json(200, { ok: true, items: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
}

let latest: ReturnType<typeof useWorkspace> | null = null;

function WorkspaceHarness() {
  const ws = useWorkspace();
  latest = ws;
  const [modalOpen, setModalOpen] = useState(false);
  const [secondOpen, setSecondOpen] = useState(false);
  useBackLayer("test-modal", modalOpen, () => setModalOpen(false));
  useBackLayer("test-second", secondOpen, () => setSecondOpen(false));
  return (
    <div>
      <output data-probe="state">{`${ws.selectedId ?? "none"}|${modalOpen ? "modal" : "closed"}|${secondOpen ? "second" : "-"}`}</output>
      <button data-testid="open-modal" type="button" onClick={() => setModalOpen(true)}>
        open
      </button>
      <button data-testid="close-modal" type="button" onClick={() => setModalOpen(false)}>
        close
      </button>
      <button data-testid="open-second" type="button" onClick={() => setSecondOpen(true)}>
        second
      </button>
    </div>
  );
}

describe("workspace popstate with overlay layers", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    latest = null;
    localStorage.setItem("sn2.token", TOKEN);
    localStorage.setItem("sn2.sort", "recent");
    localStorage.setItem("sn2.locale", "ko");
    window.history.replaceState(null, "", "/");
    __setBackStackControllerForTests(null);
    getBackStack().reset();
    mockApi();
    Object.defineProperty(Element.prototype, "scrollIntoView", { value: vi.fn(), configurable: true, writable: true });
  });

  afterEach(() => {
    unmountAll();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
    getBackStack().reset();
  });

  async function settle() {
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    }
  }

  it("note open → overlay open → Back closes the overlay only; the next Back closes the note", async () => {
    const { container } = mount(<WorkspaceHarness />);
    await settle();
    expect(latest?.selectedId).toBeNull();

    // Open the note the way a tap does: pushState `/memo/<id>`.
    await act(async () => {
      void latest!.openDetail(NOTE_ID);
    });
    await settle();
    expect(latest?.selectedId).toBe(NOTE_ID);
    expect(window.location.pathname).toBe(`/memo/${NOTE_ID}`);
    expect(isBackSentinelState(window.history.state)).toBe(false);

    // Open the overlay over the note.
    click(container.querySelector('[data-testid="open-modal"]')!);
    await flushMicrotasks();
    expect(isBackSentinelState(window.history.state)).toBe(true);
    expect(container.querySelector('[data-probe="state"]')?.textContent).toBe(`${NOTE_ID}|modal|-`);
    // The sentinel keeps the note's state and address.
    expect((window.history.state as Record<string, unknown>).memoId).toBe(NOTE_ID);
    expect(window.location.pathname).toBe(`/memo/${NOTE_ID}`);

    // Back: the overlay closes; the note stays open and its address is untouched.
    await pressBack({ memoId: NOTE_ID }, `/memo/${NOTE_ID}`);
    await settle();
    expect(container.querySelector('[data-probe="state"]')?.textContent).toBe(`${NOTE_ID}|closed|-`);
    expect(latest?.selectedId).toBe(NOTE_ID);
    expect(latest?.detail?.id).toBe(NOTE_ID);
    expect(window.location.pathname).toBe(`/memo/${NOTE_ID}`);
    expect(isBackSentinelState(window.history.state)).toBe(false);

    // The next Back has no layer to close: the route handler returns home.
    await pressBack(null, "/");
    await settle();
    expect(latest?.selectedId).toBeNull();
    expect(window.location.pathname).toBe("/");
  });

  it("closing the overlay from the UI pops the sentinel with history.back() and keeps the note", async () => {
    const { container } = mount(<WorkspaceHarness />);
    await settle();
    await act(async () => {
      void latest!.openDetail(NOTE_ID);
    });
    await settle();
    click(container.querySelector('[data-testid="open-modal"]')!);
    await flushMicrotasks();
    expect(isBackSentinelState(window.history.state)).toBe(true);

    const backSpy = vi.spyOn(window.history, "back").mockImplementation(() => {});
    click(container.querySelector('[data-testid="close-modal"]')!);
    await flushMicrotasks();
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(getBackStack().depth).toBe(0);

    // Deliver the cleanup popstate the way the browser would: we land on the note entry.
    await pressBack({ memoId: NOTE_ID }, `/memo/${NOTE_ID}`);
    await settle();
    expect(latest?.selectedId).toBe(NOTE_ID);
    expect(window.location.pathname).toBe(`/memo/${NOTE_ID}`);
    expect(container.querySelector('[data-probe="state"]')?.textContent).toBe(`${NOTE_ID}|closed|-`);

    // A following Back is a normal note Back.
    await pressBack(null, "/");
    await settle();
    expect(latest?.selectedId).toBeNull();
    expect(window.location.pathname).toBe("/");
  });

  it("two layers over a note close LIFO and the note is still open afterwards", async () => {
    const { container } = mount(<WorkspaceHarness />);
    await settle();
    await act(async () => {
      void latest!.openDetail(NOTE_ID);
    });
    await settle();

    click(container.querySelector('[data-testid="open-modal"]')!);
    click(container.querySelector('[data-testid="open-second"]')!);
    await flushMicrotasks();
    expect(getBackStack().layerIds).toEqual(["test-modal", "test-second"]);
    expect(isBackSentinelState(window.history.state)).toBe(true);

    await pressBack({ memoId: NOTE_ID }, `/memo/${NOTE_ID}`);
    await settle();
    expect(container.querySelector('[data-probe="state"]')?.textContent).toBe(`${NOTE_ID}|modal|-`);
    expect(isBackSentinelState(window.history.state)).toBe(true); // re-armed

    await pressBack({ memoId: NOTE_ID }, `/memo/${NOTE_ID}`);
    await settle();
    expect(container.querySelector('[data-probe="state"]')?.textContent).toBe(`${NOTE_ID}|closed|-`);
    expect(latest?.selectedId).toBe(NOTE_ID);
    expect(isBackSentinelState(window.history.state)).toBe(false);

    await pressBack(null, "/");
    await settle();
    expect(latest?.selectedId).toBeNull();
  });

  it("with no layer open, Back still closes the note exactly as before", async () => {
    mount(<WorkspaceHarness />);
    await settle();
    await act(async () => {
      void latest!.openDetail(NOTE_ID);
    });
    await settle();
    expect(latest?.selectedId).toBe(NOTE_ID);

    await pressBack(null, "/");
    await settle();
    expect(latest?.selectedId).toBeNull();
    expect(window.location.pathname).toBe("/");
  });
});
