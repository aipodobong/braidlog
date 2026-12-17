/**
 * Phase 3 · batch 9-A — D1 operating safety.
 *
 * Three promises, each asserted here and again on the deployed worker:
 *  1. a request costs a *bucket*, not a row (`agent_api_stats_rollup`);
 *  2. the day's write budget warns at 70% and stops bookkeeping writes at 85%, and says so on
 *     `/api/v1/health`;
 *  3. `GET /api/v1/sync?cursor=…` answers the change since a cursor in one lean page, with a
 *     weak `ETag` that turns a quiet second into `304`.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { AgentStatsBuffer, bucketStart, mergeAgentTotals, STATS_BUCKET_MS } from "../src/lib/agent-stats.js";
import { BLOCK_RATIO, BUDGET_FLUSH_MS, BUDGET_FLUSH_ROWS, WARN_RATIO, WriteBudget, type WriteBudgetRow } from "../src/lib/write-budget.js";
import { formatSyncCursor, parseSyncCursor } from "../src/app/routes/sync.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

const H_WRITE = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
const H_READ = { Authorization: "Bearer tok-read" };
const H_ADMIN = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };

function setup(options: { dailyWriteBudget?: number } = {}) {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createBraidlogApp({
    storage,
    dailyWriteBudget: options.dailyWriteBudget,
    bootstrapTokens: {
      "tok-admin": { agentId: "owner-admin", role: "admin" },
      "tok-write": { agentId: "rina-main", role: "write" },
      "tok-read": { agentId: "muse", role: "read" },
    },
  });
  return { app, storage };
}

async function createNote(app: ReturnType<typeof setup>["app"], title = "Sync note") {
  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers: { Authorization: "Bearer tok-write", "Content-Type": "text/plain" },
    body: `# ${title}\n\nBody of ${title}`,
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string };
}

describe("9-A · agent byte telemetry is a rollup, not a row per request", () => {
  it("folds three calls to one endpoint into one bucket with calls = 3", async () => {
    const { app, storage } = setup();
    for (let i = 0; i < 3; i += 1) {
      const res = await app.request("/api/v1/query?q=Braidlog", { headers: H_READ });
      expect(res.status).toBe(200);
    }
    const rows = await storage.query<{ endpoint: string; calls: number; req_bytes: number; res_bytes: number }>(
      "SELECT endpoint, calls, req_bytes, res_bytes FROM agent_api_stats_rollup WHERE endpoint = ?",
      ["/api/v1/query"],
    );
    expect(rows.length).toBe(1);
    expect(rows[0].calls).toBe(3);
    expect(rows[0].res_bytes).toBeGreaterThan(0);

    // The per-request table is no longer written: that is where the day's rows went.
    const legacy = await storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM agent_api_stats");
    expect(legacy?.c).toBe(0);
  });

  it("still answers /agent/stats with the calls in this isolate's buffer", async () => {
    const { app } = setup();
    await app.request("/api/v1/query?q=Braidlog", { headers: H_READ });
    const read = async () =>
      (await (await app.request("/api/v1/agent/stats", { headers: H_READ })).json()) as {
        ok: boolean;
        agents: Array<{ agent_id: string; calls: number; res_bytes: number }>;
      };
    const first = await read();
    expect(first.ok).toBe(true);
    const muse = first.agents.find((row) => row.agent_id === "muse");
    expect(muse).toBeTruthy();
    expect(muse!.calls).toBeGreaterThanOrEqual(1); // the query that was just served
    // This read is itself telemetry: the next one sees it, which is what "exact" means here.
    const second = await read();
    expect(second.agents.find((row) => row.agent_id === "muse")!.calls).toBeGreaterThan(muse!.calls);
  });

  it("buffers in memory and flushes one row per bucket on demand", async () => {
    const written: unknown[][] = [];
    const buffer = new AgentStatsBuffer(async (rows) => {
      written.push(rows);
    });
    buffer.record({ agentId: "a", endpoint: "/x", method: "GET", status: 200, reqBytes: 1, resBytes: 10 });
    buffer.record({ agentId: "a", endpoint: "/x", method: "GET", status: 200, reqBytes: 2, resBytes: 20 });
    expect(buffer.pendingCount).toBe(1);
    expect(buffer.pendingCalls).toBe(2);
    // Not a full bucket yet: an ordinary request does not write.
    expect(await buffer.flush()).toBe(0);
    expect(written.length).toBe(0);
    // Forced (a Node host awaits its tail): one row carrying both calls.
    expect(await buffer.flush(true)).toBe(1);
    const row = (written[0] as Array<Record<string, number>>)[0];
    expect(row.calls).toBe(2);
    expect(row.req_bytes).toBe(3);
    expect(row.res_bytes).toBe(30);
    expect(buffer.pendingCount).toBe(0);
  });

  it("a failed flush keeps its rows for the next attempt", async () => {
    let fail = true;
    const buffer = new AgentStatsBuffer(async () => {
      if (fail) throw new Error("D1_ERROR: unavailable");
    });
    buffer.record({ agentId: "a", endpoint: "/x", method: "GET", status: 200, reqBytes: 0, resBytes: 1 });
    expect(await buffer.flush(true)).toBe(0);
    expect(buffer.pendingCount).toBe(1);
    fail = false;
    expect(await buffer.flush(true)).toBe(1);
  });

  it("bucketStart is the 10-minute floor and mergeAgentTotals adds the buffer", () => {
    const at = Date.parse("2026-12-18T03:07:42.000Z");
    expect(bucketStart(at)).toBe("2026-12-18T03:00:00.000Z");
    expect(STATS_BUCKET_MS).toBe(600_000);
    const merged = mergeAgentTotals(
      [{ agent_id: "a", calls: 5, req_bytes: 50, res_bytes: 500 }],
      [
        {
          agent_id: "a",
          endpoint: "/x",
          method: "GET",
          status: 200,
          bucket_start: bucketStart(),
          calls: 2,
          req_bytes: 20,
          res_bytes: 200,
          updated_at: new Date().toISOString(),
        },
      ],
    );
    expect(merged).toEqual([{ agent_id: "a", calls: 7, req_bytes: 70, res_bytes: 700 }]);
  });
});

describe("9-A · the daily write budget and its circuit breaker", () => {
  it("warns at 70% and blocks bookkeeping writes at 85%", () => {
    const flushed: WriteBudgetRow[] = [];
    let now = Date.parse("2026-12-18T01:00:00.000Z");
    const budget = new WriteBudget({
      budget: 100_000,
      flush: async (row) => {
        flushed.push(row);
      },
      clock: () => now,
    });
    expect(budget.state).toBe("ok");

    budget.noteRows(69_000);
    expect(budget.state).toBe("ok");
    budget.noteRows(2_000);
    expect(budget.state).toBe("warn");
    expect(budget.allowsNonEssential()).toBe(true);

    budget.noteRows(14_000);
    expect(budget.state).toBe("blocked");
    expect(budget.allowsNonEssential()).toBe(false);
    expect(budget.snapshot().blocked_writes).toBe(1);
    expect(budget.snapshot().pct).toBe(85);

    // A new UTC day starts the count over, without a restart.
    now += 24 * 60 * 60 * 1000;
    expect(budget.snapshot().used).toBe(0);
    expect(budget.state).toBe("ok");
  });

  it("adopts the stored day and never counts a reload below what it already wrote", () => {
    const budget = new WriteBudget({ budget: 50_000 });
    budget.noteRows(1_000);
    budget.hydrate({ day: new Date().toISOString().slice(0, 10), rows: 900, budget: 50_000, updated_at: "" });
    expect(budget.snapshot().used).toBe(1_000);
    budget.hydrate({ day: "2000-01-01", rows: 49_000, budget: 50_000, updated_at: "" });
    expect(budget.snapshot().used).toBe(1_000); // another day's row is ignored
  });

  it("reports the breaker on /health and /summary so the UI can show it", async () => {
    const { app } = setup({ dailyWriteBudget: 4 });
    // Enough writes to pass 85% of a 4-row day (every insert, comment and bucket counts).
    await createNote(app, "one");
    await createNote(app, "two");
    const health = (await (await app.request("/api/v1/health")).json()) as {
      write_budget: { day: string; used: number; budget: number; pct: number; state: string; remaining: number };
      push_enabled: boolean;
    };
    expect(health.write_budget.budget).toBe(4);
    expect(health.write_budget.used).toBeGreaterThanOrEqual(4);
    expect(health.write_budget.used).toBeGreaterThan(0);
    expect(health.write_budget.state).toBe("blocked");
    expect(health.push_enabled).toBe(false);

    const summary = (await (await app.request("/api/v1/summary", { headers: H_READ })).json()) as {
      write_budget: { state: string };
    };
    expect(summary.write_budget.state).toBe("blocked");
  });

  it("writes the day's row back after 500 new rows, not only after ten minutes", async () => {
    const flushed: WriteBudgetRow[] = [];
    const budget = new WriteBudget({ budget: 100_000, flush: async (row) => void flushed.push(row) });
    expect(budget.isDue()).toBe(false);
    budget.noteRows(BUDGET_FLUSH_ROWS - 1);
    expect(budget.isDue()).toBe(false);
    budget.noteRows(1);
    expect(budget.isDue()).toBe(true);
    expect(await budget.flush()).toBe(true);
    expect(flushed[0]?.rows).toBe(BUDGET_FLUSH_ROWS);
    // …and the ten-minute rule still holds for a quiet stretch.
    expect(budget.isDue()).toBe(false);
    let now = Date.now();
    const slow = new WriteBudget({ budget: 100_000, flush: async () => undefined, clock: () => now });
    slow.noteRows(3);
    expect(slow.isDue()).toBe(false);
    now += BUDGET_FLUSH_MS + 1;
    expect(slow.isDue()).toBe(true);
  });

  it("the thresholds match the documented 70/85", () => {
    expect(WARN_RATIO).toBe(0.7);
    expect(BLOCK_RATIO).toBe(0.85);
  });
});

describe("9-A · GET /sync — the one-second cursor poll", () => {
  it("answers the head cursor and nothing else without a cursor", async () => {
    const { app } = setup();
    await createNote(app, "Head note");
    const res = await app.request("/api/v1/sync", { headers: H_READ });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { head: boolean; cursor: string; items: unknown[] };
    expect(body.head).toBe(true);
    expect(body.items).toEqual([]);
    expect(parseSyncCursor(body.cursor)).toBeTruthy();
  });

  it("answers what changed since a cursor, and 304s when nothing did", async () => {
    const { app } = setup();
    const head = (await (await app.request("/api/v1/sync", { headers: H_READ })).json()) as { cursor: string };
    const note = await createNote(app, "After the cursor");

    const first = await app.request(`/api/v1/sync?cursor=${encodeURIComponent(head.cursor)}`, { headers: H_READ });
    expect(first.status).toBe(200);
    const page = (await first.json()) as {
      items: Array<{ id: string; title: string; version: number }>;
      next_cursor: string;
      has_more: boolean;
    };
    expect(page.items.some((item) => item.id === note.id && item.title === "After the cursor")).toBe(true);

    // The same poll again, with the validator the first answer carried: one aggregate read, 304.
    const etag = first.headers.get("etag");
    expect(etag).toMatch(/^W\//);
    const again = await app.request(`/api/v1/sync?cursor=${encodeURIComponent(head.cursor)}`, {
      headers: { ...H_READ, "If-None-Match": etag! },
    });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
  });

  it("reports a trashed note as a tombstone, not as a row to open", async () => {
    const { app } = setup();
    const head = (await (await app.request("/api/v1/sync", { headers: H_READ })).json()) as { cursor: string };
    const note = await createNote(app, "To be trashed");
    await app.request(`/api/v1/pages/${note.id}`, { method: "DELETE", headers: H_WRITE });

    const page = (await (
      await app.request(`/api/v1/sync?cursor=${encodeURIComponent(head.cursor)}`, { headers: H_READ })
    ).json()) as { items: Array<{ id: string }>; deleted: string[] };
    expect(page.items.some((item) => item.id === note.id)).toBe(false);
    expect(page.deleted).toContain(note.id);
  });

  it("pages a burst with (updated_at, id) and says there is more", async () => {
    const { app } = setup();
    const head = (await (await app.request("/api/v1/sync", { headers: H_READ })).json()) as { cursor: string };
    for (let i = 0; i < 3; i += 1) await createNote(app, `Burst ${i}`);
    const page = (await (
      await app.request(`/api/v1/sync?cursor=${encodeURIComponent(head.cursor)}&limit=2`, { headers: H_READ })
    ).json()) as { items: unknown[]; has_more: boolean; next_cursor: string };
    expect(page.items.length).toBe(2);
    expect(page.has_more).toBe(true);
    const rest = (await (
      await app.request(`/api/v1/sync?cursor=${encodeURIComponent(page.next_cursor)}`, { headers: H_READ })
    ).json()) as { items: unknown[] };
    expect(rest.items.length).toBe(1);
  });

  it("answers on the short /api alias too, and refuses a caller with no token", async () => {
    const { app } = setup();
    expect((await app.request("/api/sync", { headers: H_READ })).status).toBe(200);
    expect((await app.request("/api/v1/sync")).status).toBe(401);
  });

  it("reads the cursor format it writes", () => {
    const cursor = { updatedAt: "2026-12-18T01:02:03.000Z", id: "abc-123" };
    expect(parseSyncCursor(formatSyncCursor(cursor))).toEqual(cursor);
    expect(parseSyncCursor("nonsense")).toBeNull();
    expect(parseSyncCursor("not-a-date|x")).toBeNull();
    expect(parseSyncCursor(undefined)).toBeNull();
  });
});
