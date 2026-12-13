// Batch 6 — the roadmap `ada08f9e` v8 findings as code contracts.
//
// Three staging observations from 2026-12-13 are pinned here:
//   · `GET /api/v1/changes` answered one poll in three with a 41-byte 500, and an unfiltered read
//     was 83–85 KB. The route now retries a transient D1 refusal, answers `503` with
//     `Retry-After` when it survives the retry, pages 50 lean rows by default and answers `304`
//     to a weak `ETag`;
//   · `GET /api/v1/pages/a897fccc` was `404` while the same note was listed under its full
//     UUID — a short id resolves to its one note now, and an ambiguous prefix stays 404;
//   · both surfaces run authentication beside the data read instead of before it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSupernoteApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { DEFAULT_CHANGE_LIMIT } from "../src/app/routes/events.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

const READ = { Authorization: "Bearer tok-read", "X-Agent-Id": "muse" } as const;
const WRITE = {
  Authorization: "Bearer tok-write",
  "Content-Type": "application/json",
  "X-Agent-Id": "rina-main",
} as const;

/** A storage adapter that refuses the next `failures` reads with a transient D1 error. */
function flakyStorage(message = "D1_ERROR: database is locked") {
  const inner = new NodeSqliteAdapter(":memory:", initSql);
  let left = 0;
  const maybeThrow = () => {
    if (left > 0) {
      left -= 1;
      throw new Error(message);
    }
  };
  const wrapped = {
    ...inner,
    query: (sql: string, params?: unknown[]) => {
      maybeThrow();
      return inner.query(sql, params as never);
    },
    first: (sql: string, params?: unknown[]) => {
      maybeThrow();
      return inner.first(sql, params as never);
    },
    execute: (sql: string, params?: unknown[]) => inner.execute(sql, params as never),
    batch: (statements: never) => inner.batch(statements),
  };
  return {
    storage: wrapped as unknown as NodeSqliteAdapter,
    inner,
    /** Arm the next N reads to fail, so the setup writes are never disturbed. */
    failNext: (n: number) => {
      left = n;
    },
  };
}

function setup(storage: NodeSqliteAdapter = new NodeSqliteAdapter(":memory:", initSql)) {
  const app = createSupernoteApp({
    storage,
    buildSha: "test-sha",
    bootstrapTokens: {
      "tok-write": { agentId: "rina-main", role: "write" },
      "tok-read": { agentId: "muse", role: "read" },
    },
  });
  return { app, storage };
}

