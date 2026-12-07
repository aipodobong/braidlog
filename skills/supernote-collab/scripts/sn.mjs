#!/usr/bin/env node
/**
 * Zero-dependency Supernote v2 CLI helper for AI agents (Node 22+).
 * Usage:
 *   SUPERNOTE_URL=https://supernote-v2-demo.aipodobong.workers.dev \
 *   SUPERNOTE_TOKEN=demo-public-readonly \
 *   node skills/supernote-collab/scripts/sn.mjs <health|query|read|ingest|stats> [args...]
 */
import fs from "node:fs";

const base = (process.env.SUPERNOTE_URL || "https://supernote-v2-demo.aipodobong.workers.dev").replace(/\/+$/, "");
const token = process.env.SUPERNOTE_TOKEN || "demo-public-readonly";
const [cmd, ...args] = process.argv.slice(2);

async function req(path, opts = {}) {
  const headers = { Authorization: `Bearer ${token}`, ...(opts.headers || {}) };
  const res = await fetch(`${base}${path}`, { ...opts, headers });
  const text = await res.text();
  if (!res.ok || text.trimStart().startsWith("ERR|")) {
    console.error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
    process.exit(1);
  }
  return text;
}

if (!cmd || cmd === "health") {
  console.log(await req("/api/v1/health"));
} else if (cmd === "query") {
  const q = encodeURIComponent(args[0] || "");
  const offset = Number(args.find((a) => /^\d+$/.test(a)) || 0);
  const fmt = args.includes("--toon") ? "&format=toon" : "";
  console.log(await req(`/api/v1/query?q=${q}&limit=10&offset=${offset}${fmt}`));
} else if (cmd === "read") {
  const id = args[0];
  if (!id) {
    console.error("Usage: sn.mjs read <id> [summary|outline|full]");
    process.exit(2);
  }
  const view = args[1] || "outline";
  console.log(await req(`/api/v1/pages/${encodeURIComponent(id)}?view=${encodeURIComponent(view)}`));
} else if (cmd === "ingest") {
  const file = args[0];
  if (!file) {
    console.error("Usage: sn.mjs ingest <markdown-file>");
    process.exit(2);
  }
  const content = fs.readFileSync(file, "utf8");
  console.log(
    await req("/api/v1/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    }),
  );
} else if (cmd === "stats") {
  console.log(await req("/api/v1/agent/stats"));
} else {
  console.error("Commands: health | query <q> [offset] | read <id> [summary|outline|full] | ingest <file> | stats");
  process.exit(2);
}
