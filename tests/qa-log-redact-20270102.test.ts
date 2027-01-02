import { expect, it, vi } from "vitest";
import { redactLogPath } from "../src/app/http/log-redact.js";
import { setup, bearer } from "./attachment-fixture.js";

it.each([["public/pages", ":token", 503], ["comments", ":cid", 500]] as const)(
  "logs only a template and category for %s", async (path, param, status) => {
    const { app, storage, admin } = await setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = "shr_" + crypto.randomUUID();
    const message = (status === 503 ? "D1_ERROR: database is locked " : "") +
      id + " Bearer dcui_fake cfut_fake test@example.invalid 'private text'";
    vi.spyOn(storage, "first").mockImplementation(() => { throw new Error(message); });
    try {
      const response = await app.request("/api/v1/" + path + "/" + id + "?q=private", { headers: bearer(admin) });
      expect(response.status).toBe(status);
      const logs = JSON.stringify(log.mock.calls);
      expect(logs).toContain("/api/v1/" + path + "/" + param);
      expect(logs).toContain(status === 503 ? "Error:D1_ERROR:database_locked:storage_unavailable:retryable" : "Error:unknown:nonretryable");
      expect(logs).not.toMatch(/shr_|Bearer|dcui_|cfut_|@|private/);
    } finally { log.mockRestore(); }
  });

it("never includes path credentials or query values in fallback templates", () => {
  for (const [path, name] of [["pages", "id"], ["files", "key"], ["tokens", "id"], ["comments", "cid"], ["public/pages", "token"]]) {
    expect(redactLogPath("/api/v1/" + path + "/opaque?q=private")).toBe("/api/v1/" + path + "/:" + name);
  }
  expect(redactLogPath("/opaque")).toBe("/:redacted");
});
