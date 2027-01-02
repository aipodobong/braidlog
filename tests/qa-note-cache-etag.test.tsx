// @vitest-environment jsdom
/**
 * 2026-12-21 — the client half of the ETag regression.
 *
 * `useNoteCache` used to rebuild `"v<ver>-<updated_at>-<insight>"`, which stopped matching the
 * server's representation-tagged ETag on 12-19: every cached note re-downloaded its full body.
 * These tests drive the real hook with a fetch stub that answers 304 only when `If-None-Match`
 * equals the exact tag the server handed out, and check:
 *  - the server header is stored (memory + device) and sent back verbatim;
 *  - a body persisted before ETags were kept still falls back to the `-full-json` rebuild;
 *  - a patch rebuilds the tag from the patched fields;
 *  - prefetch reads the body first and its comments after — never comments first.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNoteCache, type NoteCache } from "../web/src/hooks/useNoteCache";
import { noteDetailEtag } from "../web/src/lib/note-etag";
import type { MemoDetail } from "../web/src/types";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = "etag-token";
const NOTE_ID = "n1";
const detail: MemoDetail = {
  id: NOTE_ID,
  title: "ETag",
  content_md: "# ETag\n\n본문",
  version: 3,
  last_actor: "rina-main",
  actor_kind: "agent",
  updated_at: "2026-12-21T00:00:00.000Z",
  folder: "",
  pinned: false,
  status: "active",
  insight_updated_at: null,
};
const SERVER_ETAG = `"v3-${detail.updated_at}--full-json"`;

/** Same FNV-1a hash the cache uses to namespace device copies (`sn2.body.v1.<hash>.<id>`). */
function tokenHash(token: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

let root: Root | null = null;
let container: HTMLElement | null = null;
let cache: NoteCache | null = null;
let requests: Array<{ url: string; ifNoneMatch: string | null }> = [];
let serverEtag = SERVER_ETAG;

function Harness({ token }: { token: string }) {
  cache = useNoteCache(token);
  return <div data-probe="1" />;
}

async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<Harness token={TOKEN} />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}

async function unmount() {
  await act(async () => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
  cache = null;
}

function mockServer() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers as HeadersInit | undefined);
      const ifNoneMatch = headers.get("If-None-Match");
      requests.push({ url, ifNoneMatch });
      if (url.includes("/comments")) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "content-type": "application/json", ETag: '"comments-1"' },
        });
      }
      if (ifNoneMatch === serverEtag) {
        return new Response(null, { status: 304, headers: { ETag: serverEtag } });
      }
      return new Response(JSON.stringify(detail), {
        status: 200,
        headers: { "content-type": "application/json", ETag: serverEtag },
      });
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("sn2.token", TOKEN);
  requests = [];
  serverEtag = SERVER_ETAG;
  mockServer();
});

