import { expect, it } from "vitest";
import { Hono } from "hono";
import { withServerTiming } from "../src/app/http/timing.js";
import type { Variables } from "../src/app/types.js";
import { setupNote } from "./perf-fixture.js";

it("appends to existing timing on a 500", async () => {
  const app = new Hono<{ Variables: Variables }>();
  app.use("*", withServerTiming);
  app.get("/", c => c.body(null, 500, { "Server-Timing": "db;dur=1.0" }));
  expect((await app.request("/")).headers.get("server-timing")).toMatch(/^db;dur=1\.0, app;dur=\d+\.\d$/);
});

it("leaves a streaming response unread and unlocked", async () => {
  const app = new Hono<{ Variables: Variables }>();
  app.use("/api/*", withServerTiming);
  const stream = new ReadableStream({ start(controller) { controller.close(); } });
  app.get("/api/v1/events/stream", () => new Response(stream));
  const res = await app.request("/api/v1/events/stream");
  expect(res.headers.get("server-timing")).toContain("app;dur=");
  expect(res.body).toBe(stream);
  expect(res.bodyUsed || stream.locked).toBe(false);
});

it("times health, errors and MCP while preserving security headers", async () => {
  const { app, request } = await setupNote();

  const health = await app.request("/api/v1/health");
  expect(health.status).toBe(200);
  expect(health.headers.get("referrer-policy")).toBe("no-referrer");
  expect(health.headers.has("content-security-policy")).toBe(true);
  const missing = await request("/pages/missing");
  expect(missing.status).toBe(404);
  const mcp = await request("/mcp", { jsonrpc: "2.0", method: "tools/list", id: 1 });
  expect(mcp.status).toBe(200);
  for (const res of [health, missing, mcp]) expect(res.headers.get("server-timing")).toMatch(/\bapp;dur=\d+\.\d$/);
});

it("limits page timing to mode and durations on 200 and 304", async () => {
  const { request, page } = await setupNote();
  for (const mode of ["meta", "full", "outline", "summary"]) {
    const path = page + "?view=" + mode;
    const first = await request(path);
    const cached = await request(path, undefined, first.headers.get("etag")!);
    expect([first.status, cached.status]).toEqual([200, 304]);
    for (const res of [first, cached]) {
      const header = res.headers.get("server-timing");
      expect(header).toMatch(/^read;desc="(meta|full|outline|summary)";dur=\d+\.\d, app;dur=\d+\.\d$/);
      expect(header).toContain(`desc="${mode}"`);
    }
  }
});
