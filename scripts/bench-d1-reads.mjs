#!/usr/bin/env node
// Node 22.15+ with the repository's TypeScript compiler, no dist build required.
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import ts from "typescript";

const src = new URL("../src/", import.meta.url).href;
registerHooks({
  resolve(path, context, next) {
    if (context.parentURL?.startsWith(src) && path.startsWith(".") && path.endsWith(".js")) {
      return next(path.slice(0, -3) + ".ts", context);
    }
    return next(path, context);
  },
  load(url, context, next) {
    if (!url.startsWith(src) || !url.endsWith(".ts")) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    });
    return { format: "module", shortCircuit: true, source: outputText };
  },
});
const { createBraidlogApp } = await import("../src/app.ts");
const { NodeSqliteAdapter } = await import("../src/storage/sqlite-adapter.ts");
const { fileAccess } = await import("../src/app/files/access.ts");
const { ensureFileReferences } = await import("../src/app/files/references.ts");

// Count returned SQL rows and UTF-8 JSON bytes at the adapter boundary.
// SQLite does not expose D1 rows_read (notably COUNT(*) returns a single row).
let stats;
function count(rows) {
  if (!stats) return;
  for (const row of rows) {
    stats.rows++;
    stats.bytes += Buffer.byteLength(JSON.stringify(row));
    stats.body ||= Object.hasOwn(row, "content");
  }
}
class Measured extends NodeSqliteAdapter {
  async first(...args) {
    const row = await super.first(...args);
    if (row) count([row]);
    return row;
  }
  async query(...args) {
    const rows = await super.query(...args);
    count(rows);
    return rows;
  }
  async batch(...args) {
    const results = await super.batch(...args);
    for (const result of results) if (Array.isArray(result)) count(result);
    return results;
  }
}
const storage = new Measured(":memory:", readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
await ensureFileReferences(storage);
const credential = randomUUID();
const app = createBraidlogApp({ storage, bootstrapTokens: { [credential]: { agentId: "bench", role: "write" } } });
async function get(path) {
  const res = await app.request("/api/v1" + path, { headers: { Authorization: "Bearer " + credential } });
  if (!res.ok) throw Error(path + " HTTP " + res.status);
  await res.arrayBuffer();
}

const insert = storage.db.prepare(`INSERT INTO memos
  (id,title,content,summary_l0,headings_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`);
const body = "\n\n프로젝트 회의에서 정리한 한글 메모입니다. 다음 작업과 진행 상황을 확인합니다. 🌱".repeat(28);
if (!/[가-힣]/.test(body) || Buffer.byteLength(body) < 2048 || Buffer.byteLength(body) > 3900) {
  throw Error("Expected 2-4 KiB of Korean text");
}
const report = [];
let total = 0;
for (const size of [1000, 10000, 100000]) {
  storage.execRaw("BEGIN");
  let id;
  while (total < size) {
    const n = ++total;
    id = randomUUID();
    const title = "회의 기록 " + n;
    const at = new Date(1700000000000 + n * 1000).toISOString();
    const link = n % 20 ? "" : "\n![사진](/api/v1/files/" + n + ".png)";
    insert.run(id, title, "# " + title + body + link, body.slice(0, 100),
      JSON.stringify([{ level: 1, text: title, block_id: "b0" }]), at, at);
  }
  storage.execRaw("COMMIT");
  async function measure(name, runs, task) {
    stats = { rows: 0, bytes: 0, body: false };
    const start = performance.now();
    for (let i = 0; i < runs; i++) await task();
    const ms = (performance.now() - start) / runs;
    report.push({ size, name, runs, rows: stats.rows / runs, bytes: Math.round(stats.bytes / runs),
      content: stats.body, ms: +ms.toFixed(3) });
    stats = undefined;
  }
  for (const mode of ["status", "outline", "full"]) {
    const read = () => get("/pages/" + id + "?view=" + mode);
    await read();
    await measure(mode, 50, read);
  }
  await measure("query", 1, () => get("/query?limit=15"));
  await measure("file-0", 1, () => fileAccess(storage, "none.png"));
  await measure("file-1", 1, () => fileAccess(storage, size + ".png"));
}
console.table(report);
storage.close();