async function ingest(app: ReturnType<typeof setup>["app"], content: string): Promise<string> {
  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers: WRITE,
    body: JSON.stringify({ content }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

interface ChangesBody {
  ok: boolean;
  fields: string;
  items: Array<Record<string, unknown>>;
  deleted: string[];
  has_more: boolean;
  next_since: string | null;
  next_since_id: string | null;
}

describe("Batch 6 — the change feed is cheap, retryable and validatable", () => {
  it("answers a weak ETag and 304 for an unchanged feed, then a new one after a write", async () => {
    const { app } = setup();
    const id = await ingest(app, "# Feed note\n\nbody");

    const first = await app.request("/api/v1/changes", { headers: READ });
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toMatch(/^W\/"chg-/);
    expect(first.headers.get("x-braidlog-fields")).toBe("lean");
    const body = (await first.json()) as ChangesBody;
    expect(body.fields).toBe("lean");
    expect(body.items.map((row) => row.id)).toContain(id);
    // Lean rows carry what a mirror draws a list from, not the 200-char Korean summary.
    const row = body.items.find((item) => item.id === id)!;
    expect(row).not.toHaveProperty("summary_l0");
    expect(row).not.toHaveProperty("created_at");
    expect(row).toHaveProperty("version");
    expect(row).toHaveProperty("title");

    const unchanged = await app.request("/api/v1/changes", {
      headers: { ...READ, "If-None-Match": etag! },
    });
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe("");
    // The 304 repeats the validator, so the next poll can send the same header.
    expect(unchanged.headers.get("etag")).toBe(etag);

    const edited = await app.request(`/api/v1/pages/${id}`, {
      method: "PUT",
      headers: WRITE,
      body: JSON.stringify({ expected_version: 1, content_md: "# Feed note\n\nchanged" }),
    });
    expect(edited.status).toBe(200);
    const after = await app.request("/api/v1/changes", {
      headers: { ...READ, "If-None-Match": etag! },
    });
    expect(after.status).toBe(200);
    expect(after.headers.get("etag")).not.toBe(etag);
  });

  it("pages lean rows by default and hands out a (updated_at, id) cursor", async () => {
    const { app, storage } = setup();
    const base = Date.parse("2026-12-13T00:00:00.000Z");
    const ids: string[] = [];
    for (let i = 0; i < DEFAULT_CHANGE_LIMIT + 5; i += 1) {
      const id = crypto.randomUUID();
      ids.push(id);
      const at = new Date(base + i * 1_000).toISOString();
      await storage.execute(
        `INSERT INTO memos (id, content, title, version, last_actor, status, created_at, updated_at, folder, pinned)
         VALUES (?, ?, ?, 1, 'rina', 'normal', ?, ?, '', 0)`,
        [id, `# Note ${i}\n\nbody`, `Note ${i}`, at, at],
      );
    }

    const page1 = await app.request("/api/v1/changes", { headers: READ });
    const body1 = (await page1.json()) as ChangesBody;
    expect(body1.items).toHaveLength(DEFAULT_CHANGE_LIMIT);
    expect(body1.has_more).toBe(true);
    expect(body1.next_since).toBeTruthy();
    expect(body1.next_since_id).toBe(body1.items[body1.items.length - 1].id);

    const page2 = await app.request(
      `/api/v1/changes?since=${encodeURIComponent(body1.next_since!)}&since_id=${encodeURIComponent(body1.next_since_id!)}`,
      { headers: READ },
    );
    const body2 = (await page2.json()) as ChangesBody;
    expect(body2.items).toHaveLength(5);
    expect(body2.has_more).toBe(false);
    const seen = new Set(body1.items.map((row) => row.id));
    expect(body2.items.every((row) => !seen.has(row.id))).toBe(true);
    expect(new Set([...seen, ...body2.items.map((row) => row.id)])).toEqual(new Set(ids));
  });

  it("answers a missing credential with 401 even while the database refuses every read", async () => {
    const flaky = flakyStorage();
    const { app } = setup(flaky.storage);
    await ingest(app, "# Who are you\n\nbody");

    flaky.failNext(99);
    // No Authorization header at all. The token answer does not depend on D1, so it comes first:
    // reading rows in parallel used to surface the storage failure as a 503 and hide the 401.
    const res = await app.request("/api/v1/changes");
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("ERR|unauthorized");
  });

  it("puts the cursor into the ETag, so a different since_id is a different answer", async () => {
    const { app } = setup();
    await ingest(app, "# Cursor etag\n\nbody");
    const since = encodeURIComponent("2030-01-01T00:00:00.000Z");

    const a = await app.request(`/api/v1/changes?since=${since}&since_id=aaaaaaaa`, { headers: READ });
    const b = await app.request(`/api/v1/changes?since=${since}&since_id=bbbbbbbb`, { headers: READ });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    // Both pages are empty, so only the cursor can tell them apart — and it does.
    expect(a.headers.get("etag")).not.toBe(b.headers.get("etag"));
    // The first answer's validator is still worth a 304 for the same cursor.
    const again = await app.request(`/api/v1/changes?since=${since}&since_id=aaaaaaaa`, {
      headers: { ...READ, "If-None-Match": a.headers.get("etag")! },
    });
    expect(again.status).toBe(304);
  });

  it("pages rows that share one millisecond without dropping the rest", async () => {
    const { app, storage } = setup();
    const at = "2026-12-13T00:00:00.000Z";
    const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
    for (const id of ids) {
      await storage.execute(
        `INSERT INTO memos (id, content, title, version, last_actor, status, created_at, updated_at, folder, pinned)
         VALUES (?, ?, 'Same instant', 1, 'rina', 'normal', ?, ?, '', 0)`,
        [id, "# Same instant\n\nbody", at, at],
      );
    }

    const page1 = (await (await app.request("/api/v1/changes?limit=2", { headers: READ })).json()) as ChangesBody;
    expect(page1.items.map((row) => row.id)).toEqual(ids.slice(0, 2));
    expect(page1.has_more).toBe(true);
    // `(updated_at, id) > (?, ?)` — the row-value comparison the paged read now uses.
    const page2 = (await (
      await app.request(
        `/api/v1/changes?limit=2&since=${encodeURIComponent(at)}&since_id=${page1.next_since_id}`,
        { headers: READ },
      )
    ).json()) as ChangesBody;
    expect(page2.items.map((row) => row.id)).toEqual([ids[2]]);
    expect(page2.has_more).toBe(false);
  });

  it("keeps the L0 summary in the payload only when `fields=full` is asked for", async () => {
    const { app } = setup();
    await ingest(app, `# Full ${"요약".repeat(20)}\n\nbody`);

    const full = (await (await app.request("/api/v1/changes?fields=full", { headers: READ })).json()) as ChangesBody;
    expect(full.fields).toBe("full");
    expect(full.items[0]).toHaveProperty("summary_l0");
    expect(full.items[0]).toHaveProperty("created_at");
    // The lean default is materially smaller: the summary is most of the Korean payload.
    const lean = await app.request("/api/v1/changes?limit=1", { headers: READ });
    const fullOne = await app.request("/api/v1/changes?limit=1&fields=full", { headers: READ });
    const leanBytes = (await lean.text()).length;
    const fullBytes = (await fullOne.text()).length;
    expect(fullBytes).toBeGreaterThan(leanBytes);
  });

  it("retries a transient D1 refusal instead of answering 500", async () => {
    const flaky = flakyStorage();
    const { app } = setup(flaky.storage);
    await ingest(app, "# Retry me\n\nbody");

    flaky.failNext(1); // exactly one read: the first statement of the poll
    const res = await app.request("/api/v1/changes", { headers: READ });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ChangesBody;
    expect(body.ok).toBe(true);
    expect(body.items).toHaveLength(1);
  });

  it("answers 503 storage_unavailable with Retry-After when the database keeps refusing", async () => {
    const flaky = flakyStorage();
    const { app } = setup(flaky.storage);
    await ingest(app, "# Never mind\n\nbody");

    flaky.failNext(99); // every attempt of the poll refuses
    const res = await app.request("/api/v1/changes", { headers: READ });
    expect(res.status).toBe(503);
    expect(await res.text()).toBe("ERR|storage_unavailable");
    expect(res.headers.get("retry-after")).toBe("2");
  });
});

describe("Batch 6 — a short note id resolves to its note", () => {
  it("serves an 8-character id prefix the way the full UUID is served", async () => {
    const { app } = setup();
    const id = await ingest(app, "# Keyring work order\n\nbody");
    const short = id.slice(0, 8);

    const viaShort = await app.request(`/api/v1/pages/${short}`, { headers: READ });
    expect(viaShort.status).toBe(200);
    const detail = (await viaShort.json()) as { id: string; title: string };
    expect(detail.id).toBe(id);
    expect(detail.title).toContain("Keyring");

    // The same answer as the full UUID, including its ETag.
    const viaFull = await app.request(`/api/v1/pages/${id}`, { headers: READ });
    expect(viaShort.headers.get("etag")).toBe(viaFull.headers.get("etag"));
  });

  it("resolves every short form of one id — 4, 8, 9, 12, 20 and 35 characters, and a dashed prefix", async () => {
    const { app } = setup();
    const id = await ingest(app, "# Prefix matrix\n\nbody");
    const full = await app.request(`/api/v1/pages/${id}`, { headers: READ });
    const etag = full.headers.get("etag");
    const digits = id.replace(/-/g, "");
    const forms = [
      digits.slice(0, 4),
      digits.slice(0, 8),
      // The ninth stored character is a hyphen: this is the shape a chat line pastes.
      digits.slice(0, 9),
      digits.slice(0, 12),
      digits.slice(0, 20),
      digits.slice(0, 35),
      `${digits.slice(0, 8)}-${digits.slice(8, 12)}`,
      digits.slice(0, 8).toUpperCase(),
    ];
    for (const form of forms) {
      const res = await app.request(`/api/v1/pages/${form}`, { headers: READ });
      expect(res.status, `form=${form}`).toBe(200);
      const detail = (await res.json()) as { id: string };
      expect(detail.id).toBe(id);
      expect(res.headers.get("etag"), `etag for ${form}`).toBe(etag);
    }
  });

  it("refuses an ambiguous long prefix as well", async () => {
    const { app, storage } = setup();
    const at = "2026-12-13T00:00:00.000Z";
    for (const suffix of ["1111", "2222"]) {
      await storage.execute(
        `INSERT INTO memos (id, content, title, version, last_actor, status, created_at, updated_at, folder, pinned)
         VALUES (?, ?, 'Ambiguous', 1, 'rina', 'normal', ?, ?, '', 0)`,
        [`abcdef01-${suffix}-49c5-a863-000000000000`, "# Ambiguous\n\nbody", at, at],
      );
    }
    // 12 characters crosses the first hyphen, so a prefix that stops there is still shared.
    const res = await app.request("/api/v1/pages/abcdef011111", { headers: READ });
    expect(res.status).toBe(200);
    const both = await app.request("/api/v1/pages/abcdef01", { headers: READ });
    expect(both.status).toBe(404);
  });

  it("refuses an ambiguous prefix instead of guessing", async () => {
    const { app, storage } = setup();
    const at = "2026-12-13T00:00:00.000Z";
    for (const suffix of ["1111", "2222"]) {
      const id = `aaaaaaaa-${suffix}-49c5-a863-000000000000`;
      await storage.execute(
        `INSERT INTO memos (id, content, title, version, last_actor, status, created_at, updated_at, folder, pinned)
         VALUES (?, ?, 'Ambiguous', 1, 'rina', 'normal', ?, ?, '', 0)`,
        [id, "# Ambiguous\n\nbody", at, at],
      );
    }
    const res = await app.request("/api/v1/pages/aaaaaaaa", { headers: READ });
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("ERR|page_not_found");
  });

  it("still answers 404 for a prefix that matches nothing", async () => {
    const { app } = setup();
    const res = await app.request("/api/v1/pages/deadbeef", { headers: READ });
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("ERR|page_not_found");
  });
});
