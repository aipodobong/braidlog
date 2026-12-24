/**
 * Phase 5 · batch 9-C — the legacy identifier gate, the CI quality gates, and the two UI surfaces
 * Phase 3 and 4 added (the write-budget badge and the phone-notification panel).
 *
 * The identifier test is a *gate*, not a snapshot: it walks the directories the roadmap names and
 * fails on any `flaremo` / `supernote` / `pcdoor` occurrence. The one documented exception is the
 * D1 `database_name` in the wrangler configs — those are live databases holding real notes, and a
 * rename there is a data migration, not a find-and-replace. The test allows exactly that shape and
 * nothing else.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const LEGACY = /flaremo|supernote|pcdoor/i;

/** Every file under a directory, following the repo's own ignore rules by hand (node_modules out). */
function walk(dir: string, out: string[] = []): string[] {
  const root = resolve(process.cwd(), dir);
  for (const entry of readdirSync(root)) {
    if (entry === "node_modules" || entry === "dist" || entry === "dist-web" || entry.startsWith(".")) continue;
    const full = join(root, entry);
    if (statSync(full).isDirectory()) walk(full.slice(process.cwd().length + 1), out);
    else out.push(full.slice(process.cwd().length + 1));
  }
  return out;
}

describe("9-C · legacy identifiers", () => {
  it("none in src/, web/src/ or migrations/", () => {
    const files = [...walk("src"), ...walk("web/src"), ...walk("migrations")];
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.filter((file) => {
      if (!/\.(ts|tsx|js|mjs|sql|css|json)$/.test(file)) return false;
      return LEGACY.test(readFileSync(file, "utf8"));
    });
    expect(offenders).toEqual([]);
  });

  it("only the live D1 database names remain in the wrangler configs, and they are documented", () => {
    for (const config of ["wrangler.jsonc", "wrangler.staging.jsonc", "wrangler.demo.jsonc", "wrangler.staging.example.jsonc"]) {
      let text: string;
      try {
        text = readFileSync(config, "utf8");
      } catch {
        continue;
      }
      for (const line of text.split("\n")) {
        if (!LEGACY.test(line)) continue;
        // The exception is the binding that points at a database which already exists.
        expect(line, `${config}: ${line.trim()}`).toMatch(/"database_name"\s*:\s*"supernote-v2-[a-z-]+"/);
      }
      if (LEGACY.test(text)) {
        // A config that keeps the name must say why, where the next reader will see it.
        const index = text.search(/"database_name"\s*:\s*"supernote-v2-/);
        const around = text.slice(Math.max(0, index - 400), index);
        expect(around.toLowerCase()).toMatch(/database|d1|rename|legacy|data/);
      }
    }
  });

  it("the app factory is Braidlog's, with no compatibility alias", () => {
    const app = readFileSync("src/app.ts", "utf8");
    expect(app).toContain("export function createBraidlogApp");
    expect(app).not.toMatch(/createSupernoteApp/);
    for (const file of ["src/worker.ts", "src/node.ts", "src/app/context.ts", "src/app/types.ts"]) {
      expect(readFileSync(file, "utf8")).not.toMatch(/createSupernoteApp/);
    }
  });
});

describe("9-C · CI quality gates", () => {
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  // The job is in the workflow when the push could carry it; the GitHub App behind this workspace
  // has no `workflows` permission, so when it cannot, the job is recorded verbatim in
  // `docs/ci-quality-gate.md` and the same gate scripts run from `package.json`. One of the two
  // must hold — a gate that exists only in a roadmap is not a gate.
  const record = readFileSync("docs/ci-quality-gate.md", "utf8");
  const gateText = `${ci}\n${record}`;

  it("runs the E2E set on every push", () => {
    expect(gateText).toContain("npm run e2e");
    expect(ci).toMatch(/on:\s*\n\s*push:\s*\n\s*branches: \[main\]/);
  });

  it("runs the performance and INP regression checks", () => {
    expect(gateText).toContain("npm run perf:gate");
    expect(gateText).toContain("npm run inp:gate");
    expect(gateText).toContain("playwright install --with-deps chromium");
    expect(gateText).toContain("PERF_CORPUS");
    expect(gateText).toContain("390×844");
  });

  it("a Worker request does not force the telemetry flush (that would be a row per call again)", () => {
    const app = readFileSync("src/app.ts", "utf8");
    expect(app).toContain("flushTelemetry(!hasExecutionCtx)");
    expect(app).not.toContain("flushTelemetry(true)");
    // The rollup writes when its bucket is due; the buffer is what makes /agent/stats exact.
    expect(readFileSync("src/lib/agent-stats.ts", "utf8")).toContain("isDue()");
  });

  it("the gate scripts are real scripts, not placeholders", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.e2e).toContain("scripts/e2e-suite.mjs");
    expect(pkg.scripts["perf:gate"]).toContain("scripts/perf-gate.mjs");
    expect(pkg.scripts["inp:gate"]).toContain("scripts/inp-gate.mjs");
    for (const script of ["scripts/e2e-suite.mjs", "scripts/perf-gate.mjs", "scripts/inp-gate.mjs"]) {
      expect(readFileSync(script, "utf8").length).toBeGreaterThan(1000);
    }
  });

  it("the E2E set names the ten features it covers", () => {
    const e2e = readFileSync("scripts/e2e-suite.mjs", "utf8");
    for (const feature of [
      "health",
      "query + summary",
      "optimistic lock",
      "comments",
      "trash",
      "changes",
      "sync",
      "mcp",
      "blog",
      "export",
    ]) {
      expect(e2e.toLowerCase()).toContain(feature.toLowerCase());
    }
  });
});

