// 2026-12-29 token/speed audit regression:
//  - list rows carry a `content_chars` size hint (`LENGTH(content)`) so the client can skip
//    warming oversized notes without downloading them;
//  - `fields=` still projects exactly the requested keys;
//  - `selectWarmNotes` skips notes larger than WARM_MAX_CHARS and caps at WARM_TOP_COUNT.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { canAutoPrefetch, selectWarmNotes, WARM_MAX_CHARS, WARM_TOP_COUNT } from "../web/src/hooks/useNoteCache";
import type { MemoSummary } from "../web/src/types";

const readSource = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

function setup() {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createBraidlogApp({
    storage,
    buildSha: "token-speed-test",
    bootstrapTokens: {
      "tok-write": { agentId: "rina-main", role: "write" },
      "tok-read": { agentId: "muse", role: "read" },
    },
  });
  return { app, write: { Authorization: "Bearer tok-write", "Content-Type": "application/json" }, read: { Authorization: "Bearer tok-read" } };
}

describe("list rows carry content_chars (warm-prefetch size hint)", () => {
  it("query items expose LENGTH(content) as content_chars; fields= keeps the projection exact", async () => {
    const { app, write, read } = setup();
    const small = "# 작은 메모\n\n짧은 본문";
    const large = "# 큰 메모\n\n" + "가".repeat(20000);
    for (const content of [small, large]) {
      const res = await app.request("/api/v1/ingest", {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content }),
      });
      expect(res.status).toBe(201);
    }

    const list = (await (await app.request("/api/v1/query?limit=10", { headers: read })).json()) as {
      items: Array<{ id: string; title: string; summary_l0: string; content_chars?: number }>;
    };
    const byTitle = new Map(list.items.map((item) => [item.title, item]));
    expect(byTitle.get("작은 메모")?.content_chars).toBe(small.length);
    expect(byTitle.get("큰 메모")?.content_chars).toBe(large.length);
    expect(list.items.every((item) => typeof item.content_chars === "number")).toBe(true);

    const projected = (await (await app.request("/api/v1/query?limit=10&fields=id,title", { headers: read })).json()) as {
      items: Array<Record<string, unknown>>;
    };
    expect(projected.items.every((item) => Object.keys(item).sort().join(",") === "id,title")).toBe(true);
  });
});

describe("max_tokens cut keeps the page cursor on the rows actually returned (B-03)", () => {
  it("following next_cursor after a token-truncated page visits every row once", async () => {
    const { app, write, read } = setup();
    const ids: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const res = await app.request("/api/v1/ingest", {
        method: "POST",
        headers: write,
        body: JSON.stringify({ content: `# 토큰 메모 ${i}\n\n${'가나다라'.repeat(40)}` }),
      });
      expect(res.status).toBe(201);
      ids.push(((await res.json()) as { id: string }).id);
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    let firstCount = 0;
    for (let page = 0; page < 12; page += 1) {
      const qs = new URLSearchParams({ limit: "10", max_tokens: "600" });
      if (cursor) qs.set("cursor", cursor);
      const body = (await (await app.request(`/api/v1/query?${qs.toString()}`, { headers: read })).json()) as {
        items: Array<{ id: string }>;
        next_cursor: string | null;
        truncated?: boolean;
      };
      if (page === 0) {
        firstCount = body.items.length;
        expect(body.truncated).toBe(true);
        expect(firstCount).toBeGreaterThan(0);
        expect(firstCount).toBeLessThan(10);
        expect(body.next_cursor).toBeTruthy();
      }
      seen.push(...body.items.map((item) => item.id));
      cursor = body.next_cursor;
      if (!cursor) break;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(new Set(seen)).toEqual(new Set(ids));
  });
});

describe("page ETag separates content_md / blocks / all representations (B-04)", () => {
  it("answers 200 (not 304) when the cached validator belongs to another include shape", async () => {
    const { app, write, read } = setup();
    const ingest = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: write,
      body: JSON.stringify({ content: "# ETag 대조\n\n본문 한 줄" }),
    });
    expect(ingest.status).toBe(201);
    const { id } = (await ingest.json()) as { id: string };

    const base = await app.request(`/api/v1/pages/${id}`, { headers: read });
    expect(base.status).toBe(200);
    const etagBase = base.headers.get("etag");
    expect(etagBase).toBeTruthy();

    for (const include of ["blocks", "all"]) {
      const wrong = await app.request(`/api/v1/pages/${id}?include=${include}`, {
        headers: { ...read, "If-None-Match": etagBase! },
      });
      expect(wrong.status, include).toBe(200);
      const etag = wrong.headers.get("etag");
      expect(etag, include).toBeTruthy();
      expect(etag, include).not.toBe(etagBase);
      const same = await app.request(`/api/v1/pages/${id}?include=${include}`, {
        headers: { ...read, "If-None-Match": etag! },
      });
      expect(same.status, include).toBe(304);
    }
  });
});

