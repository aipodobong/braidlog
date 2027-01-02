import { expect, it, vi } from "vitest";
import { setupNote } from "./perf-fixture.js";
import { outlineHeadings } from "../src/app/notes/incremental.js";
import { extractHeadingsL1 } from "../src/lib/note-utils.js";

it("preserves UTF-8 bytes and outline ids without transferring Markdown over REST or MCP", async () => {
  const { storage, request } = await setupNote();
  const content = "# 한글 🌱\n\n내용 👩‍💻\n\n## 다음\n\n#### 깊은 제목";
  const { id } = await (await request("/ingest", { content })).json() as { id: string };
  const headings = outlineHeadings({ content, headings_json: JSON.stringify(extractHeadingsL1(content)) });
  const bytes = new TextEncoder().encode(content).byteLength;
  const first = vi.spyOn(storage, "first");
  for (const view of ["status", "outline", "summary"]) {
    for (const format of ["json", "toon"]) {
      const rest = await (await request("/pages/" + id + "?view=" + view + "&format=" + format)).text();
      const rpc = await (await request("/mcp", {
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_note", arguments: { id, view, format } },
      })).json() as { result: { content: { text: string }[] } };
      expect(rpc.result.content[0].text).toBe(rest);
      if (view === "status") expect(rest).toContain(format === "json" ? '"content_bytes":' + bytes : "|bytes=" + bytes);
      if (view === "outline" && format === "json") expect(JSON.parse(rest).headings).toEqual(headings);
    }
  }
  const reads = first.mock.calls.map(([sql]) => sql).filter(sql => /FROM memos WHERE id =/i.test(sql));
  expect(reads.length).toBeGreaterThanOrEqual(12);
  for (const sql of reads) expect(sql.replace("length(CAST(content AS BLOB))", "")).not.toMatch(/\bcontent\b|SELECT \*/i);
});

it("waits for legacy heading ids before returning the first outline", async () => {
  const { storage, request, page } = await setupNote();
  await storage.execute("UPDATE memos SET headings_json = ?", [JSON.stringify([{ level: 1, text: "TimingTitle" }])]);
  const result = await request(page + "?view=outline");
  expect(await result.json()).toMatchObject({ headings: [{ level: 1, text: "TimingTitle", block_id: "b0" }] });
});

it("revalidates the detail when only the expiry changes or passes", async () => {
  const { request, page, storage } = await setupNote();
  const path = page + "?with_share=1";
  expect((await request(page + "/share", { expires_in_days: 1 })).ok).toBe(true);
  const live = await request(path);
  expect(await live.json()).toMatchObject({ share_state: "public", expires_at: expect.any(String) });
  expect((await request(page + "/share", { expires_in_days: 7 })).ok).toBe(true);
  const extended = await request(path, undefined, live.headers.get("etag")!);
  expect(extended.status).toBe(200);
  await storage.execute("UPDATE public_shares SET expires_at='2000-01-01T00:00:00Z'");
  const expired = await request(path, undefined, extended.headers.get("etag")!);
  expect(expired.status).toBe(200);
  expect(await expired.json()).toMatchObject({ share_state: "private", visibility: { link: "expired" } });
});
