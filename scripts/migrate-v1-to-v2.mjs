#!/usr/bin/env node
/**
 * Supernote v1 -> v2 lossless migration tool (Step 3).
 * Usage:
 *   V1_URL=https://flaremo.aipodobong.workers.dev V1_TOKEN=... \
 *   V2_URL=http://127.0.0.1:8787 V2_TOKEN=... \
 *   node scripts/migrate-v1-to-v2.mjs
 */
const v1Url = process.env.V1_URL;
const v1Token = process.env.V1_TOKEN;
const v2Url = process.env.V2_URL;
const v2Token = process.env.V2_TOKEN;

if (!v1Url || !v1Token || !v2Url || !v2Token) {
  console.error("Set V1_URL, V1_TOKEN, V2_URL, V2_TOKEN env vars.");
  process.exit(1);
}

let offset = 0;
let totalMigrated = 0;
while (true) {
  const res = await fetch(`${v1Url}/api/query?limit=50&offset=${offset}`, {
    headers: { Authorization: `Bearer ${v1Token}` },
  });
  if (!res.ok) throw new Error(`v1 query failed: ${res.status}`);
  const data = await res.json();
  const items = data.items ?? [];
  if (items.length === 0) break;

  const files = [];
  for (const item of items) {
    const id = String(item.id).replace(/^memos\//, "");
    const p = await fetch(`${v1Url}/api/pages/${id}`, {
      headers: { Authorization: `Bearer ${v1Token}` },
    });
    if (!p.ok) continue;
    const page = await p.json();
    if (page.content_md) {
      files.push({ path: `${id}.md`, content: page.content_md });
    }
  }

  if (files.length > 0) {
    const imp = await fetch(`${v2Url}/api/v1/import`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${v2Token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ files }),
    });
    const impJson = await imp.json();
    totalMigrated += impJson.imported ?? 0;
  }

  offset += items.length;
  if (items.length < 50) break;
}

console.log(`Migration complete: ${totalMigrated} notes imported into Supernote v2.`);
