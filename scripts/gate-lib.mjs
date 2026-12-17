/**
 * The shared harness behind `npm run e2e`, `npm run perf:gate` and `npm run inp:gate`.
 *
 * Each of those runs against a *real* server process on a throwaway SQLite file, because the
 * gates are about behaviour (a 304 with an empty body, an INP under a CPU throttle), not about a
 * unit. Nothing here touches the workspace's own `braidlog.db`.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The corpus size the perf gate measures with (the gate's own 750-note flow). */
export const PERF_CORPUS = Number(process.env.PERF_CORPUS ?? 200);

export const ADMIN_TOKEN = "e2e-admin-token";

/** Start `dist/node.js` on a free port with a fresh database and return a handle. */
export async function startServer({ seed = 0 } = {}) {
  if (!existsSync("dist/node.js")) {
    throw new Error("dist/node.js is missing — run `npm run build:server` first");
  }
  const dir = mkdtempSync(join(tmpdir(), "braidlog-gate-"));
  const port = 19000 + Math.floor(Math.random() * 900);
  const child = spawn(process.execPath, ["dist/node.js"], {
    env: {
      ...process.env,
      PORT: String(port),
      SQLITE_PATH: join(dir, "gate.db"),
      DATA_DIR: join(dir, "data"),
      BOOTSTRAP_TOKEN: ADMIN_TOKEN,
      HUMAN_ACTORS: "owner,podobong",
      // A tiny budget would stop the gate's own bookkeeping writes; the breaker is tested in the
      // suite, not here.
      D1_DAILY_WRITE_BUDGET: "1000000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs = [];
  child.stdout.on("data", (chunk) => logs.push(String(chunk)));
  child.stderr.on("data", (chunk) => logs.push(String(chunk)));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      const res = await fetch(`${base}/api/v1/health`);
      if (res.ok) break;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error(`server did not start:\n${logs.join("")}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const api = (path, init = {}) =>
    fetch(`${base}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
    });
  if (seed > 0) await seedNotes(api, seed);
  return {
    base,
    api,
    logs,
    async stop() {
      child.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 200));
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // best effort
      }
    },
  };
}

/** Create `count` notes through the public ingest path, spread over folders and tags. */
export async function seedNotes(api, count) {
  const folders = ["work", "work/agents", "research", "notes", ""];
  const started = Date.now();
  for (let i = 0; i < count; i += 1) {
    const folder = folders[i % folders.length];
    const res = await api(`/api/v1/ingest?folder=${encodeURIComponent(folder)}`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: `# 노트 ${i} — ${["에이전트", "토크노믹스", "그래프", "배포"][i % 4]}\n\n#tag${i % 12} #corpus\n\n본문 ${i}. [[노트 ${(i + 1) % count}]] 참조.\n\n- 항목 하나\n- 항목 둘\n`,
    });
    if (!res.ok) throw new Error(`seed failed at ${i}: ${res.status} ${await res.text()}`);
  }
  return { count, ms: Date.now() - started };
}

/** The surprising-but-true baseline the perf gate compares to. */
export const BUDGETS = {
  queryP95Ms: Number(process.env.BUDGET_QUERY_P95_MS ?? 400),
  writeP95Ms: Number(process.env.BUDGET_WRITE_P95_MS ?? 800),
  firstHtmlMs: Number(process.env.BUDGET_FIRST_HTML_MS ?? 1200),
  initialJsBytes: Number(process.env.BUDGET_INITIAL_JS_BYTES ?? 620_000),
  inpP95Ms: Number(process.env.BUDGET_INP_P95_MS ?? 200),
};
