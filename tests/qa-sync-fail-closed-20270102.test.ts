import { expect, it } from "vitest";
import { setup, bearer } from "./attachment-fixture.js";
import type { SqlParam } from "../src/storage/adapter.js";

const locked = "D1_ERROR: database is locked";
const epoch = "1970-01-01T00:00:00.000Z|";
const poll = "?cursor=" + encodeURIComponent(epoch);

async function fixture() {
  const { storage, app, note, scoped } = await setup();
  const id = await note("HiddenBody", "HiddenFolder");
  const headers = await scoped("HiddenFolder");
  const fault = { auth: "", head: false, reads: 0 };
  function inspect(sql: string) {
    if (/\bmemos\b/i.test(sql)) {
      fault.reads++;
      if (fault.head) throw new Error(locked);
    }
    if (fault.auth && /FROM agent_tokens/i.test(sql)) throw new Error(fault.auth);
  }
  const first = storage.first.bind(storage), query = storage.query.bind(storage);
  storage.first = async <T>(sql: string, params?: SqlParam[]) => {
    inspect(sql);
    return first<T>(sql, params);
  };
  storage.query = async <T>(sql: string, params?: SqlParam[]) => {
    inspect(sql);
    return query<T>(sql, params);
  };
  const sync = (suffix = "", auth: Record<string, string> = headers) =>
    app.request("/api/v1/sync" + suffix, { headers: auth });
  async function denied(res: Response, status: number) {
    expect(res.status).toBe(status);
    const body = await res.text();
    expect([id, "Garden", "HiddenFolder", "cursor", epoch, '"head"'].some(s => body.includes(s))).toBe(false);
    if (status === 503) {
      expect(res.headers.get("retry-after")).toBe("2");
      expect(body.includes("storage_unavailable")).toBe(true);
    }
  }
  return { storage, fault, headers, sync, denied, id };
}

it.each(["", poll])("stops before protected reads on auth failure %s", async suffix => {
  const { fault, sync, denied } = await fixture();
  fault.auth = locked;
  await denied(await sync(suffix), 503);
  fault.auth = "boom";
  await denied(await sync(suffix), 500);
  expect(fault.reads).toBe(0);
});

it("rejects missing, invalid and mismatched credentials", async () => {
  const { fault, headers, sync, denied } = await fixture();
  await denied(await sync("", {}), 401);
  await denied(await sync(poll, bearer(crypto.randomUUID())), 401);
  await denied(await sync("", { ...headers, "x-agent-id": "other" }), 403);
  expect(fault.reads).toBe(0);
});

it("distinguishes a failed head from a real head and an empty workspace", async () => {
  const { storage, fault, sync, denied, id } = await fixture();
  fault.head = true;
  await denied(await sync(), 503);
  fault.head = false;
  expect(await (await sync()).json()).toMatchObject({ head: true, cursor: expect.stringContaining(id) });
  expect(await (await sync(poll)).json()).toMatchObject({ items: [{ id }] });
  await storage.execute("DELETE FROM memos");
  expect(await (await sync()).json()).toMatchObject({ head: true, cursor: epoch });
});
