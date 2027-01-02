// The cold-start schema ensures remember success with a per-isolate "done" flag, never with a
// Promise shared across requests: Cloudflare settles a promise only in the request that created
// it, so a memoised promise left pending by an ended request rejects for every later request
// ("This promise was created by a request that has since ended ...") — observed on staging as an
// intermittent `schema_ensure_failed` 503, and before the 503 guard as a thrown 500/1101.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isCrossRequestPromiseError, isSchemaRaceError } from "../src/storage/schema-once";

const worker = readFileSync("src/worker.ts", "utf8");

describe("schema ensure memoisation survives Workers cross-request promise rules", () => {
  it("keeps no module-level memoised Promise for schema work in worker.ts", () => {
    expect(worker).not.toMatch(/\b\w+(?:Schema|Columns|Index|Tables)Ready\b\s*[:=]/);
    expect(worker).not.toMatch(/let \w+Ready: Promise/);
    expect(worker).toContain("let guardrailSchemaDone = false;");
    expect(worker).toContain("let opsSchemaDone = false;");
    expect(worker).toContain("let referencesBackfilled = false;");
  });

  it("still answers a schema failure as a retryable 503 storage_unavailable", () => {
    expect(worker).toContain('"schema_ensure_failed"');
    expect(worker).toContain("ERR|storage_unavailable");
    expect(worker).toContain('"retry-after": "2"');
    expect(worker).toContain("await ensureCursorIndex(env.DB);");
  });

  it("recognises the Workers cross-request promise rejection and benign schema races", () => {
    const live = new Error(
      "This promise was created by a request that has since ended, so it can never settle. " +
      "With the handle_cross_request_promise_resolution compatibility flag, a promise can only settle in the request that created it",
    );
    expect(isCrossRequestPromiseError(live)).toBe(true);
    expect(isCrossRequestPromiseError(new Error("D1_ERROR: database is locked"))).toBe(false);
    expect(isSchemaRaceError(new Error("D1_ERROR: duplicate column name: suspended_at"))).toBe(true);
    expect(isSchemaRaceError(new Error("table blog_subscribers already exists"))).toBe(true);
    expect(isSchemaRaceError(new Error("D1_ERROR: database is locked"))).toBe(false);
  });
});
