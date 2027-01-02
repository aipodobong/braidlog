// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearAllEditRecoveries, clearEditRecovery, editRecoveryKey, isEditRecoveryEnabled,
  readEditRecovery, saveEditRecovery, setEditRecoveryEnabled,
} from "../web/src/lib/edit-recovery";

const scope = ["https://example.test", "actor", "note"] as const;
const record = () => ({
  workspaceId: scope[0], identityId: scope[1], memoId: scope[2],
  baseVersion: 2, content: "draft", folder: "folder", updatedAt: Date.now(),
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe("edit recovery", () => {
  it("round trips only within one origin, actor and note", () => {
    const rec = record();
    expect(editRecoveryKey(...scope)).toBe("sn2.editRecovery.v1:https://example.test:actor:note");
    saveEditRecovery(rec);
    expect(readEditRecovery(...scope)).toEqual(rec);
    expect(readEditRecovery("other", scope[1], scope[2])).toBeNull();
    expect(readEditRecovery(scope[0], "other", scope[2])).toBeNull();
    expect(readEditRecovery(scope[0], scope[1], "other")).toBeNull();
  });

  it("expires and removes records older than seven days", () => {
    saveEditRecovery({ ...record(), updatedAt: Date.now() - 7 * 86400000 - 1 });
    expect(readEditRecovery(...scope)).toBeNull();
    expect(sessionStorage.getItem(editRecoveryKey(...scope))).toBeNull();
  });

  it("ignores reads and writes while opted out", () => {
    saveEditRecovery(record());
    setEditRecoveryEnabled(false);
    expect(localStorage.getItem("sn2.editRecovery.off")).toBe("1");
    expect(isEditRecoveryEnabled()).toBe(false);
    expect(readEditRecovery(...scope)).toBeNull();
    saveEditRecovery({ ...record(), content: "ignored" });
    setEditRecoveryEnabled(true);
    expect(readEditRecovery(...scope)?.content).toBe("draft");
  });

  it("clears one or all edits without clearing other browser data", () => {
    sessionStorage.setItem("other", "keep");
    saveEditRecovery(record());
    saveEditRecovery({ ...record(), identityId: "another" });
    saveEditRecovery({ ...record(), memoId: "another" });
    clearEditRecovery(...scope);
    expect(readEditRecovery(...scope)).toBeNull();
    expect(sessionStorage.length).toBe(3);
    clearAllEditRecoveries();
    expect(sessionStorage.length).toBe(1);
    expect(sessionStorage.getItem("other")).toBe("keep");
  });

  it("skips oversized edits and tolerates unavailable storage", () => {
    saveEditRecovery({ ...record(), content: "a".repeat(200001) });
    expect(readEditRecovery(...scope)).toBeNull();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    expect(saveEditRecovery(record())).toBe(false);
  });
});
