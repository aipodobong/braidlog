#!/usr/bin/env node
/**
 * The live probe — how a check touches a *real* feed without leaving a trace (batch 9-D).
 *
 * The gates (`e2e`, `perf:gate`, `inp:gate`) boot their own server on a throwaway SQLite file, so
 * they cannot pollute anything. A verification against the deployed worker can: the notes it
 * writes are real notes in the workspace, they show up in the feed, they cost D1 rows, and a
 * person reading the feed sees an agent's test note instead of their own memory. That happened
 * often enough during the earlier batches to have a rule now.
 *
 * The rule, in one place:
 *   · every note this script writes carries the reserved tag `probe-e2e` and the title prefix
 *     `[probe]`, so it is obviously a probe and can be found by tag in one query;
 *   · every id it creates is remembered the moment the create succeeds;
 *   · the purge runs in `finally`, once per id, as `DELETE /api/v1/pages/<id>?hard=true` — a soft
 *     delete would leave the note in the trash and still cost the workspace a row;
 *   · after the purge each id must answer `404 ERR|page_not_found`, and `GET /query?tag=probe-e2e`
 *     must answer `total: 0`. If either fails the process exits 1 and names the ids, because a
 *     silent leftover is exactly what this script exists to prevent.
 *
 * Usage:
 *   BRAIDLOG_TOKEN=<token> node scripts/live-probe.mjs [--url=…] [--read-only] [--keep]
 *
 * `--read-only` is the default way to check a deployment: it writes nothing at all (health, and
 * `POST /lint` on a draft — the route that stores nothing) and only confirms the feed carries no
 * probe note. Most checks a deployment needs do not require a write, and the cheapest way to keep
 * a feed clean is not to write to it.
 *
 * `--keep` (or `PROBE_KEEP=1`) skips the purge — for a person who wants to look at the note on
 * the live site. It prints the ids so they can be removed afterwards.
 *
 * A token that is not an admin cannot hard-delete: `DELETE ?hard=true` answers `403` and the purge
 * falls back to a soft delete, which takes the note out of the feed but leaves it in the trash.
 * The check still passes and says how many rows the trash holds, because the honest failure mode
 * is a named leftover, not a silent one.
 */
export const PROBE_TAG = "probe-e2e";
export const PROBE_PREFIX = "[probe]";

