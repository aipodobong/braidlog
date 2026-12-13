import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSupernoteApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { rowToChangeEvent, SSE_POLL_LIMIT } from "../src/app/routes/events.js";

/**
 * The cross-isolate SSE fallback (`GET /api/v1/events/stream` + the D1 1s cursor poll).
 *
 * In production the write (`POST /api/v1/ingest`) and the open stream can land in two different
 * Worker isolates, and `changeFeed.publish()` only reaches subscribers of its own isolate. These
 * tests write straight through the storage adapter, which is exactly what a write handled by
 * another isolate looks like from here: the row exists, but no local push ever happens.
 */

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

const READ = { Authorization: "Bearer tok-read", "X-Agent-Id": "muse" };
const WRITE = { Authorization: "Bearer tok-write", "Content-Type": "application/json", "X-Agent-Id": "rina-main" };

function setup() {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A reader that keeps pumping the stream into a string and lets a test wait for a needle. */
function sseReader(res: Response) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let ended = false;
  void (async () => {
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        text += decoder.decode(next.value, { stream: true });
      }
    } catch {
      // canceled by the test
    }
    ended = true;
  })();
  return {
    text: () => text,
    async waitFor(needle: string, timeoutMs = 3_500): Promise<string> {
      const deadline = Date.now() + timeoutMs;
      while (!text.includes(needle)) {
        if (Date.now() > deadline) {
          throw new Error(`timed out waiting for ${needle}: ${text.slice(-400)}`);
        }
        if (ended) throw new Error(`stream closed while waiting for ${needle}: ${text.slice(-400)}`);
        await sleep(15);
      }
      return text;
    },
    cancel: () => reader.cancel().catch(() => undefined),
  };
}

/** Insert a row the way an ingest in another isolate would leave it. */
async function insertMemo(
  storage: NodeSqliteAdapter,
  row: { id?: string; title?: string; version?: number; status?: string; at?: string; actor?: string } = {},
): Promise<{ id: string; at: string }> {
  const id = row.id ?? crypto.randomUUID();
  const at = row.at ?? new Date().toISOString();
  await storage.execute(
    `INSERT INTO memos (id, content, title, version, last_actor, status, created_at, updated_at, folder, pinned)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 0)`,
    [id, `# ${row.title ?? "Note"}\n\nbody`, row.title ?? "Note", row.version ?? 1, row.actor ?? "rina", row.status ?? "normal", at, at],
  );
  return { id, at };
}