afterEach(async () => {
  if (root) await unmount();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("useNoteCache — ETag revalidation (2026-12-21)", () => {
  it("stores the server ETag and sends it verbatim, so the second open is a 304 (unchanged)", async () => {
    await mount();
    let first: Awaited<ReturnType<NoteCache["readDetail"]>> | null = null;
    await act(async () => {
      first = await cache!.readDetail(NOTE_ID);
    });
    expect(first!.status).toBe("ok");
    expect(requests[0].url).toContain(`/api/v1/pages/${NOTE_ID}`);
    expect(requests[0].ifNoneMatch).toBeNull();

    // The device copy carries the exact header next to the body.
    const stored = JSON.parse(localStorage.getItem(`sn2.body.v1.${tokenHash(TOKEN)}.${NOTE_ID}`) ?? "{}");
    expect(stored.etag).toBe(SERVER_ETAG);

    let second: Awaited<ReturnType<NoteCache["readDetail"]>> | null = null;
    await act(async () => {
      second = await cache!.readDetail(NOTE_ID);
    });
    expect(second!.status).toBe("unchanged");
    expect(second!.detail?.id).toBe(NOTE_ID);
    expect(requests[1].ifNoneMatch).toBe(SERVER_ETAG);
  });

  it("keeps only safe share metadata across remount, local expiry and a changed ETag", async () => {
    const secret = crypto.randomUUID();
    let visibility = "public";
    const expires_at = new Date(Date.now() + 60000).toISOString();
    const fetchSpy = vi.fn(async (_url: string, init: RequestInit) => {
      if (new Headers(init.headers).get("If-None-Match") === serverEtag) return new Response(null, { status: 304 });
      return new Response(JSON.stringify({
        ...detail, shared: visibility === "public", share_state: visibility, expires_at,
        token: secret, share_url: "/p/" + secret, path: secret, credentials: { secret },
        visibility: { link: "live", blog: "none", token: secret },
      }), { headers: { ETag: serverEtag } });
    });
    vi.stubGlobal("fetch", fetchSpy);
    await mount();
    expect((await cache!.readDetail(NOTE_ID)).shareState).toBe("public");
    expect(JSON.stringify(localStorage).includes(secret)).toBe(false);
    await unmount();
    await mount();
    expect(await cache!.readDetail(NOTE_ID)).toMatchObject({ status: "unchanged", shareState: "public" });
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(expires_at) + 1);
    try {
      expect(await cache!.readDetail(NOTE_ID)).toMatchObject({ status: "unchanged", shareState: "private" });
    } finally {
      clock.mockRestore();
    }
    serverEtag = '"changed"';
    visibility = "private";
    expect(await cache!.readDetail(NOTE_ID)).toMatchObject({ status: "ok", shareState: "private" });
    expect(fetchSpy.mock.calls.filter(([url]) => url.endsWith("/share"))).toHaveLength(0);
  });

  it("a body persisted before ETags were kept still revalidates with the server's -full-json shape", async () => {
    await mount();
    await unmount();
    // Old device entry: `{ at, detail }`, no etag field.
    localStorage.setItem(
      `sn2.body.v1.${tokenHash(TOKEN)}.${NOTE_ID}`,
      JSON.stringify({ at: Date.now(), detail }),
    );
    await mount();
    let res: Awaited<ReturnType<NoteCache["readDetail"]>> | null = null;
    await act(async () => {
      res = await cache!.readDetail(NOTE_ID);
    });
    expect(res!.status).toBe("unchanged");
    expect(requests[0].ifNoneMatch).toBe(SERVER_ETAG);
    expect(requests[0].ifNoneMatch).toBe(noteDetailEtag(detail));
  });

  it("a patched note rebuilds its ETag from the new version instead of reusing the stale one", async () => {
    await mount();
    await act(async () => {
      await cache!.readDetail(NOTE_ID);
    });
    const patched: MemoDetail = { ...detail, version: 4, updated_at: "2026-12-21T02:00:00.000Z" };
    const patchedEtag = `"v4-${patched.updated_at}--full-json"`;
    serverEtag = patchedEtag;
    await act(async () => {
      cache!.patchDetail(NOTE_ID, () => patched);
    });
    let res: Awaited<ReturnType<NoteCache["readDetail"]>> | null = null;
    await act(async () => {
      res = await cache!.readDetail(NOTE_ID);
    });
    expect(res!.status).toBe("unchanged");
    expect(requests[requests.length - 1].ifNoneMatch).toBe(patchedEtag);
  });

  it("prefetch reads the body first and asks for comments only after the body lands", async () => {
    await mount();
    await act(async () => {
      cache!.prefetchDetail(NOTE_ID);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(requests.length).toBeGreaterThanOrEqual(2);
    expect(requests[0].url).toBe(`/api/v1/pages/${NOTE_ID}?with_share=1`);
    expect(requests.some((r) => r.url.includes("/comments"))).toBe(true);
    const bodyIndex = requests.findIndex((r) => r.url.endsWith(`/pages/${NOTE_ID}?with_share=1`));
    const commentsIndex = requests.findIndex((r) => r.url.includes("/comments"));
    expect(bodyIndex).toBeLessThan(commentsIndex);
  });
});
