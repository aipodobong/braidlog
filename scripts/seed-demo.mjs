#!/usr/bin/env node
/**
 * Seed public read-only demo notes (zero personal data).
 * Usage: V2_URL=http://127.0.0.1:8787 V2_TOKEN=dev-token-change-me node scripts/seed-demo.mjs
 */
const url = process.env.V2_URL ?? "http://127.0.0.1:8787";
const token = process.env.V2_TOKEN ?? "dev-token-change-me";

const DEMO_NOTES = [
  "# Team of Agents — Architecture Overview\n\nSix AI agents share one SQLite knowledge hub with scoped tokens and byte-level telemetry. See [[Tokenomics Benchmark]].",
  "# Tokenomics Benchmark\n\n- Supernote v2 search (`npm run bench`, 10-note fixture): **1,293 B (3 notes)** / **4,143 B (10 notes)**\n- Layered reads (10 notes): L0 summary **3,441 B** / L1 outline **2,972 B** / Full **6,243 B**\n- Prior Notion API search (10 notes): **~29.9 KB**",
  "# Temporal Knowledge Graph\n\nSingle-cardinality facts (`price`, `status`) automatically supersede prior values via `superseded_by` while preserving `as_of` history.",
];

for (const content of DEMO_NOTES) {
  const res = await fetch(`${url}/api/v1/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  console.log("seed:", res.status, await res.text());
}
