import { expect, it } from "vitest";
import { merge3 } from "../web/src/lib/merge3";

it("merges independent sections without modifying the inputs", () => {
  const inputs = Object.freeze(["# A\none\n# B\ntwo", "# A\n1\n# B\ntwo", "# A\none\n# B\n2"] as const);
  expect(merge3(...inputs)).toMatchObject({ autoMerged: true, merged: "# A\n1\n# B\n2", conflicts: [] });
  expect(inputs[0]).toBe("# A\none\n# B\ntwo");
});
it("preserves alternatives and context, including manual markers", () => {
  const result = merge3("a\nb\nc", "a\nx\nc", "a\ny\nc");
  expect(result.conflicts).toHaveLength(1);
  expect(result.conflicts[0]).toMatchObject({ mineLines: ["x"], theirsLines: ["y"], baseLines: ["b"],
    contextBefore: ["a"], contextAfter: ["c"], baseStart: 1, baseEnd: 2 });
  expect(result.resolve({ 0: "manual" })).toContain("<<<<<<< mine\nx\n=======\ny\n>>>>>>> theirs");
});
it("combines insertions, deletions and adjacent edits", () => {
  expect(merge3("a\nb\nc", "a\nc", "a\nb\nx\nc").merged).toBe("a\nx\nc");
  expect(merge3("a\nb", "A\nb", "a\nB").merged).toBe("A\nB");
  expect(merge3("a", "a\nb", "a\nc").conflicts).toHaveLength(1);
  expect(merge3("a\nb\nc\nd\ne", "x\nb\nc\nd\ny", "a\nb\nC\nd\ne").merged).toBe("x\nb\nC\nd\ny");
});
it.each(["\r\n", "\n"])("keeps line endings and EOF %j", eol => {
  const base = "a" + eol + "b" + eol;
  const mine = "x" + eol + "b" + eol;
  expect(merge3(base, mine, base).merged).toBe(mine);
  expect(merge3(base, mine, mine)).toMatchObject({ merged: mine, autoMerged: true });
  expect(merge3(base, mine, base.trimEnd()).merged).toBe(mine.trimEnd());
});
it.each([null, ""])("does not guess without a base", base => {
  expect(merge3(base, "a", "b").autoMerged).toBe(false);
});
it("handles 2000 lines with sparse changes", () => {
  const lines = Array.from({ length: 2000 }, (_, i) => String(i));
  const change = (offset: number) => lines.map((s, i) => i % 200 === offset ? "!" + s : s).join("\n");
  const start = performance.now();
  const result = merge3(lines.join("\n"), change(0), change(100));
  expect(performance.now() - start).toBeLessThan(1500);
  expect(result.merged.match(/!/g)).toHaveLength(20);
});

it("isolates a disagreement adjacent to shared and unilateral replacements", () => {
  const result = merge3("a\nb\nc", "A\nB\nC", "A\nx\nc");
  expect(result.conflicts).toHaveLength(1);
  expect(result.conflicts[0].mineLines).toEqual(["B"]);
  expect(result.resolve({ 0: "theirs" })).toBe("A\nx\nC");
  expect(merge3("a\nb", "A\nB", "A\nb").merged).toBe("A\nB");
});
