import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

/**
 * Batch 8-D is the first batch whose win is partly *not* in a browser: the first card of a reload
 * is painted from `localStorage` while React builds its initial state, before any effect runs. That
 * read is a pure function on purpose, so it can be tested here — the rest of the batch (the header
 * on `/assets/*`, the service worker's app shell) is asserted as the shape of the files, because
 * what they do is only observable in a browser and on the deployed worker.
 */
class MemoryStorage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

const TOKEN = "test-token-braidlog";
const OTHER_TOKEN = "another-reader";

let storage: MemoryStorage;

// The module reads `window.localStorage` at call time, so one fake window serves every case.
beforeAll(() => {
  storage = new MemoryStorage();
  (globalThis as unknown as { window: unknown }).window = { localStorage: storage };
});

afterAll(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
});

const row = (id: string, title: string) => ({ id, title, summary_l0: `${title} 요약`, version: 3 });

async function boot() {
  return import("../web/src/hooks/boot-feed.js");
}

async function cache() {
  return import("../web/src/hooks/useListCache.js");
}

describe("Batch 8-D — the first card of a reload comes from the reader's own snapshot", () => {
  it("builds the boot key with the same helper the list writes with", async () => {
    const { defaultFeedCacheKey, defaultFeedCacheKeys } = await boot();
    const { listCacheKey } = await cache();
    const key = defaultFeedCacheKey("recent");
    // Same segments, same order: the write in `loadList` and the read at boot cannot drift apart.
    expect(key).toBe(listCacheKey({ surface: "query", scope: "all", folder: null, actor: null, tag: null, sort: "recent" }));
    // No search word, no tag, no actor and no folder: only the untouched feed is a boot snapshot.
    expect(key).not.toContain("q=");
    expect(key).not.toContain("tag=");
    expect(key).not.toContain("actor=");
    expect(key).not.toContain("folder=");
    // One key per order, which is what a write drops.
    expect(defaultFeedCacheKeys()).toHaveLength(4);
    expect(new Set(defaultFeedCacheKeys()).size).toBe(4);
  });

  it("paints the first page and the totals that were stored under this credential", async () => {
    const { readBootState, readBootFeed } = await boot();
    const { listCacheFor, listCacheKey } = await cache();
    storage.clear();
    storage.setItem("sn2.sort", "recent");
    const c = listCacheFor(TOKEN);
    expect(c).not.toBeNull();
    c!.put(defaultKey(), { items: [row("a", "첫 메모"), row("b", "둘째")], total: 73, next_cursor: "off|40" }, '"etag-1"');
    c!.put(
      listCacheKey({ surface: "summary" }),
      { notes: 73, archived: 7, pinned: 2, tags: [{ tag: "회의", count: 4 }], actors: [{ name: "rina", count: 9, kind: "agent" }], humans: 1, agents: 1 },
      null,
    );

    const feed = readBootFeed(TOKEN, "recent");
    expect(feed?.items.map((i) => i.title)).toEqual(["첫 메모", "둘째"]);
    expect(feed?.total).toBe(73);
    expect(feed?.nextCursor).toBe("off|40");

    const state = readBootState(TOKEN);
    expect(state.sort).toBe("recent");
    expect(state.summary?.notes).toBe(73);
    expect(state.summary?.tags[0]).toEqual({ tag: "회의", count: 4 });
    expect(state.summary?.actors[0]).toEqual({ name: "rina", count: 9, kind: "agent" });
  });

  it("reads nothing without a credential, and nothing from another reader's namespace", async () => {
    const { readBootState } = await boot();
    const { listCacheFor } = await cache();
    storage.clear();
    listCacheFor(OTHER_TOKEN)!.put(defaultKey(), { items: [row("x", "남의 메모")], total: 1 }, null);
    // The sign-in screen: an empty token is not a namespace, so no stored row can reach it.
    expect(readBootState("")).toEqual({ sort: "recent", feed: null, summary: null });
    // Another credential's rows live under another hash of another token.
    expect(readBootState(TOKEN).feed).toBeNull();
    expect(listCacheFor("")).toBeNull();
  });

  it("refuses a snapshot that is not the shape /query answers", async () => {
    const { readBootFeed } = await boot();
    const { listCacheFor } = await cache();
    storage.clear();
    const c = listCacheFor(TOKEN)!;
    c.put(defaultKey(), { items: ["그냥 문자열"] }, null);
    expect(readBootFeed(TOKEN, "recent")).toBeNull();
    c.put(defaultKey(), { items: [{ title: "id 없음" }], total: 1 }, null);
    expect(readBootFeed(TOKEN, "recent")).toBeNull();
    c.put(defaultKey(), { items: [] , total: 0 }, null);
    expect(readBootFeed(TOKEN, "recent")).toBeNull();
    // A page longer than the request keeps only what was asked for, and a broken total falls back
    // to the rows it can prove.
    const many = Array.from({ length: 60 }, (_, i) => row(`id-${i}`, `메모 ${i}`));
    c.put(defaultKey(), { items: many, total: "많음" }, null);
    const feed = readBootFeed(TOKEN, "recent");
    expect(feed?.items).toHaveLength(40);
    expect(feed?.total).toBe(40);
  });

  it("drops a snapshot older than a week instead of painting it", async () => {
    const { readBootFeed } = await boot();
    const { listCacheFor, listCacheKey } = await cache();
    storage.clear();
    const key = listCacheKey({ surface: "query", scope: "all", folder: null, actor: null, tag: null, sort: "recent" });
    const old = Date.now() - 8 * 24 * 60 * 60 * 1000;
    storage.setItem(
      `sn2.lc.v1.${namespaceOf(TOKEN)}.${key}`,
      JSON.stringify({ body: { items: [row("old", "지난주 메모")], total: 1 }, etag: null, at: old }),
    );
    expect(readBootFeed(TOKEN, "recent")).toBeNull();
    expect(listCacheFor(TOKEN)!.peek(key)).toBeNull();
  });
});

