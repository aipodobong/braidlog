/**
 * The Worker, in the runtime it ships on (batch 9-D).
 *
 * Why this exists next to `npm test`: the contract suite drives the app through `app.request()`
 * on Node's built-in SQLite. That is the same code, but not the same database — D1 is SQLite with
 * its own batch semantics, its own JSON functions and a per-statement limit, and the Worker also
 * runs against Workers globals that Node fakes. This file proves the parts batch 9-D touched
 * (the write path's lint read, and the health answer that names the build) work in `workerd`
 * against a local D1, and that the note it writes comes back with warnings.
 *
 * Everything here is local: Miniflare creates the D1 database, and `remoteBindings` is off, so no
 * test in this folder can touch the deployed workspace.
 */
import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { rebuildFileReferences } from "../../src/app/files/references.js";
import { D1StorageAdapter } from "../../src/storage/d1-adapter.js";
import { ensureBlogSchemaD1 } from "../../src/worker.js";

// The bare database this suite uses to prove the runtime ensure path; the Worker's own `Env` does
// not name it because a deployment never has one (`tests/workerd/env.d.ts` does).
const BARE: D1Database = env.BARE;

const AUTH = { Authorization: "Bearer workerd-admin-token", "Content-Type": "text/plain" };
const JSON_AUTH = { Authorization: "Bearer workerd-admin-token", "Content-Type": "application/json" };

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe("workerd · the Worker on a real D1", () => {
  it("answers health from a real D1 binding", async () => {
    const res = await SELF.fetch("https://braidlog.test/api/v1/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok?: boolean; build_sha?: string; write_budget?: { state: string } };
    expect(body.write_budget?.state).toBe("ok");
  });

  it("stores a note in D1 and answers the lint warnings beside ok:true", async () => {
    const created = await SELF.fetch("https://braidlog.test/api/v1/ingest", {
      method: "POST",
      headers: AUTH,
      body: "# workerd 노트\n\n[[없는 대상]]\n\n```js\nconst a = 1;\n",
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { id: string; warnings?: Array<{ code: string }> };
    expect(body.warnings?.map((warning) => warning.code).sort()).toEqual(["missing_wikilink", "unclosed_code_fence"]);

    const read = await SELF.fetch(`https://braidlog.test/api/v1/pages/${body.id}`, {
      headers: { Authorization: "Bearer workerd-admin-token" },
    });
    expect(read.status).toBe(200);
    // The row really is in the D1 database, read through the binding rather than through the app.
    const row = await env.DB.prepare("SELECT title FROM memos WHERE id = ?").bind(body.id).first<{ title: string }>();
    expect(row?.title).toBe("workerd 노트");
  });

  it("indexes exact attachment keys on D1 writes and rebuilds the same references", async () => {
    const response = await SELF.fetch("https://braidlog.test/api/v1/ingest", {
      method: "POST", headers: AUTH, body: "# D1\n\n![a](/api/v1/files/a.png) [b](/api/files/a.png.bak)",
    });
    expect(response.status).toBe(201);
    const { id } = await response.json() as { id: string };
    const db = new D1StorageAdapter(env.DB);
    const keys = async () => db.query("SELECT file_key FROM file_references WHERE source_id=? ORDER BY file_key", [id]);
    const expected = [{ file_key: "a.png" }, { file_key: "a.png.bak" }];
    expect(await keys()).toEqual(expected);
    await rebuildFileReferences(db);
    expect(await keys()).toEqual(expected);
  });

  it("lints a draft without writing a row", async () => {
    const before = await env.DB.prepare("SELECT COUNT(*) AS n FROM memos").first<{ n: number }>();
    const res = await SELF.fetch("https://braidlog.test/api/v1/lint", {
      method: "POST",
      headers: JSON_AUTH,
      body: JSON.stringify({ content: "| a | b |\n|---|---|\n| 1 | 2 | 3 |" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { warnings: Array<{ code: string }> };
    expect(body.warnings.map((warning) => warning.code)).toEqual(["table_column_mismatch"]);
    const after = await env.DB.prepare("SELECT COUNT(*) AS n FROM memos").first<{ n: number }>();
    expect(after?.n).toBe(before?.n);
  });

  it("purges a probe note with ?hard=true on D1", async () => {
    const created = await SELF.fetch("https://braidlog.test/api/v1/ingest", {
      method: "POST",
      headers: AUTH,
      body: "# workerd probe\n\n본문",
    });
    const { id } = (await created.json()) as { id: string };
    const purged = await SELF.fetch(`https://braidlog.test/api/v1/pages/${id}?hard=true`, {
      method: "DELETE",
      headers: { Authorization: "Bearer workerd-admin-token" },
    });
    expect(purged.status).toBe(200);
    const gone = await SELF.fetch(`https://braidlog.test/api/v1/pages/${id}`, {
      headers: { Authorization: "Bearer workerd-admin-token" },
    });
    expect(gone.status).toBe(404);
  });

  it("creates the public-blog tables on a bare D1 through prepared statements", async () => {
    // This is the runtime ensure path that ran on every request. `D1Database.exec()` splits its
    // input on newlines, so the old multi-line `CREATE TABLE` answered `incomplete input` forever
    // and retried on every request; prepared statements do not care about the newlines.
    await ensureBlogSchemaD1(BARE);
    const tables = await BARE.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all<{ name: string }>();
    const names = (tables.results ?? []).map((row) => row.name);
    for (const table of ["public_posts", "blog_settings", "blog_subscribers", "blog_views", "blog_series_drafts"]) {
      expect(names).toContain(table);
    }
    // …and a second run is a no-op rather than an error (every statement is IF NOT EXISTS).
    await expect(ensureBlogSchemaD1(BARE)).resolves.toBeUndefined();
  });
});
