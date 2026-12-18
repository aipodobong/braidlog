// @vitest-environment jsdom
/**
 * 2026-12-18 — "첫화면 제대로 순간 나왔다가 다시 시도로 바뀜".
 *
 * The feed paints the reader's last snapshot (batch 8-D) and then revalidates it with
 * `GET /api/v1/query`. When that background pass answers `!res.ok` (a 5xx, a 429, a proxy
 * hiccup), `loadList` used to call `setListError("error")` unconditionally and the painted
 * list was replaced by the `— / 87` counter and the "다시 시도" card. These tests mount the real
 * hook with a stored snapshot and a failing `/query`, and hold both sides of the rule:
 * a view that is already on screen keeps its rows; a view with nothing to show still errors.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspace } from "../web/src/hooks/useWorkspace";
import { defaultFeedCacheKey } from "../web/src/hooks/boot-feed";
import { listCacheFor } from "../web/src/hooks/useListCache";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = "keep-list-token";
const rows = [
  { id: "a", title: "첫 메모", summary_l0: "요약", version: 1 },
  { id: "b", title: "둘째 메모", summary_l0: "요약", version: 1 },
];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ETag: '"e1"' },
  });
}

function mockApi(queryStatus: number) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/query")) {
        return queryStatus === 304 ? new Response(null, { status: 304 }) : json(queryStatus, { ok: false, error: "ERR|internal_error" });
      }
      if (url.includes("/api/v1/health")) return json(200, { ok: true, read_only_demo: false, blob_enabled: false });
      if (url.includes("/api/v1/auth/me")) return json(200, { role: "admin", username: "podobong" });
      if (url.includes("/api/v1/summary")) {
        return json(200, {
          ok: true,
          notes: 87,
          archived: 5,
          pinned: 5,
          tags: [],
          actors: [{ name: "rina-main", count: 60, kind: "agent" }],
          humans: 0,
          agents: 1,
        });
      }
      if (url.includes("/api/v1/folders")) return json(200, { ok: true, items: [], paths: [] });
      if (url.includes("/api/v1/tags")) return json(200, { ok: true, items: [] });
      if (url.includes("/api/v1/avatars")) return json(200, { avatars: {} });
      return json(200, { ok: true, items: [] });
    }),
  );
}

let root: Root | null = null;
let container: HTMLElement | null = null;
let latest: ReturnType<typeof useWorkspace> | null = null;

function Harness() {
  const ws = useWorkspace();
  latest = ws;
  return <div data-probe="1">{`${ws.items.length}|${ws.listError ?? "null"}|${ws.totalNotes}`}</div>;
}

async function mountAndSettle() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<Harness />);
  });
  // Let every initial effect's fetch promise and the state it sets flush.
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  latest = null;
  localStorage.setItem("sn2.token", TOKEN);
  localStorage.setItem("sn2.sort", "recent");
  localStorage.setItem("sn2.locale", "ko");
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  if (container) container.remove();
  container = null;
  vi.unstubAllGlobals();
});

describe("2026-12-18 — a failed revalidation keeps the first screen that is already painted", () => {
  it("keeps the boot snapshot rows when the background /query answers 500", async () => {
    listCacheFor(TOKEN)!.put(defaultFeedCacheKey("recent"), { items: rows, total: 87, next_cursor: null }, '"e1"');
    mockApi(500);
    await mountAndSettle();
    expect(latest?.items.map((row) => row.title)).toEqual(["첫 메모", "둘째 메모"]);
    expect(latest?.listError).toBeNull();
    expect(latest?.totalNotes).toBe(87);
    expect(container?.textContent).toBe("2|null|87");
  });

  it("keeps the boot snapshot rows when the background /query answers 429 or throws", async () => {
    listCacheFor(TOKEN)!.put(defaultFeedCacheKey("recent"), { items: rows, total: 87, next_cursor: null }, '"e1"');
    mockApi(429);
    await mountAndSettle();
    expect(latest?.items).toHaveLength(2);
    expect(latest?.listError).toBeNull();
  });

  it("keeps a 304's painted snapshot (no error state at all)", async () => {
    listCacheFor(TOKEN)!.put(defaultFeedCacheKey("recent"), { items: rows, total: 87, next_cursor: null }, '"e1"');
    mockApi(304);
    await mountAndSettle();
    expect(latest?.items).toHaveLength(2);
    expect(latest?.listError).toBeNull();
  });

  it("still shows the retry card when there is no snapshot and the first /query fails", async () => {
    mockApi(500);
    await mountAndSettle();
    expect(latest?.items).toHaveLength(0);
    expect(latest?.listError).toBe("error");
  });

  it("replaces the boot snapshot when /query answers 200 with the fresh page", async () => {
    listCacheFor(TOKEN)!.put(defaultFeedCacheKey("recent"), { items: rows, total: 87, next_cursor: null }, '"e1"');
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/v1/query")) {
          return json(200, { ok: true, items: [{ id: "c", title: "새 메모", summary_l0: "요약", version: 2 }], total: 88, next_cursor: null });
        }
        if (url.includes("/api/v1/health")) return json(200, { ok: true, read_only_demo: false, blob_enabled: false });
        if (url.includes("/api/v1/auth/me")) return json(200, { role: "admin", username: "podobong" });
        if (url.includes("/api/v1/summary")) {
          return json(200, { ok: true, notes: 88, archived: 5, pinned: 5, tags: [], actors: [], humans: 0, agents: 0 });
        }
        if (url.includes("/api/v1/folders")) return json(200, { ok: true, items: [], paths: [] });
        if (url.includes("/api/v1/tags")) return json(200, { ok: true, items: [] });
        if (url.includes("/api/v1/avatars")) return json(200, { avatars: {} });
        return json(200, { ok: true, items: [] });
      }),
    );
    await mountAndSettle();
    expect(latest?.items.map((row) => row.title)).toEqual(["새 메모"]);
    expect(latest?.listError).toBeNull();
    expect(latest?.totalNotes).toBe(88);
  });
});
