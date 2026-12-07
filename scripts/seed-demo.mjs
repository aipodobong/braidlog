#!/usr/bin/env node
/**
 * Seed public read-only demo notes (zero personal data).
 *
 * Default demo notes are short generic fixtures; `seed-showcase.md` is the long
 * capability tour that exercises wikilinks, L1 headings, tables and code blocks.
 *
 * Usage:
 *   V2_URL=http://127.0.0.1:8787 V2_TOKEN=dev-token-change-me node scripts/seed-demo.mjs
 */
import { readFileSync } from "node:fs";

const url = process.env.V2_URL ?? "http://127.0.0.1:8787";
const token = process.env.V2_TOKEN ?? "dev-token-change-me";

const DEMO_NOTES = [
  "# Team of Agents — Architecture Overview\n\nA team of AI agents shares one SQLite knowledge hub with scoped tokens and byte-level telemetry. See [[Tokenomics Benchmark]].",
  "# Tokenomics Benchmark\n\n- Supernote v2 search (`npm run bench`, 10-note fixture): **1,293 B (3 notes)** / **4,143 B (10 notes)**\n- Layered reads (10 notes): L0 summary **3,441 B** / L1 outline **2,972 B** / Full **6,243 B**",
  "# Temporal Knowledge Graph\n\nSingle-cardinality facts (`price`, `status`) automatically supersede prior values via `superseded_by` while preserving `as_of` history.",
];

const showcase = readFileSync(new URL("./seed-showcase.md", import.meta.url), "utf8");
const notes = [...DEMO_NOTES, showcase];

for (const content of notes) {
  const res = await fetch(`${url}/api/v1/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  const text = await res.text();
  console.log("seed:", res.status, text);
  if (!res.ok) process.exitCode = 1;
}