describe("SSE cross-isolate fallback: the D1 1s cursor poll", () => {
  it("1. delivers note.created from a write this isolate never published", async () => {
    const { app, storage } = setup();
    const res = await app.request("/api/v1/events/stream", { headers: READ });
    expect(res.status).toBe(200);
    const sse = sseReader(res);
    try {
      await sse.waitFor("event: hello");
      const { id } = await insertMemo(storage, { title: "Cross isolate" });
      const frames = await sse.waitFor("event: note.created");
      expect(frames).toContain(id);
      // `via: poll` is the proof the row came from the cursor, not from an in-isolate push.
      expect(frames).toContain('"via":"poll"');
    } finally {
      await sse.cancel();
    }
  });

  it("2. reports an update and a trash as note.updated / note.deleted", async () => {
    const { app, storage } = setup();
    const res = await app.request("/api/v1/events/stream", { headers: READ });
    const sse = sseReader(res);
    try {
      await sse.waitFor("event: hello");
      const { id } = await insertMemo(storage, { title: "Edited" });
      await sse.waitFor("event: note.created");

      await storage.execute("UPDATE memos SET version = 2, updated_at = ?, last_actor = ? WHERE id = ?", [
        new Date(Date.now() + 1).toISOString(),
        "rina",
        id,
      ]);
      const afterEdit = await sse.waitFor("event: note.updated");
      expect(afterEdit.split("event: note.updated")[1]).toContain(id);

      const beforeDelete = afterEdit.length;
      await storage.execute("UPDATE memos SET status = 'trashed', version = 3, updated_at = ?, deleted_at = ? WHERE id = ?", [
        new Date(Date.now() + 2).toISOString(),
        new Date().toISOString(),
        id,
      ]);
      const afterDelete = await sse.waitFor("event: note.deleted");
      expect(afterDelete.slice(beforeDelete)).toContain(id);
    } finally {
      await sse.cancel();
    }
  });

  it("3. keeps the stream's `types` and `memo_id` filters on polled events", async () => {
    const { app, storage } = setup();
    const target = crypto.randomUUID();
    const other = crypto.randomUUID();
    const res = await app.request(`/api/v1/events/stream?types=note.deleted&memo_id=${target}`, { headers: READ });
    const sse = sseReader(res);
    try {
      await sse.waitFor("event: hello");

      // Wrong type: a created note is not a `note.deleted`.
      await insertMemo(storage, { id: target, title: "Kept" });
      await sleep(1_400);
      expect(sse.text()).not.toContain("event: note.created");

      // Wrong memo: a deletion of another note is filtered out.
      await insertMemo(storage, { id: other, title: "Other", version: 2, status: "trashed" });
      await sleep(1_400);
      expect(sse.text()).not.toContain(other);

      // Right type and right memo.
      await storage.execute("UPDATE memos SET status = 'trashed', version = 2, updated_at = ? WHERE id = ?", [
        new Date(Date.now() + 5).toISOString(),
        target,
      ]);
      const frames = await sse.waitFor("event: note.deleted");
      expect(frames).toContain(target);
    } finally {
      await sse.cancel();
    }
  });

  it("4. does not send a change twice when the local push already delivered it", async () => {
    const { app } = setup();
    const res = await app.request("/api/v1/events/stream", { headers: READ });
    const sse = sseReader(res);
    try {
      await sse.waitFor("event: hello");
      const created = await app.request("/api/v1/ingest", {
        method: "POST",
        headers: WRITE,
        body: JSON.stringify({ content: "# Same isolate\n\nbody" }),
      });
      expect(created.status).toBe(201);
      const { id } = (await created.json()) as { id: string };
      await sse.waitFor("event: note.created");
      // Two poll ticks pass; the polled copy of the same (memo, version) must be dropped.
      await sleep(2_400);
      const frames = sse.text().split("event: note.created").length - 1;
      expect(frames).toBe(1);
      expect(sse.text()).toContain(id);
    } finally {
      await sse.cancel();
    }
  });

  it("5. drains a burst larger than one page without losing a row with the same timestamp", async () => {
    const { app, storage } = setup();
    const res = await app.request("/api/v1/events/stream", { headers: READ });
    const sse = sseReader(res);
    try {
      await sse.waitFor("event: hello");
      const at = new Date().toISOString();
      const ids: string[] = [];
      for (let i = 0; i < SSE_POLL_LIMIT + 5; i += 1) {
        const { id } = await insertMemo(storage, { title: `Burst ${i}`, at });
        ids.push(id);
      }
      const deadline = Date.now() + 5_000;
      while (ids.some((id) => !sse.text().includes(id))) {
        if (Date.now() > deadline) {
          const missing = ids.filter((id) => !sse.text().includes(id));
          throw new Error(`missing ${missing.length} of ${ids.length}: ${missing.slice(0, 3).join(",")}`);
        }
        await sleep(50);
      }
    } finally {
      await sse.cancel();
    }
  });

  it("6. stops querying once the client disconnects", async () => {
    const { app, storage } = setup();
    let polls = 0;
    const original = storage.query.bind(storage);
    (storage as unknown as { query: typeof storage.query }).query = async (sql: string, params?: never) => {
      if (sql.includes("(updated_at, id) > (?, ?)")) polls += 1;
      return original(sql, params as never);
    };

    const res = await app.request("/api/v1/events/stream", { headers: READ });
    const sse = sseReader(res);
    await sse.waitFor("event: hello");
    await sleep(2_200);
    expect(polls).toBeGreaterThanOrEqual(1);

    await sse.cancel();
    await sleep(150);
    const afterCancel = polls;
    await sleep(2_000);
    expect(polls).toBe(afterCancel);
  });

  it("7. maps a row to the event its writer would have pushed", () => {
    const base = { id: "m1", title: "T", last_actor: "rina", created_at: "2026-12-13T00:00:00.000Z", status: "normal" };
    const created = rowToChangeEvent({ ...base, version: 1, updated_at: "2026-12-13T00:00:00.000Z", folder: "업무" });
    expect(created.type).toBe("note.created");
    expect(created.id).toBe("poll-m1-1");
    expect(created.memo_id).toBe("m1");
    expect(created.data).toEqual({ via: "poll", folder: "업무", status: "normal" });

    const updated = rowToChangeEvent({ ...base, version: 4, updated_at: "2026-12-13T00:00:09.000Z", folder: null });
    expect(updated.type).toBe("note.updated");
    expect(updated.at).toBe("2026-12-13T00:00:09.000Z");
    expect(updated.data).toEqual({ via: "poll", folder: "", status: "normal" });

    const deleted = rowToChangeEvent({ ...base, version: 5, status: "trashed", folder: "", updated_at: "2026-12-13T00:00:10.000Z" });
    expect(deleted.type).toBe("note.deleted");
    expect(deleted.data).toEqual({ via: "poll", folder: "", status: "trashed" });
  });
});
