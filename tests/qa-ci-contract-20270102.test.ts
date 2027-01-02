// @vitest-environment node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const lines = (path: string) => read(path).trimEnd().split(/\r?\n/).length;

describe("CI and workspace boundaries", () => {
  it("stages the stronger gates in the pending workflow (the active file needs the workflow scope)", () => {
    // The automation token that pushes this repository is a GitHub App without the `workflows`
    // permission: any push touching `.github/workflows/ci.yml` is refused by GitHub. The stronger
    // pipeline is therefore kept, ready to activate, under `.github/workflows-pending/ci.yml`.
    const workflow = read(".github/workflows-pending/ci.yml");
    expect(workflow).toContain("not active until it replaces .github/workflows/ci.yml");
    const active = read(".github/workflows/ci.yml");
    expect(active).toContain("run: npm test");
    for (const gate of ["check:contrast", "test:workerd", "licenses:check", "perf:gate"]) {
      expect(workflow).toContain("run: npm run " + gate);
    }
    const build = workflow.indexOf("run: npm --prefix web run build");
    expect(build).toBeGreaterThan(0);
    expect(workflow.indexOf("run: npm run perf:gate")).toBeGreaterThan(build);
    const browser = workflow.indexOf("npx playwright install --with-deps chromium");
    expect(browser).toBeGreaterThan(build);
    expect(workflow).toContain('AUDIT_VIEWPORTS: "390"');
    for (const audit of ["state-transition", "mobile-390"]) {
      expect(workflow.indexOf("node tests/ui/" + audit + "-audit.mjs")).toBeGreaterThan(browser);
    }
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("schedule:");
    expect(workflow).toContain("node scripts/bench-token-savings.mjs --quick");
  });

  it("keeps the third-party inventory in sync with both locks", () => {
    const { scripts } = JSON.parse(read("package.json"));
    expect(scripts["licenses:report"]).toBe("node scripts/license-report.mjs");
    expect(scripts["licenses:check"]).toBe("node scripts/license-report.mjs --check");
    const report = read("THIRD_PARTY_LICENSES.md");
    expect(report).toMatch(/^# Third-party licenses/);
    expect(report).toMatch(/## Summary[\s\S]*Packages: [1-9]\d*/);
    expect(report).toContain("web/package-lock.json");
    const check = spawnSync(process.execPath, ["scripts/license-report.mjs", "--check"], { encoding: "utf8" });
    expect(check.status, check.stderr).toBe(0);
  });

  it("keeps domain hooks and tool handlers separate from the entry points", () => {
    const hooks = "web/src/hooks/";
    const routes = "src/app/routes/";
    for (const name of ["Session", "Share", "NoteEditor", "Attachments", "NoteDetail"]) {
      expect(read(hooks + "workspace/use" + name + ".ts")).toContain("export function use" + name + "(");
    }
    for (const name of ["tools", "read", "write", "collab"]) {
      expect(lines(routes + "mcp/" + name + ".ts")).toBeGreaterThan(0);
    }
    expect(lines(hooks + "useWorkspace.ts")).toBeLessThanOrEqual(2400);
    expect(lines(routes + "agent.ts")).toBeLessThanOrEqual(700);
  });
});
