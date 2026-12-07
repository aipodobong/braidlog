#!/usr/bin/env node
/**
 * Seed / refresh the public read-only demo notes (zero personal data, English only).
 *
 * Default demo notes are short generic fixtures; `seed-showcase.md` is the long
 * capability tour that exercises wikilinks, L1 headings, tables and code blocks.
 *
 * The script is idempotent: a missing note is ingested, an existing note with
 * different content is updated in place with `PUT /api/v1/pages/:id`, so reruns
 * never duplicate demo notes and always refresh `[[wikilink]]` graph edges.
 *
 * Usage (needs a writable instance — temporarily deploy with READ_ONLY_DEMO:false
 * and a throwaway BOOTSTRAP_TOKEN, then redeploy locked and drop the token):
 *   V2_URL=http://127.0.0.1:8787 V2_TOKEN=dev-token-change-me node scripts/seed-demo.mjs
 */
import { readFileSync } from "node:fs";

const url = process.env.V2_URL ?? "http://127.0.0.1:8787";
const token = process.env.V2_TOKEN ?? "dev-token-change-me";

const DEMO_NOTES = [
  "# Team of Agents — Architecture Overview\n\nA team of AI agents braids its work into one SQLite knowledge hub with scoped tokens and byte-level telemetry. See [[Tokenomics Benchmark]].",
  "# Tokenomics Benchmark\n\n- Braidlog search (`npm run bench`, 10-note fixture): **1,293 B (3 notes)** / **4,143 B (10 notes)**\n- Layered reads (10 notes): L0 summary **3,441 B** / L1 outline **2,972 B** / Full **6,243 B**\n- Incremental diff (`?since_version=<N>`): changed blocks only, instead of re-downloading the body.",
  "# Temporal Knowledge Graph\n\nSingle-cardinality facts (`price`, `status`) automatically supersede prior values via `superseded_by` while preserving `as_of` history. Wikilink mentions in any note auto-sync graph edges, so neighbors appear without a manual sync call.",
];

/** Old showcase titles → the new Braidlog title, so a rename updates the same memo instead of duplicating it. */
const LEGACY_TITLES = new Map([["Braidlog — Capability Showcase", ["Supernote v2 — Capability Showcase"]]]);

const showcase = readFileSync(new URL("./seed-showcase.md", import.meta.url), "utf8");
const notes = [...DEMO_NOTES, showcase];

const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

/** Mirror of extractTitle(): first non-empty line, heading markers stripped, 120 chars. */
function titleOf(markdown) {
  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed.replace(/^#{1,6}\s+/, "").slice(0, 120);
  }
  return "Untitled";
}

async function api(path, opts = {}) {
  const res = await fetch(`${url}${path}`, { headers, ...opts });
  const text = await res.text();
  if (!res.ok) {
    console.error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
    process.exitCode = 1;
    return null;
  }
  return text;
}

const listText = await api("/api/v1/query?limit=50");
const listed = listText ? JSON.parse(listText) : { items: [] };
const existing = new Map((listed.items ?? []).map((item) => [item.title, item]));

for (const content of notes) {
  const title = titleOf(content);
  const legacyTitles = LEGACY_TITLES.get(title) ?? [];
  const found = existing.get(title) ?? legacyTitles.map((legacy) => existing.get(legacy)).find(Boolean);
  if (!found) {
    const created = await api("/api/v1/ingest", { method: "POST", body: JSON.stringify({ content }) });
    console.log("ingest:", title, created);
    continue;
  }
  const pageText = await api(`/api/v1/pages/${encodeURIComponent(found.id)}?include=content_md`);
  if (!pageText) continue;
  const page = JSON.parse(pageText);
  if ((page.content_md ?? "").trim() === content.trim()) {
    console.log("unchanged:", title, `v${page.version}`);
    continue;
  }
  const updated = await api(`/api/v1/pages/${encodeURIComponent(found.id)}`, {
    method: "PUT",
    body: JSON.stringify({ expected_version: page.version, content_md: content }),
  });
  console.log("update:", title, updated);
}

// If a renamed memo now exists under both titles, remove the stale legacy one so only one showcase remains.
for (const [title, legacyTitles] of LEGACY_TITLES) {
  for (const legacy of legacyTitles) {
    const stale = existing.get(legacy);
    const fresh = existing.get(title);
    if (stale && fresh && stale.id !== fresh.id) {
      const removed = await api(`/api/v1/pages/${encodeURIComponent(stale.id)}?hard=true`, { method: "DELETE" });
      console.log("delete-legacy:", legacy, stale.id, removed);
    }
  }
}
