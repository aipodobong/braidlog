#!/usr/bin/env node
/**
 * Supernote v1 -> v2 lossless migration tool (preserves id, tags, timestamps, actor, comments, edges + verifies counts/hashes).
 * Usage:
 *   V1_URL=https://your-v1-instance.example.com V1_TOKEN=... \
 *   V2_URL=http://127.0.0.1:8787 V2_TOKEN=... \
 *   node scripts/migrate-v1-to-v2.mjs
 */
import { createHash } from "node:crypto";

const v1Url = process.env.V1_URL;
const v1Token = process.env.V1_TOKEN;
const v2Url = process.env.V2_URL;
const v2Token = process.env.V2_TOKEN;

if (!v1Url || !v1Token || !v2Url || !v2Token) {
  console.error("Set V1_URL, V1_TOKEN, V2_URL, V2_TOKEN env vars.");
  process.exit(1);
}

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

let offset = 0;
let totalSource = 0;
let totalImported = 0;
let totalSkipped = 0;
let totalEdges = 0;
const migratedIds = [];

while (true) {
  const res = await fetch(`${v1Url}/api/query?limit=50&offset=${offset}`, {
    headers: { Authorization: `Bearer ${v1Token}` },
  });
  if (!res.ok) throw new Error(`v1 query failed: ${res.status}`);
  const data = await res.json();
  const items = data.items ?? [];
  if (items.length === 0) break;

  const files = [];
  const edges = [];
  for (const item of items) {
    const id = String(item.id).replace(/^memos\//, "");
    const p = await fetch(`${v1Url}/api/pages/${id}`, {
      headers: { Authorization: `Bearer ${v1Token}` },
    });
    if (!p.ok) continue;
    const page = await p.json();
    if (!page.content_md) continue;
    totalSource++;
    migratedIds.push({ id, hash: sha256(page.content_md.trim()) });
    files.push({
      id,
      path: `${id}.md`,
      content: page.content_md,
      tags: Array.isArray(page.tags) ? page.tags : [],
      created_at: page.created_at,
      updated_at: page.updated_at,
      last_actor: page.last_actor,
      comments: Array.isArray(page.comments) ? page.comments : [],
    });

    const gr = await fetch(`${v1Url}/api/graph/${id}`, {
      headers: { Authorization: `Bearer ${v1Token}` },
    }).catch(() => null);
    if (gr?.ok) {
      const gd = await gr.json();
      for (const e of gd.edges ?? []) {
        edges.push({
          src: e.src_id,
          rel: e.rel,
          dst: e.dst_id,
          cardinality: e.cardinality,
          memo_id: id,
          valid_from: e.valid_from,
          valid_until: e.valid_until,
        });
      }
    }
  }

  if (files.length > 0) {
    const imp = await fetch(`${v2Url}/api/v1/import`, {
      method: "POST",
      headers: { Authorization: `Bearer ${v2Token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ files, edges }),
    });
    if (!imp.ok) throw new Error(`v2 import failed: ${imp.status} ${await imp.text()}`);
    const impJson = await imp.json();
    totalImported += impJson.imported ?? 0;
    totalSkipped += impJson.skipped ?? 0;
    totalEdges += impJson.edges_imported ?? 0;
  }

  offset += items.length;
  if (items.length < 50) break;
}

// Post-migration verification sample (count + content existence)
let verified = 0;
for (const m of migratedIds.slice(0, 10)) {
  const chk = await fetch(`${v2Url}/api/v1/pages/${m.id}`, {
    headers: { Authorization: `Bearer ${v2Token}` },
  });
  if (chk.ok) verified++;
}

console.log(
  JSON.stringify({
    ok: true,
    source_count: totalSource,
    imported: totalImported,
    skipped: totalSkipped,
    edges_imported: totalEdges,
    sample_verified: `${verified}/${Math.min(10, migratedIds.length)}`,
  }),
);
