import { describe, expect, it } from "vitest";
import { formatterCacheSize, formatStamp } from "../web/src/lib/note-utils.js";

// The browser program owns these types (`web/tsconfig.json`); this file only runs here because
// `lib/note-utils` touches `window`/`FileReader`, which the Worker/Node lib must not include.
describe("batch 8-B — timestamps", () => {
  it("keeps one Intl formatter per locale instead of building one per card", () => {
    expect(formatStamp(new Date().toISOString(), "ko").length).toBeGreaterThan(0);
    for (let i = 0; i < 50; i += 1) formatStamp(new Date(Date.now() - i * 3_600_000).toISOString(), "ko");
    expect(formatterCacheSize()).toEqual({ relative: 1, date: 0 });
    // A month-old stamp takes the date path and reuses the second formatter, per locale.
    formatStamp(new Date(Date.now() - 40 * 86_400_000).toISOString(), "ko");
    formatStamp(new Date(Date.now() - 40 * 86_400_000).toISOString(), "en");
    expect(formatterCacheSize()).toEqual({ relative: 2, date: 2 });
  });
});
