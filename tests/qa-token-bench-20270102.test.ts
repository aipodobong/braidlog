import { it, expect } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
// @ts-expect-error Standalone Node benchmark is deliberately outside the production TS graph.
import { aggregate, tokens, runBench } from "../scripts/bench-token-savings.mjs";

it("counts cl100k tokens consistently", () => {
  expect(tokens("")).toBe(0);
  expect(tokens("hello world")).toBe(2);
  expect(tokens("장기기억")).toBeGreaterThan(0);
  expect(tokens("오늘의 결정")).toBe(tokens("오늘의 결정"));
});
it("sums calls and tokens with percentage point loss", () => {
  expect(aggregate([{ calls: 2, tokens: 10, hit: false }, { calls: 1, tokens: 30, hit: true }],
    { tokens: 200, recall: 100 })).toEqual({ tokens: 40, calls: 3, saved: 80, recall: 50, drop: 50 });
});
it("runs the quick datasets with empty 304s and paired JSON/TOON reads", async () => {
  const results = await runBench({ createBraidlogApp, NodeSqliteAdapter, quick: true });
  expect(results).toHaveLength(6);
  for (const { bytes304, transport, strategies } of results) {
    expect(bytes304).toBe(0);
    expect(Object.keys(strategies)).toHaveLength(8);
    expect(strategies.full.recall).toBe(100);
    const keys = (format: string) => transport.filter((r: {format: string}) => r.format === format)
      .map((r: {key: string}) => r.key);
    expect(keys("json")).toEqual(keys("toon"));
    expect(keys("json")).toHaveLength(2);
    expect(strategies.json.recall).toBe(100);
    expect(strategies.toon.recall).toBe(100);
  }
}, 15000);
