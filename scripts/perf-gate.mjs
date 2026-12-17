#!/usr/bin/env node
/**
 * The performance gate (`npm run perf:gate`).
 *
 * Phase 2 closed on numbers, so the numbers live in CI rather than in a chat: a pull request that
 * makes the server slower, the initial bundle fatter or the change feed stop answering `304` fails
 * here. What it measures against a freshly booted `dist/node.js` and `dist-web/`:
 *
 *  · `/query` p95         — the list read every screen starts with      (budget 400 ms, local)
 *  · `PUT` p95            — the save the editor waits for               (budget 800 ms, local)
 *  · first HTML           — the shell a phone gets before any JS         (budget 1200 ms)
 *  · conditional polls    — `/changes` and `/sync` must answer 304 with 0 bytes (100%)
 *  · initial JS           — the entry a cold phone downloads             (budget 620 KB)
 *
 * INP itself needs a browser and lives in `scripts/inp-gate.mjs`; this gate is what a CI job can
 * run in seconds on any machine.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { startServer, BUDGETS, PERF_CORPUS } from "./gate-lib.mjs";

const results = [];
const record = (name, value, budget, unit, ok) => {
  results.push({ name, value, budget, unit, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} — ${value}${unit} (budget ${budget}${unit})`);
};

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];

const server = await startServer({ seed: PERF_CORPUS });
try {
  const { api, base } = server;

  // 1 — the list read.
  const queryTimes = [];
  for (let i = 0; i < 20; i += 1) {
    const started = performance.now();
    const res = await api(`/api/v1/query?limit=40${i % 2 ? "&q=노트" : ""}`);
    await res.arrayBuffer();
    queryTimes.push(performance.now() - started);
    if (!res.ok) throw new Error(`query failed: ${res.status}`);
  }
  const queryP95 = Math.round(pct(queryTimes.sort((a, b) => a - b), 95));
  record("query p95", queryP95, BUDGETS.queryP95Ms, "ms", queryP95 <= BUDGETS.queryP95Ms);

  // 2 — the save.
  const notes = await (await api("/api/v1/query?limit=1")).json();
  const id = notes.items[0].id;
  const writeTimes = [];
  for (let i = 0; i < 6; i += 1) {
    const current = await (await api(`/api/v1/pages/${id}`)).json();
    const started = performance.now();
    const res = await api(`/api/v1/pages/${id}`, {
      method: "PUT",
      body: JSON.stringify({ expected_version: current.version, content: `# 저장 측정 ${i}\n\n본문 ${i}` }),
    });
    await res.arrayBuffer();
    writeTimes.push(performance.now() - started);
    if (!res.ok) throw new Error(`PUT failed: ${res.status}`);
  }
  const writeP95 = Math.round(pct(writeTimes.sort((a, b) => a - b), 95));
  record("write p95", writeP95, BUDGETS.writeP95Ms, "ms", writeP95 <= BUDGETS.writeP95Ms);

  // 3 — the shell.
  const htmlStart = performance.now();
  const html = await (await fetch(`${base}/`)).text();
  const firstHtml = Math.round(performance.now() - htmlStart);
  record("first HTML", firstHtml, BUDGETS.firstHtmlMs, "ms", firstHtml <= BUDGETS.firstHtmlMs && html.includes("<div id=\"root\""));

  // 4 — conditional polls: every one of ten must be a 304 with no body.
  const changesFirst = await api("/api/v1/changes?limit=20");
  await changesFirst.arrayBuffer();
  const changesEtag = changesFirst.headers.get("etag");
  let changes304 = 0;
  let changesBytes = 0;
  for (let i = 0; i < 10; i += 1) {
    const res = await api("/api/v1/changes?limit=20", { headers: { "If-None-Match": changesEtag } });
    const body = await res.arrayBuffer();
    if (res.status === 304) changes304 += 1;
    changesBytes += body.byteLength;
  }
  record("changes 304 rate", `${changes304}/10`, "10/10", "", changes304 === 10 && changesBytes === 0);

  const syncHead = await (await api("/api/v1/sync")).json();
  const syncFirst = await api(`/api/v1/sync?cursor=${encodeURIComponent(syncHead.cursor)}`);
  await syncFirst.arrayBuffer();
  const syncEtag = syncFirst.headers.get("etag");
  let sync304 = 0;
  for (let i = 0; i < 10; i += 1) {
    const res = await api(`/api/v1/sync?cursor=${encodeURIComponent(syncHead.cursor)}`, {
      headers: { "If-None-Match": syncEtag },
    });
    await res.arrayBuffer();
    if (res.status === 304) sync304 += 1;
  }
  record("sync 304 rate", `${sync304}/10`, "10/10", "", sync304 === 10);

  // 5 — the entry bundle a cold phone downloads.
  const indexHtml = readFileSync(join("dist-web", "index.html"), "utf8");
  const preloads = [...indexHtml.matchAll(/<(?:script|link)[^>]+(?:src|href)="([^"]+\.(?:js|css))"/g)].map((m) => m[1]);
  let initialBytes = 0;
  for (const href of new Set(preloads)) {
    const path = join("dist-web", href.replace(/^\//, ""));
    try {
      initialBytes += statSync(path).size;
    } catch {
      // a preload that is not a built file (an external URL) is not part of the budget
    }
  }
  const initialKb = Math.round(initialBytes / 1024);
  record("initial JS+CSS", `${initialKb}KB`, `${Math.round(BUDGETS.initialJsBytes / 1024)}KB`, "", initialBytes <= BUDGETS.initialJsBytes);

  // 6 — the worker is a single module entry: a stray chunk in the preload list is how a bundle
  //     regression usually starts.
  const assetCount = readdirSync(join("dist-web", "assets")).filter((name) => name.endsWith(".js")).length;
  console.log(`info  dist-web/assets/*.js — ${assetCount} files`);
} finally {
  await server.stop();
}

const failed = results.filter((result) => !result.ok);
console.log(`\nperf gate: ${results.length - failed.length}/${results.length} PASS (corpus ${PERF_CORPUS} notes)`);
if (failed.length > 0) {
  console.error(`Failed: ${failed.map((result) => `${result.name} ${result.value}${result.unit} > ${result.budget}${result.unit}`).join(" · ")}`);
  process.exit(1);
}