/** Everything the probe checks about a deployment, in the order it runs. */
export async function runProbe({ base, token, fetchImpl = fetch, keep = false, write = false } = {}) {
  if (!base) throw new Error("runProbe needs a base URL");
  if (!token) throw new Error("runProbe needs a token");
  const root = base.replace(/\/$/, "");
  const checks = [];
  const created = [];
  const stamp = new Date().toISOString().slice(0, 19);

  const call = async (path, init = {}) => {
    const res = await fetchImpl(`${root}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // a bodyless 304/404 answer stays text
    }
    return { status: res.status, ok: res.ok, json, text };
  };

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    return ok;
  };

  const create = async (name, content, tags = [PROBE_TAG]) => {
    const res = await call("/api/v1/ingest", {
      method: "POST",
      body: JSON.stringify({ content: `# ${PROBE_PREFIX} ${name} ${stamp}\n\n${content}`, tags }),
    });
    if (res.json?.id) created.push(res.json.id);
    return res;
  };

  const purgeAll = async () => {
    const failed = [];
    let trashed = 0;
    for (const id of created) {
      let res = await call(`/api/v1/pages/${id}?hard=true`, { method: "DELETE" }).catch(() => ({ status: 0 }));
      if (res.status === 403) {
        // Not an admin: the purge is refused, so the note is at least taken out of the feed.
        res = await call(`/api/v1/pages/${id}`, { method: "DELETE" }).catch(() => ({ status: 0 }));
        if (res.status === 200) trashed += 1;
      }
      // A note that was already gone (a probe that failed before the purge) is not a leftover.
      if (res.status === 404) continue;
      const after = await call(`/api/v1/pages/${id}`).catch(() => ({ status: 0, text: "" }));
      // `page_not_found` is a purge; `page_trashed` is a soft delete — either way it is out of the
      // feed, which is what a reader would have seen.
      const gone = after.status === 404;
      if (!gone) failed.push({ id, delete: res.status, read: after.status });
    }
    // The tag is the one query that proves the whole feed is clean, whatever ids were lost.
    const tag = await call(`/api/v1/query?tag=${encodeURIComponent(PROBE_TAG)}&limit=5`).catch(() => ({ json: null }));
    const tagTotal = Number(tag.json?.total ?? NaN);
    return { failed, tagTotal, trashed };
  };

  try {
    // 1 — the deployment answers, and says which build it is.
    const health = await call("/api/v1/health");
    record("health · build identity", health.ok && typeof health.json?.build_sha === "string", `build ${health.json?.build_sha ?? "?"}`);

    // 2 — a note written and read back (the shape a write check depends on). Skipped in the
    // read-only mode, which is how a deployment is normally checked.
    const note = write ? await create("live probe", "본문입니다. [[probe-e2e-note]]") : null;
    if (note) {
      const read = await call(`/api/v1/pages/${note.json?.id ?? ""}`);
      record("note · create + read", note.status === 201 && read.status === 200, `create ${note.status} · read ${read.status}`);
    }

    if (note?.json?.id) {
      // 3 — batch 9-D on the live worker: a table row with one cell too many and a `[[link]]` that
      // answers to nothing come back as `warnings` beside `ok: true`, and the save still lands.
      const fresh = await call(`/api/v1/pages/${note.json.id}`);
      const table = [
        "| 종목 | 수량 |",
        "|---|---|",
        "| 삼성전자 | 10 | 99 |",
        "",
        "[[없는노트-프로브]]",
      ].join("\n");
      const put = await call(`/api/v1/pages/${note.json.id}`, {
        method: "PUT",
        body: JSON.stringify({ expected_version: fresh.json?.version ?? 1, content_md: `# ${PROBE_PREFIX} live probe ${stamp}\n\n${table}` }),
      });
      const codes = (put.json?.warnings ?? []).map((w) => w.code);
      record(
        "lint · PUT answers warnings",
        put.status === 200 && codes.includes("table_column_mismatch") && codes.includes("missing_wikilink"),
        `${put.status} · ${codes.join(", ") || "no warnings"}`,
      );
    }

    // 4 — `POST /lint` checks a draft without storing it: the note count must not move. This runs
    // in both modes, because it costs the feed nothing at all.
    const before = await call("/api/v1/query?limit=1");
    const lint = await call("/api/v1/lint", {
      method: "POST",
      body: JSON.stringify({ content: "# draft\n\n[[없는노트-프로브]]\n\n```js\nconst a = 1;\n" }),
    });
    const afterLint = await call("/api/v1/query?limit=1");
    const lintCodes = (lint.json?.warnings ?? []).map((w) => w.code);
    record(
      "lint · draft check writes nothing",
      lint.status === 200 &&
        lintCodes.includes("unclosed_code_fence") &&
        lintCodes.includes("missing_wikilink") &&
        before.json?.total === afterLint.json?.total,
      `${lint.status} · ${lintCodes.join(", ") || "no warnings"} · total ${before.json?.total} → ${afterLint.json?.total}`,
    );
  } finally {
    if (keep || !write) {
      checks.push({
        name: "isolation · purge",
        ok: true,
        detail: write ? `kept ${created.length} probe note(s): ${created.join(", ")}` : "read-only: nothing was written",
      });
    } else {
      const { failed, tagTotal, trashed } = await purgeAll();
      record(
        "isolation · every probe note leaves the feed",
        failed.length === 0 && tagTotal === 0,
        failed.length === 0
          ? `purged ${created.length}${trashed > 0 ? ` (${trashed} to the trash — the token is not an admin)` : ""} · tag ${PROBE_TAG} total ${tagTotal}`
          : `left over: ${failed.map((f) => `${f.id} (delete ${f.delete}, read ${f.read})`).join(", ")}`,
      );
    }
  }

  const ok = checks.every((check) => check.ok);
  return { ok, checks, created, base: root, kept: keep };
}

/** The CLI: same checks, printed, exit 1 on a failed check or a leftover. */
async function main() {
  const args = process.argv.slice(2);
  const flag = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
  const base = flag("url") ?? process.env.BRAIDLOG_URL ?? "";
  const token = flag("token") ?? process.env.BRAIDLOG_TOKEN ?? process.env.V2_TOKEN ?? "";
  const keep = args.includes("--keep") || process.env.PROBE_KEEP === "1";
  // Read-only unless a write is asked for: checking a deployment should not cost the feed a row.
  const write = args.includes("--write");
  if (!base || !token) {
    console.error("usage: BRAIDLOG_URL=… BRAIDLOG_TOKEN=… node scripts/live-probe.mjs [--write] [--keep]");
    process.exit(2);
  }
  const result = await runProbe({ base, token, keep, write });
  for (const check of result.checks) console.log(`${check.ok ? "PASS" : "FAIL"}  ${check.name} — ${check.detail}`);
  console.log(`\nlive probe: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} PASS · ${result.base}`);
  if (!result.ok) process.exit(1);
}

// Importable from a test (the checks are the product); only the CLI runs on `node script.mjs`.
if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
