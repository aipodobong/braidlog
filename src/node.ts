import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { createSupernoteApp } from "./app.js";
import { NodeSqliteAdapter } from "./storage/sqlite-adapter.js";

const dbPath = process.env.SQLITE_PATH ?? "./supernote-v2.db";
const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const storage = new NodeSqliteAdapter(dbPath, initSql);

const token = process.env.BOOTSTRAP_TOKEN ?? "dev-token-change-me";
const app = createSupernoteApp({
  storage,
  bootstrapTokens: { [token]: { agentId: "owner-node", role: "admin" } },
  buildSha: process.env.BUILD_SHA ?? "node-local",
  readOnlyDemo: process.env.READ_ONLY_DEMO === "true",
});

const port = Number(process.env.PORT ?? 8787);
console.log(`Supernote v2 (Node SQLite) listening on http://localhost:${port}`);
serve({ fetch: app.fetch, port });
