/**
 * Phase 6 · batch 9-D — the linter that rides along with a write, the table header a phone can
 * keep in sight, and the rule that keeps a check out of the real feed.
 *
 * The interesting halves:
 *   · the lint must be *right* about code: a fence, a `|` run or a `[[link]]` inside a code block
 *     is not a problem to report, and the notes in this workspace document Markdown constantly;
 *   · the lint must never refuse a write: every test here saves a note that would have been
 *     warned about and asserts it was saved;
 *   · the isolation rule is tested by running the probe for real against an in-process app — after
 *     it finishes, nothing it wrote may be left, and its own cleanup check must say so.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { countTableCells, lintMarkdown, wikilinkTargets } from "../src/lib/markdown-lint.js";
import { splitTableRow } from "../web/src/lib/markdown-inline.js";
import { PROBE_TAG, runProbe } from "../scripts/live-probe.mjs";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

const H_ADMIN = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
const H_WRITE = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };

function setup() {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createBraidlogApp({
    storage,
    bootstrapTokens: {
      "tok-admin": { agentId: "owner-admin", role: "admin" },
      "tok-write": { agentId: "rina-main", role: "write" },
      "tok-read": { agentId: "muse", role: "read" },
    },
  });
  return { app, storage };
}

async function ingest(app: ReturnType<typeof setup>["app"], body: string, headers = H_WRITE) {
  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers: { ...headers, "Content-Type": "text/plain" },
    body,
  });
  return { res, json: (await res.json().catch(() => ({}))) as { id: string; warnings?: Array<{ code: string; line: number; detail?: Record<string, unknown> }> } };
}

describe("9-D · the markdown lint reads the same tree a renderer does", () => {
  it("says nothing about a note that is fine", () => {
    const body = [
      "# 제목",
      "",
      "본문 with `[[인라인코드]]` and a [link](https://example.com).",
      "",
      "```js",
      "const table = '| a | b |';",
      "```",
      "",
      "| 종목 | 수량 |",
      "|---|---|",
      "| 삼성전자 | 10 |",
      "| 카카오 | 3 |",
    ].join("\n");
    const result = lintMarkdown(body);
    expect(result.warnings).toEqual([]);
    expect(result.counts.fences).toBe(1);
    expect(result.counts.tables).toBe(1);
  });

  it("reports a fence that never closes, and does not report the table it swallowed", () => {
    const body = ["# 제목", "", "```js", "const a = 1;", "", "| a | b |", "|---|---|", "| 1 | 2 | 3 |"].join("\n");
    const warnings = lintMarkdown(body).warnings;
    expect(warnings.map((warning) => warning.code)).toEqual(["unclosed_code_fence"]);
    expect(warnings[0].line).toBe(3);
    expect(warnings[0].detail).toEqual({ fence: "```" });
  });

  it("counts a closed fence as closed when the closer is longer or indented", () => {
    for (const body of ["```\nx\n`````\n", "~~~\nx\n  ~~~\n", "````md\n```\ninner\n```\n````\n"]) {
      expect(lintMarkdown(body).warnings).toEqual([]);
    }
  });

  it("reports a table row whose cell count disagrees with its header", () => {
    const body = ["# 표", "", "| 종목 | 수량 |", "|---|---|", "| 삼성전자 | 10 | 99 |", "| 카카오 |", "| 네이버 | 4 |"].join("\n");
    const warnings = lintMarkdown(body).warnings.filter((warning) => warning.code === "table_column_mismatch");
    expect(warnings.map((warning) => [warning.line, warning.detail])).toEqual([
      [5, { expected: 2, found: 3 }],
      [6, { expected: 2, found: 1 }],
    ]);
  });

  it("keeps escaped pipes and pipes inside a code span in the cell they belong to", () => {
    const fixtures = [
      "| a | b |",
      "| `a|b` | c |",
      "| a \\| b | c |",
      "| ``x`|`y`` | z |",
      "| [x](https://e.com/a|b) | c |",
    ];
    for (const row of fixtures) {
      // The renderer and the linter must agree, or a table that renders in 2 cells would be
      // warned about as 3 — the exact false positive that makes a warning worthless.
      expect(countTableCells(row)).toBe(row === "| a | b |" ? 2 : row === "| a \\| b | c |" ? 2 : row.includes("`a|b`") ? 2 : splitTableRow(row).length);
    }
    expect(countTableCells("| a | b |")).toBe(2);
    expect(splitTableRow("| a | b |").length).toBe(2);
  });

  it("finds [[links]] in text only, and knows the line each one sits on", () => {
    const body = ["# 제목", "", "```", "[[코드안]]", "```", "", "본문 `[[인라인]]` 그리고 [[진짜노트]]", "", "[[둘째]]"].join("\n");
    expect(wikilinkTargets(body).map((target) => [target.target, target.line])).toEqual([
      ["진짜노트", 7],
      ["둘째", 9],
    ]);
  });

  it("caps one kind of warning so a broken note cannot answer with a hundred lines", () => {
    const rows = Array.from({ length: 12 }, (_, i) => `| r${i} | 1 | 2 |`);
    const body = ["| a | b |", "|---|---|", ...rows].join("\n");
    const warnings = lintMarkdown(body).warnings;
    expect(warnings.length).toBe(5);
    expect(warnings.every((warning) => warning.code === "table_column_mismatch")).toBe(true);
  });
});

describe("9-D · a warning rides beside a successful write", () => {
  it("answers 201 with warnings for a body it would never refuse", async () => {
    const { app } = setup();
    const { res, json } = await ingest(app, "# 경고 노트\n\n```\n닫히지 않은 펜스\n");
    expect(res.status).toBe(201);
    expect(json.warnings?.map((warning) => warning.code)).toEqual(["unclosed_code_fence"]);
    // …and the note really is stored, warnings and all.
    const stored = await app.request(`/api/v1/pages/${json.id}`, { headers: { Authorization: "Bearer tok-write" } });
    expect(stored.status).toBe(200);
    expect(json).not.toHaveProperty("ok", false);
  });

  it("says nothing extra for a clean note, so the old response shape is what a client already knows", async () => {
    const { app } = setup();
    const { res, json } = await ingest(app, "# 깨끗한 노트\n\n본문입니다.");
    expect(res.status).toBe(201);
    expect(json).not.toHaveProperty("warnings");
  });

  it("resolves a [[link]] against the workspace and stops warning once its target exists", async () => {
    const { app } = setup();
    const first = await ingest(app, "# 출발점\n\n[[도착점]] 을 보세요.");
    expect(first.json.warnings?.map((warning) => warning.code)).toEqual(["missing_wikilink"]);
    expect(first.json.warnings?.[0].detail).toEqual({ target: "도착점" });

    const target = await ingest(app, "# 도착점\n\n본문입니다.");
    expect(target.json.warnings).toBeUndefined();

    // Re-saving the same body now that the target exists clears it.
    const put = await app.request(`/api/v1/pages/${first.json.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, content_md: "# 출발점\n\n[[도착점]] 을 보세요." }),
    });
    expect(put.status).toBe(200);
    expect((await put.json()) as Record<string, unknown>).not.toHaveProperty("warnings");
  });

  it("treats a trashed note as no target at all", async () => {
    const { app } = setup();
    const target = await ingest(app, "# 곧 지워질 노트\n\n본문");
    await app.request(`/api/v1/pages/${target.json.id}`, { method: "DELETE", headers: H_WRITE });
    const { json } = await ingest(app, "# 참조 노트\n\n[[곧 지워질 노트]]");
    expect(json.warnings?.[0].detail).toEqual({ target: "곧 지워질 노트" });
  });

  it("PUT answers warnings and the save still lands at the next version", async () => {
    const { app } = setup();
    const { json } = await ingest(app, "# 편집 대상\n\n본문");
    const put = await app.request(`/api/v1/pages/${json.id}`, {
      method: "PUT",
      headers: H_WRITE,
      body: JSON.stringify({ expected_version: 1, content_md: "# 편집 대상\n\n| a | b |\n|---|---|\n| 1 | 2 | 3 |" }),
    });
    expect(put.status).toBe(200);
    const saved = (await put.json()) as { version: number; warnings?: Array<{ code: string }> };
    expect(saved.version).toBe(2);
    expect(saved.warnings?.map((warning) => warning.code)).toEqual(["table_column_mismatch"]);
  });
});

describe("9-D · POST /lint checks a draft without storing it", () => {
  it("answers the warnings and writes nothing", async () => {
    const { app } = setup();
    const before = (await (await app.request("/api/v1/query?limit=1", { headers: H_ADMIN })).json()) as { total: number };
    const res = await app.request("/api/v1/lint", {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "# 초안\n\n[[없는 곳]]\n\n```\nx" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; warnings: Array<{ code: string }>; counts: { fences: number } };
    expect(body.warnings.map((warning) => warning.code).sort()).toEqual(["missing_wikilink", "unclosed_code_fence"]);
    expect(body.counts.fences).toBe(1);
    const after = (await (await app.request("/api/v1/query?limit=1", { headers: H_ADMIN })).json()) as { total: number };
    expect(after.total).toBe(before.total);
  });

  it("is a read: a read token may use it, and an empty draft is refused", async () => {
    const { app } = setup();
    const readToken = await app.request("/api/v1/lint", {
      method: "POST",
      headers: { Authorization: "Bearer tok-read", "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# 초안\n\n본문" }),
    });
    expect(readToken.status).toBe(200);
    const empty = await app.request("/api/v1/lint", { method: "POST", headers: H_WRITE, body: JSON.stringify({ content: "   " }) });
    expect(empty.status).toBe(400);
    const anonymous = await app.request("/api/v1/lint", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: "x" }) });
    expect(anonymous.status).toBe(401);
  });

  it("is named in the discovery files an agent reads", () => {
    expect(read("../src/app/routes/discovery.ts")).toContain("/api/v1/lint");
  });
});

describe("9-D · the table header stays in sight on a phone", () => {
  it("scrolls the table sideways only — the 70vh height cap was removed on 2026-12-18", () => {
    // Batch 10-D moved the table's markup into its own component (one boundary per column and row
    // is a drag handle), so the rule this note asked for is read across both files.
    const markdown =
      read("../web/src/lib/markdown.tsx") + read("../web/src/components/ResizableTable.tsx");
    // The cap made the box a second scroll container: a thumb inside a thumb, and the page
    // stopped moving while the pointer was over the table. The page scrolls the table now, so
    // the wrapper keeps only its sideways box (`overflow-x-auto`), and `.table-scroll`
    // (themes.css) keeps that bar 4px and turns the vertical axis off (2026-12-18).
    expect(markdown).toContain('className="my-1 overflow-x-auto table-scroll rounded-lg border"');
    expect(markdown).not.toContain("max-h-[70vh]");
    expect(markdown).not.toContain("sticky top-0");
    // A scrollable box is reachable by keyboard and has a name.
    expect(markdown).toContain('role="region"');
    expect(markdown).toContain("tableLabel");
    // And the cell rule the same note asked for: whole Korean words. (The first-column floor
    // that used to sit beside it was removed on 2026-12-18 — no column has a width pinned.)
    expect(markdown).toContain("[word-break:keep-all]");
    expect(markdown).not.toContain("min-w-[6.5rem]");
  });

  it("applies the same rule to a published post, which is read without the app", () => {
    const blog = read("../src/lib/public-blog.ts");
    expect(blog).toContain(".braidlog-table-wrap { margin: 1.5rem 0; overflow-x: auto; }");
    expect(blog).not.toContain("max-height: min(70vh, 40rem)");
    expect(blog).toContain("word-break: keep-all; overflow-wrap: break-word;");
  });

  it("does not grow the initial bundle to do it — the change is attributes, not a library", () => {
    const markdown = read("../web/src/lib/markdown.tsx");
    // No new import: the sticky header is a class and a style on the cells that already existed.
    expect(markdown).not.toContain("sticky-table");
    expect(markdown).not.toContain("@tanstack");
    const pkg = JSON.parse(read("../web/package.json")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies)).not.toContain("react-table");
  });
});

describe("9-D · a check never leaves a note behind", () => {
  it("writes nothing at all in its default mode", async () => {
    const { app, storage } = setup();
    const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input));
      return app.request(`${url.pathname}${url.search}`, init);
    }) as unknown as typeof fetch;

    const result = await runProbe({ base: "http://probe.test", token: "tok-admin", fetchImpl });
    expect(result.checks.every((check) => check.ok), JSON.stringify(result.checks, null, 2)).toBe(true);
    expect(result.created).toEqual([]);
    // The whole point of the default: a deployment checked this way has no new row to clean up.
    expect(await storage.query("SELECT id FROM memos")).toEqual([]);
    expect(result.checks.some((check) => check.detail.includes("read-only"))).toBe(true);
  });

  it("purges everything the live probe wrote, and says so", async () => {
    const { app, storage } = setup();
    // The probe talks HTTP; here it talks to the app itself, which is the same request path.
    const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input));
      return app.request(`${url.pathname}${url.search}`, init);
    }) as unknown as typeof fetch;

    const result = await runProbe({ base: "http://probe.test", token: "tok-admin", fetchImpl, write: true });
    expect(result.checks.every((check) => check.ok), JSON.stringify(result.checks, null, 2)).toBe(true);
    expect(result.created.length).toBeGreaterThan(0);
    // Nothing the probe created survives it…
    const remaining = await storage.query<{ id: string }>("SELECT id FROM memos");
    expect(remaining).toEqual([]);
    // …and the reserved tag finds nothing either.
    const tagged = (await (await app.request(`/api/v1/query?tag=${PROBE_TAG}`, { headers: H_ADMIN })).json()) as { total: number };
    expect(tagged.total).toBe(0);
  });

  it("still gets a non-admin's note out of the feed, and names the trash it left", async () => {
    const { app, storage } = setup();
    const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input));
      return app.request(`${url.pathname}${url.search}`, init);
    }) as unknown as typeof fetch;
    // `tok-write` cannot hard-delete (403): the purge falls back to a soft delete, which is why
    // the check says how many rows went to the trash instead of claiming a clean purge.
    const result = await runProbe({ base: "http://probe.test", token: "tok-write", fetchImpl, write: true });
    expect(result.checks.every((check) => check.ok), JSON.stringify(result.checks, null, 2)).toBe(true);
    const purge = result.checks.find((check) => check.name.startsWith("isolation"));
    expect(purge?.detail).toContain("to the trash");
    const live = await storage.query<{ id: string }>("SELECT id FROM memos WHERE status != 'trashed'");
    expect(live).toEqual([]);
  });

  it("purges with a hard delete: a soft delete would leave the note in the trash", () => {
    const probe = read("../scripts/live-probe.mjs");
    expect(probe).toContain("?hard=true");
    expect(probe).toContain("page_not_found");
    // The purge is in `finally`, so a failed check cannot skip it.
    expect(probe).toContain("} finally {");
    expect(probe).toContain(`export const PROBE_TAG = "${PROBE_TAG}"`);
    expect(probe).toContain("process.exit(1)");
  });

  it("keeps the gates off the real feed: they boot their own server on a throwaway database", () => {
    const gate = read("../scripts/gate-lib.mjs");
    expect(gate).toContain('mkdtempSync(join(tmpdir(), "braidlog-gate-"))');
    expect(gate).toContain("SQLITE_PATH: join(dir, \"gate.db\")");
    // No gate takes a remote URL: the base is built from the port the child printed.
    expect(gate).not.toContain("workers.dev");
  });
});