describe("service worker contract — /api is never intercepted (BUG-2 audit, 2026-12-30)", () => {
  it("returns from the fetch handler before any respondWith for /api and /api/...", () => {
    const sw = readSource("../web/public/sw.js");
    const handler = sw.slice(sw.indexOf('addEventListener("fetch"'));
    const early = handler.indexOf('url.pathname === "/api" || url.pathname.startsWith("/api/")');
    const firstRespond = handler.indexOf("respondWith");
    expect(early).toBeGreaterThan(-1);
    expect(firstRespond).toBeGreaterThan(early);
    expect(handler.slice(early, early + 120)).toContain("return;");
    // The catch-all branches must not mention /api.
    expect(handler.slice(firstRespond)).not.toContain("/api");
  });
});

describe("selectWarmNotes — skip oversized bodies", () => {
  const row = (id: string, content_chars?: number): MemoSummary => ({
    id,
    title: id,
    summary_l0: "",
    tags_json: "[]",
    version: 1,
    last_actor: "rina",
    updated_at: "2026-12-29T00:00:00.000Z",
    folder: "",
    pinned: 0,
    status: "normal",
    ...(content_chars === undefined ? {} : { content_chars }),
  });

  it("drops rows above WARM_MAX_CHARS and keeps rows from older caches without the hint", () => {
    const picked = selectWarmNotes([row("small", 100), row("huge", WARM_MAX_CHARS + 1), row("edge", WARM_MAX_CHARS), row("legacy")]);
    expect(picked.map((r) => r.id)).toEqual(["small", "edge", "legacy"]);
  });

  it("shares the viewport and timer cutoff in characters, including legacy snapshots", () => {
    expect([100, 15000, 15001, 21223, 64676, undefined].map(n => canAutoPrefetch(row("id", n))))
      .toEqual([true, true, false, false, false, true]);
  });

  it("never warms more than WARM_TOP_COUNT notes", () => {
    const many = Array.from({ length: WARM_TOP_COUNT + 9 }, (_, i) => row(`n${i}`, 10));
    expect(selectWarmNotes(many)).toHaveLength(WARM_TOP_COUNT);
  });

  it("does not reach past the first WARM_TOP_COUNT rows to fill the quota", () => {
    const list = [
      ...Array.from({ length: WARM_TOP_COUNT }, (_, i) => row(`big${i}`, WARM_MAX_CHARS + 100)),
      ...Array.from({ length: 6 }, (_, i) => row(`small${i}`, 100)),
    ];
    expect(selectWarmNotes(list)).toEqual([]);
    const mixed = [row("a", 100), row("huge", WARM_MAX_CHARS + 1), row("b", 100), ...Array.from({ length: WARM_TOP_COUNT }, (_, i) => row(`later${i}`, 100))];
    expect(selectWarmNotes(mixed).map((r) => r.id)).toEqual(["a", "b", ...Array.from({ length: WARM_TOP_COUNT - 3 }, (_, i) => `later${i}`)]);
  });
});