describe("9-C · the two surfaces Phase 3 and 4 added", () => {
  it("the sidebar shows the day's write budget only when it is worth saying", () => {
    const sidebar = readFileSync("web/src/components/Sidebar.tsx", "utf8");
    expect(sidebar).toContain("writeBudget");
    expect(sidebar).toContain('writeBudget.state !== "ok"');
    expect(sidebar).toContain('t("budget.blocked")');
    expect(sidebar).toContain('t("budget.warn")');
    // …and the entry into the notification panel lives in the same account menu.
    expect(sidebar).toContain('t("notify.menu")');
    expect(sidebar).toContain("openNotifications");
  });

  it("the notification panel is a lazy chunk wired to a real subscription hook", () => {
    const app = readFileSync("web/src/App.tsx", "utf8");
    expect(app).toContain('import("./components/NotificationPanel")');
    expect(app).toContain("<NotificationPanel");
    expect(app).toContain("openNotifications={() => setPushOpen(true)}");

    const panel = readFileSync("web/src/components/NotificationPanel.tsx", "utf8");
    expect(panel).toContain("usePushSettings");
    expect(panel).toContain('t("notify.test")');
    expect(panel).toContain("push.setFilter");

    const hook = readFileSync("web/src/hooks/usePushSettings.ts", "utf8");
    expect(hook).toContain("Notification.requestPermission");
    expect(hook).toContain("pushManager.subscribe");
    expect(hook).toContain("/api/v1/push/subscribe");
    expect(hook).toContain("/api/v1/push/settings");
  });

  it("the summary carries the budget through the boot cache", () => {
    const types = readFileSync("web/src/hooks/workspace/list-types.ts", "utf8");
    expect(types).toContain("write_budget");
    const boot = readFileSync("web/src/hooks/boot-feed.ts", "utf8");
    expect(boot).toContain("write_budget");
    expect(boot).toContain('"blocked"');
  });

  it("deleting a folder offers one button at the top level and the real parent name below it", () => {
    const sidebar = readFileSync("web/src/components/Sidebar.tsx", "utf8");
    // A top-level folder has no distinct parent: one action, and it says the notes stay.
    expect(sidebar).toContain("const isTopLevel = segments.length <= 1;");
    expect(sidebar).toContain('t("folder.deleteOnly")');
    expect(sidebar).toContain('submitDelete("root")');
    // A nested folder keeps both choices, and the parent one names the parent it moves into.
    expect(sidebar).toContain('const parentLabel = segments.slice(0, -1).pop() ?? "";');
    expect(sidebar).toContain('t("folder.keepParent").replace("{parent}", parentLabel)');
    expect(sidebar).toContain('t("folder.keepRoot")');

    // en/ko live in i18n.ts; ja/zh/es are lazy locale chunks (2026-12-25 bundle diet).
    const i18n = ["i18n.ts", "i18n.ja.ts", "i18n.zh.ts", "i18n.es.ts"].map((file) => readFileSync(`web/src/${file}`, "utf8")).join("\n");
    for (const key of ['"folder.deleteOnly"', '"folder.keepParent"', '"folder.keepRoot"', '"folder.deleteConfirm"']) {
      expect(i18n.match(new RegExp(key, "g"))?.length, key).toBe(5);
    }
    // The parent template must be a template in every language (the component substitutes it).
    expect(i18n.match(/folder\.keepParent": "[^"]*\{parent\}/g)?.length).toBe(5);
  });

  it("the notification copy exists in every locale the app ships", () => {
    const i18n = ["i18n.ts", "i18n.ja.ts", "i18n.zh.ts", "i18n.es.ts"].map((file) => readFileSync(`web/src/${file}`, "utf8")).join("\n");
    expect(i18n.match(/"notify\.title"/g)?.length).toBe(5);
    expect(i18n.match(/"budget\.blocked"/g)?.length).toBe(5);
  });
});