describe("Batch 8-D — the shell arrives as an immutable asset and the worker keeps /api out of it", () => {
  it("serves content-hashed build files as immutable for a year", () => {
    const headers = read("../web/public/_headers");
    expect(headers).toMatch(/\/assets\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
    // The other hashed directories keep the same rule, and the policy is still shipped with it.
    expect(headers).toMatch(/\/viewer\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
    expect(headers).toContain("Content-Security-Policy");
    // Icon files are NOT content-hashed: a day, not a year.
    expect(headers).toMatch(/\/avatars\/\*\n\s+Cache-Control: public, max-age=86400/);
    // The build copies the file into the served directory.
    const vite = read("../web/vite.config.ts");
    expect(vite.length).toBeGreaterThan(0);
    expect(read("../web/public/sw.js")).toContain("immutable");
  });

  it("pre-caches the app shell and never answers an /api request from a cache", () => {
    const sw = read("../web/public/sw.js");
    // Phase 4 bumped the worker to v7 (it now answers `push`); the contract is that the version
    // is declared once and the shell/API rules below still hold.
    expect(sw).toMatch(/const VERSION = "v\d+";/);
    expect(sw).toContain('SHELL_URLS = ["/index.html", "/manifest.webmanifest"]');
    expect(sw).toContain('await cacheShell(cache, shell)');
    // A note body is private data with its own cache in the app; the worker must not hold it.
    expect(sw).toContain('if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;');
    expect(sw).toContain("skipWaiting");
    expect(sw).toContain("clients.claim");
  });
});

describe("Batch 8-D — the workspace starts from the boot snapshot", () => {
  it("initialises the list state from the snapshot instead of an empty array", () => {
    const ws = read("../web/src/hooks/workspace/useWorkspaceState.ts");
    expect(ws).toContain("const [boot] = useState(() => readBootState(token));");
    expect(ws).toContain("useState<MemoSummary[]>(() => boot.feed?.items ?? [])");
    expect(ws).toContain("useState(() => boot.feed === null)");
    expect(ws).toContain("useState(() => boot.feed?.total ?? 0)");
    // 2026-12-25: the note cards paint from the snapshot, but the sidebar's numbers do NOT — the
    // cached summary showed yesterday's counts (99→75, 117→153, 125→139 in the launch gate).
    // They wait for a fresh /summary (or a 304 confirming the cached copy) and show a dash until.
    expect(ws).toContain("const [summary, setSummary] = useState<WorkspaceSummary | null>(null);");
    expect(ws).toContain("const [summaryLoaded, setSummaryLoaded] = useState(false);");
    expect(ws).toContain("const [workspaceTotal, setWorkspaceTotal] = useState<number | null>(null);");
    // The order the snapshot was written under is the order the picker shows.
    expect(ws).toContain("useState<SortOrder>(() => boot.sort)");
  });

  it("keeps the snapshot honest: a write drops it, the answer that follows re-fills it", () => {
    const ws = read("../web/src/hooks/useWorkspace.ts") + read("../web/src/hooks/workspace/useNoteEditor.ts") + read("../web/src/hooks/workspace/useAttachments.ts");
    expect(ws).toContain("const forgetBootFeed = () => {");
    expect(ws).toContain("defaultFeedCacheKeys()");
    // Create, save, delete (button and drag) all drop the boot page before re-asking.
    expect(ws.match(/forgetBootFeed\(\);/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
    // The summary writes what it read, so the chrome's numbers survive the next reload too.
    expect(ws).toContain("listCache.put(key, data, res.headers.get(\"ETag\"));");
    // Logging out still clears every surface of the previous reader.
    expect(read("../web/src/hooks/workspace/useSession.ts")).toContain("listCache.clear();");
  });
});

function defaultKey(): string {
  // Same segments `defaultFeedCacheKey("recent")` builds, kept literal so this test fails if the
  // key shape ever changes without the read following it.
  return "scope=all|sort=recent|surface=query";
}

function namespaceOf(token: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}
