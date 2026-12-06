#!/usr/bin/env node
/**
 * Seed public read-only demo notes (zero personal data).
 * Usage: V2_URL=http://127.0.0.1:8787 V2_TOKEN=dev-token-change-me node scripts/seed-demo.mjs
 */
const url = process.env.V2_URL ?? "http://127.0.0.1:8787";
const token = process.env.V2_TOKEN ?? "dev-token-change-me";

const DEMO_NOTES = [
  "# Team of Agents — Architecture Overview\n\nSix AI agents share one SQLite knowledge hub with scoped tokens and byte-level telemetry. See [[Tokenomics Benchmark]].",
  "# Tokenomics Benchmark\n\n- Supernote v2 search: **0.6–1.8 KB**\n- Notion API search: **~29.9 KB**\n- Result: **15x–50x fewer tokens** per agent turn.",
  "# Temporal Knowledge Graph\n\nSingle-cardinality facts (`price`, `status`) automatically supersede prior values via `superseded_by` while preserving `as_of` history.",
];

for (const content of DEMO_NOTES) {
  const res = await fetch(`${url}/api/v1/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Agent-Id": "demo-seed" },
    body: JSON.stringify({ content }),
  });
  console.log("seed:", res.status, await res.text());
}
