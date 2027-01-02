// @vitest-environment jsdom
/**
 * 2026-12-19 — "🔔 브레이드로그 알림 클릭 메모 열기 버그 수정".
 *
 * A web-push notification names its note as `/?note=<id>` (a comment adds `#comments`), and
 * `sw.js` opened that address — but the workspace only understood `/memo/<id>`, so the tap
 * landed on the main list. These tests hold the three paths that now lead to the same note:
 * the query address on arrival, the service worker's `braidlog:open-note` message to an open
 * window, and the worker's own `notificationclick` handler. The address must end up as
 * `/memo/<id>` without adding a history entry, so Back cannot re-open the note in a loop.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspace } from "../web/src/hooks/useWorkspace";
import { notePath, noteTargetFromLocation, noteTargetFromUrl } from "../web/src/lib/note-link";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = "push-open-token";
const NOTE_ID = "note-push-1";
const NOTE = {
  id: NOTE_ID,
  title: "알림이 연 메모",
  content_md: "# 알림이 연 메모\n\n본문입니다.",
  version: 3,
  last_actor: "podobong",
  actor_kind: "human",
  updated_at: "2026-12-19T00:00:00.000Z",
  folder: "",
  pinned: false,
  status: "normal",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ETag: '"e1"' },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

let detailResponse: () => Response;
let shareResponse: () => Response | Promise<Response>;

function mockApi() {
  detailResponse = () => json(200, NOTE);
  shareResponse = () => json(200, { ok: true, id: NOTE_ID, shared: false });
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes(`/api/v1/pages/${NOTE_ID}/comments`)) {
      return json(200, {
        items: [{ id: "c1", content: "댓글입니다", author: "podobong", created_at: "2026-12-19T00:01:00.000Z" }],
      });
    }
    // Share modal and fallback for unchanged or legacy details.
    if (url.includes(`/api/v1/pages/${NOTE_ID}/share`)) {
      return shareResponse();
    }
    if (url.includes(`/api/v1/pages/${NOTE_ID}`)) {
      return detailResponse();
    }
    if (url.includes("/api/v1/query")) {
      return json(200, {
        ok: true,
        items: [{ id: NOTE_ID, shared: true, title: NOTE.title, summary_l0: "요약", version: NOTE.version }],
        total: 1,
        next_cursor: null,
      });
    }
    if (url.includes("/api/v1/health")) return json(200, { ok: true, read_only_demo: false, blob_enabled: false });
    if (url.includes("/api/v1/auth/me")) return json(200, { role: "admin", username: "podobong", agent_id: "podobong" });
    if (url.includes("/api/v1/summary")) {
      return json(200, {
        ok: true,
        notes: 1,
        archived: 0,
        pinned: 0,
        tags: [],
        actors: [],
        humans: 1,
        agents: 0,
      });
    }
    if (url.includes("/api/v1/folders")) return json(200, { ok: true, items: [], paths: [] });
    if (url.includes("/api/v1/tags")) return json(200, { ok: true, items: [] });
    if (url.includes("/api/v1/avatars")) return json(200, { avatars: {} });
    return json(200, { ok: true, items: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
}

let root: Root | null = null;
let container: HTMLElement | null = null;
let latest: ReturnType<typeof useWorkspace> | null = null;
let swTarget: EventTarget | null = null;

function Harness() {
  const ws = useWorkspace();
  latest = ws;
  return (
    <div>
      <output data-probe="1">{`${ws.selectedId ?? "none"}|${ws.detail?.id ?? "none"}|${ws.detail?.title ?? ""}`}</output>
      {ws.selectedId ? (
        <section id="comments" tabIndex={-1}>
          <div ref={ws.commentsFadeRef} />
        </section>
      ) : null}
    </div>
  );
}

async function mountAndSettle() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<Harness />);
  });
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

function detailFetches(): number {
  return fetchMock.mock.calls.filter(([input]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    return url.includes(`/api/v1/pages/${NOTE_ID}`) && !url.includes("/comments") && !url.includes("/share");
  }).length;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  latest = null;
  localStorage.setItem("sn2.token", TOKEN);
  localStorage.setItem("sn2.sort", "recent");
  localStorage.setItem("sn2.locale", "ko");
  window.history.replaceState(null, "", "/");
  mockApi();
  swTarget = new EventTarget();
  Object.defineProperty(navigator, "serviceWorker", { value: swTarget, configurable: true });
  Object.defineProperty(Element.prototype, "scrollIntoView", { value: vi.fn(), configurable: true, writable: true });
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  if (container) container.remove();
  container = null;
  vi.unstubAllGlobals();
  // @ts-expect-error — the stub is removed so another suite sees jsdom's real navigator.
  delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  window.history.replaceState(null, "", "/");
});

describe("note-link — one parser for every address a note arrives on", () => {
  it("reads `/?note=<id>`, `/?id=<id>`, `/memo/<id>` and the `#comments` hash", () => {
    expect(noteTargetFromLocation({ pathname: "/", search: `?note=${NOTE_ID}`, hash: "" })).toEqual({
      id: NOTE_ID,
      comments: false,
    });
    expect(noteTargetFromLocation({ pathname: "/", search: `?id=${NOTE_ID}`, hash: "" })).toEqual({
      id: NOTE_ID,
      comments: false,
    });
    expect(noteTargetFromLocation({ pathname: "/", search: `?note=${NOTE_ID}`, hash: "#comments" })).toEqual({
      id: NOTE_ID,
      comments: true,
    });
    expect(noteTargetFromLocation({ pathname: `/memo/${NOTE_ID}`, search: "", hash: "" })).toEqual({
      id: NOTE_ID,
      comments: false,
    });
    expect(notePath(NOTE_ID, true)).toBe(`/memo/${NOTE_ID}#comments`);
  });

  it("ignores empty ids, other pages, and other origins", () => {
    expect(noteTargetFromLocation({ pathname: "/", search: "?note=", hash: "" })).toBeNull();
    expect(noteTargetFromLocation({ pathname: "/", search: "?id=%20", hash: "" })).toBeNull();
    expect(noteTargetFromLocation({ pathname: "/p/shr_abc", search: `?note=${NOTE_ID}`, hash: "" })).toBeNull();
    expect(noteTargetFromUrl(`https://evil.example/?note=${NOTE_ID}`, "https://braidlog.example", true)).toBeNull();
    expect(noteTargetFromUrl("/?note=x", "https://braidlog.example", true)).toEqual({ id: "x", comments: false });
  });
});

describe("상세 공유 상태 동기화", () => {
  it("기존 boolean 응답과 새 상태를 읽고 해제 실패 시 미확인으로 전환한다", async () => {
    window.history.replaceState(null, "", `/?note=${NOTE_ID}`);
    await mountAndSettle();
    expect(latest?.detailShareState).toBe("private");
    shareResponse = () => json(200, { share_state: "public", shared: false });
    await act(async () => { await latest!.openShare(); });
    expect(latest?.detailShareState).toBe("public");
    for (const response of [
      () => json(503, { share_state: "unknown" }),
      () => Promise.reject(new Error("연결 실패")),
      () => json(200, { ok: true }),
    ]) {
      shareResponse = response;
      await act(async () => { await latest!.setShareEnabled(false); });
      expect(latest?.shareInfo).toBeNull();
      expect(latest?.shareState).toBe("error");
      expect(latest?.detailShareState).toBe("unknown");
    }
    shareResponse = () => json(200, { share_state: "private" });
    await act(async () => { await latest!.setShareEnabled(false); });
    expect(latest?.shareInfo?.shared).toBe(false);
    expect(latest?.detailShareState).toBe("private");
  });

  it("목록에서 즉시 표시한 상태도 조회 실패 시 미확인으로 갱신한다", async () => {
    await mountAndSettle();
    let finish!: (res: Response) => void;
    shareResponse = () => new Promise((resolve) => { finish = resolve; });
    await act(async () => { await latest!.openDetail(NOTE_ID); });
    expect(latest?.detailShareState).toBe("public");
    await act(async () => { finish(json(503, { share_state: "unknown" })); });
    expect(latest?.detailShareState).toBe("unknown");
    shareResponse = () => json(200, { share_state: "unknown", shared: false });
    await act(async () => { await latest!.openShare(); });
    expect(latest?.shareState).toBe("error");
    expect(latest?.shareInfo).toBeNull();
    expect(latest?.detailShareState).toBe("unknown");
  });
});

it("uses the validated share state on both 200 and 304 without a second request", async () => {
  window.history.replaceState(null, "", `/?note=${NOTE_ID}`);
  detailResponse = () => json(200, { ...NOTE, share_state: "public" });
  await mountAndSettle();
  const shareCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/share")).length;
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith(`/pages/${NOTE_ID}?with_share=1`))).toBe(true);
  expect(latest?.detailShareState).toBe("public");
  expect(shareCalls()).toBe(0);
  detailResponse = () => new Response(null, { status: 304 });
  // Advance past openDetail's 250 ms duplicate deep-link guard.
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300);
  try {
    await act(async () => { await latest!.openDetail(NOTE_ID); });
  } finally {
    clock.mockRestore();
  }
  expect(shareCalls()).toBe(0);
  expect(latest?.detailShareState).toBe("public");
});

describe("the workspace opens a note named by `/?note=`", () => {
  it("opens `/?note=<id>` directly, cleans the URL to `/memo/<id>`, and adds no history entry", async () => {
    window.history.replaceState(null, "", `/?note=${NOTE_ID}`);
    const lengthBefore = window.history.length;
    await mountAndSettle();
    expect(latest?.selectedId).toBe(NOTE_ID);
    expect(latest?.detail?.id).toBe(NOTE_ID);
    expect(latest?.detailBodyPending).toBe(false);
    expect(window.location.pathname).toBe(`/memo/${NOTE_ID}`);
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("");
    expect(window.history.length).toBe(lengthBefore);
    expect(detailFetches()).toBe(1);
  });

  it("opens `/?id=<id>` the same way", async () => {
    window.history.replaceState(null, "", `/?id=${NOTE_ID}`);
    await mountAndSettle();
    expect(latest?.selectedId).toBe(NOTE_ID);
    expect(window.location.pathname).toBe(`/memo/${NOTE_ID}`);
  });

  it("scrolls to and focuses the discussion for `/?note=<id>#comments`", async () => {
    window.history.replaceState(null, "", `/?note=${NOTE_ID}#comments`);
    await mountAndSettle();
    expect(latest?.selectedId).toBe(NOTE_ID);
    expect(window.location.pathname).toBe(`/memo/${NOTE_ID}`);
    expect(window.location.hash).toBe("#comments");
    const section = document.getElementById("comments");
    expect(section).not.toBeNull();
    expect(document.activeElement).toBe(section);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("does not open anything when the parameter is empty", async () => {
    window.history.replaceState(null, "", "/?note=");
    await mountAndSettle();
    expect(latest?.selectedId).toBeNull();
    expect(window.location.pathname).toBe("/");
    expect(detailFetches()).toBe(0);
  });

  it("a popstate onto a query address opens the note and rewrites the entry, without a loop", async () => {
    await mountAndSettle();
    expect(latest?.selectedId).toBeNull();
    window.history.replaceState(null, "", `/?note=${NOTE_ID}`);
    await act(async () => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    expect(latest?.selectedId).toBe(NOTE_ID);
    expect(window.location.pathname).toBe(`/memo/${NOTE_ID}`);
    expect(window.location.search).toBe("");
    expect(detailFetches()).toBeLessThanOrEqual(2);
  });
});

describe("the service worker message opens the note in an already-open window", () => {
  it("opens the note named by `braidlog:open-note` immediately", async () => {
    await mountAndSettle();
    expect(latest?.selectedId).toBeNull();
    await act(async () => {
      swTarget!.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "braidlog:open-note", url: `${window.location.origin}/?note=${NOTE_ID}` },
        }),
      );
    });
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    expect(latest?.selectedId).toBe(NOTE_ID);
    expect(latest?.detail?.id).toBe(NOTE_ID);
    expect(window.location.pathname).toBe(`/memo/${NOTE_ID}`);
    expect(window.location.search).toBe("");
  });

  it("a comment message scrolls to the discussion", async () => {
    await mountAndSettle();
    await act(async () => {
      swTarget!.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "braidlog:open-note", url: `${window.location.origin}/?note=${NOTE_ID}#comments` },
        }),
      );
    });
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    expect(latest?.selectedId).toBe(NOTE_ID);
    const section = document.getElementById("comments");
    expect(document.activeElement).toBe(section);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("ignores other message types and other origins", async () => {
    await mountAndSettle();
    await act(async () => {
      swTarget!.dispatchEvent(new MessageEvent("message", { data: { type: "other", url: `/?note=${NOTE_ID}` } }));
      swTarget!.dispatchEvent(
        new MessageEvent("message", { data: { type: "braidlog:open-note", url: `https://evil.example/?note=${NOTE_ID}` } }),
      );
    });
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    expect(latest?.selectedId).toBeNull();
    expect(window.location.pathname).toBe("/");
  });
});

describe("sw.js v9 — notificationclick posts to the window and navigates", () => {
  const origin = "https://braidlog-staging.aipodobong.workers.dev";

  function loadWorker(clients: Array<Record<string, unknown>>) {
    const source = readFileSync(resolve(process.cwd(), "web/public/sw.js"), "utf8");
    const listeners: Record<string, Array<(event: unknown) => void>> = {};
    const self = {
      location: { origin },
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        (listeners[type] ??= []).push(fn);
      },
      clients: {
        matchAll: async () => clients,
        openWindow: vi.fn(async () => null),
      },
      registration: { getNotifications: async () => [], showNotification: async () => undefined },
      skipWaiting: vi.fn(),
    };
    vm.runInNewContext(source, {
      self,
      URL,
      Promise,
      Response,
      caches: { keys: async () => [] },
      fetch: vi.fn(),
      console,
    });
    return { self, listeners, source };
  }

  it("declares v9 and sends braidlog:open-note before navigating", async () => {
    const focused: string[] = [];
    const client = {
      url: `${origin}/`,
      focus: vi.fn(async () => {
        focused.push("focus");
      }),
      postMessage: vi.fn(() => focused.push("message")),
      navigate: vi.fn(async () => {
        focused.push("navigate");
        return null;
      }),
    };
    const { listeners, source } = loadWorker([client]);
    expect(source).toContain('const VERSION = "v9";');
    let waited: Promise<unknown> | undefined;
    listeners["notificationclick"][0]({
      notification: { close: vi.fn(), data: { url: "/?note=abc123#comments" } },
      waitUntil: (p: Promise<unknown>) => {
        waited = p;
      },
    });
    await waited;
    expect(client.focus).toHaveBeenCalled();
    expect(client.postMessage).toHaveBeenCalledWith({
      type: "braidlog:open-note",
      url: `${origin}/?note=abc123#comments`,
    });
    expect(client.navigate).toHaveBeenCalledWith(`${origin}/?note=abc123#comments`);
    expect(focused).toEqual(["focus", "message", "navigate"]);
  });

  it("opens a new window at the target when no window is open", async () => {
    const { self, listeners } = loadWorker([]);
    let waited: Promise<unknown> | undefined;
    listeners["notificationclick"][0]({
      notification: { close: vi.fn(), data: { url: "/?note=xyz" } },
      waitUntil: (p: Promise<unknown>) => {
        waited = p;
      },
    });
    await waited;
    expect(self.clients.openWindow).toHaveBeenCalledWith(`${origin}/?note=xyz`);
  });
});

