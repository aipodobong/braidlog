import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { serve } from "@hono/node-server";
import { createSupernoteApp } from "./app.js";
import { NodeSqliteAdapter } from "./storage/sqlite-adapter.js";

const dbPath = process.env.SQLITE_PATH ?? "./supernote-v2.db";
const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const storage = new NodeSqliteAdapter(dbPath, initSql);
try {
  const ftsSql = readFileSync(new URL("../migrations/0002_fts5.sql", import.meta.url), "utf8");
  storage.execRaw?.(ftsSql);
} catch {
  // FTS5 module may be absent in minimal SQLite builds; app falls back gracefully to instr()
}

let token = process.env.BOOTSTRAP_TOKEN?.trim();
if (!token) {
  token = `sn2_${randomBytes(18).toString("hex")}`;
  console.warn(`BOOTSTRAP_TOKEN not set; generated ephemeral admin token: ${token}`);
}

const app = createSupernoteApp({
  storage,
  bootstrapTokens: { [token]: { agentId: "owner-node", role: "admin" } },
  buildSha: process.env.BUILD_SHA ?? "node-local",
  readOnlyDemo: process.env.READ_ONLY_DEMO === "true",
});

const port = Number(process.env.PORT ?? 8787);
console.log(`Supernote v2 (Node SQLite) listening on http://127.0.0.1:${port}`);
serve({ fetch: app.fetch, port });
