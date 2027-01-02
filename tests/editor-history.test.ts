// Unit tests for the editor undo/redo stack, the draft-store wiring and the clipboard helpers
// that make "Ctrl+Z after paste" and "Google image copy → Ctrl+V" work.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  caretAfterChange,
  changedSpan,
  createHistory,
  HISTORY_LIMIT,
  isSimpleTypingChange,
  recordChange,
  redoChange,
  resetHistory,
  TYPE_COALESCE_MS,
  undoChange,
  undoRedoAction,
} from "../web/src/lib/editor-history";
import { htmlHasProse, imageFilesFromDataTransfer } from "../web/src/lib/draft-images";

describe("editor history — snapshots", () => {
  it("undoes a programmatic edit and redoes it", () => {
    const h = createHistory("처음 본문");
    recordChange(h, "처음 본문\n\n![shot](/api/v1/files/x.png)", "edit", { now: 1000 });
    expect(undoChange(h)).toBe("처음 본문");
    expect(undoChange(h)).toBeNull();
    expect(redoChange(h)).toBe("처음 본문\n\n![shot](/api/v1/files/x.png)");
    expect(redoChange(h)).toBeNull();
  });

  it("coalesces a typing burst inside the window into one step", () => {
    const h = createHistory("");
    let t = 0;
    for (const ch of "안녕하세요") {
      const next = h.current + ch;
      recordChange(h, next, "typing", { now: t });
      t += 120;
    }
    expect(h.current).toBe("안녕하세요");
    expect(h.past).toHaveLength(1);
    expect(undoChange(h)).toBe("");
  });

  it("starts a new step after a pause, and never merges a multi-character native paste", () => {
    const h = createHistory("ab");
    recordChange(h, "abc", "typing", { now: 1000 });
    recordChange(h, "abcd", "typing", { now: 1000 + TYPE_COALESCE_MS + 1 });
    expect(h.past).toEqual(["ab", "abc"]);
    recordChange(h, "abcd PASTED TEXT", "typing", { now: 5000 });
    expect(h.past).toEqual(["ab", "abc", "abcd"]);
    undoChange(h);
    expect(h.current).toBe("abcd");
  });

  it("treats an IME syllable recomposition (same length) as typing", () => {
    expect(isSimpleTypingChange("ㄱ", "가")).toBe(true);
    expect(isSimpleTypingChange("가나", "가")).toBe(true);
    expect(isSimpleTypingChange("", "붙여넣기")).toBe(false);
    expect(isSimpleTypingChange("a", "abc")).toBe(false);
    expect(changedSpan("abcX", "abc")).toEqual({ start: 3, removed: 1, inserted: 0 });
  });

  it("clears the redo branch when a new edit lands after an undo", () => {
    const h = createHistory("a");
    recordChange(h, "ab", "edit", { now: 1 });
    undoChange(h);
    recordChange(h, "ac", "edit", { now: 2 });
    expect(redoChange(h)).toBeNull();
    expect(undoChange(h)).toBe("a");
  });

  it("groups a paste and its async upload settle into one undo step", () => {
    const h = createHistory("메모");
    recordChange(h, "메모\n\n![image](pending://j1)", "edit", { now: 1, group: "g1" });
    recordChange(h, "메모\n\n![image](/api/v1/files/1.png)", "edit", { now: 2, group: "g1" });
    expect(h.past).toEqual(["메모"]);
    expect(undoChange(h)).toBe("메모");
  });

  it("resets its baseline and caps the stack", () => {
    const h = createHistory("old note");
    recordChange(h, "edit", "edit", { now: 1 });
    resetHistory(h, "another note");
    expect(undoChange(h)).toBeNull();
    expect(h.current).toBe("another note");
    for (let i = 0; i < HISTORY_LIMIT + 20; i += 1) recordChange(h, `n${i}`, "edit", { now: i + 10 });
    expect(h.past).toHaveLength(HISTORY_LIMIT);
  });

  it("places the caret at the end of the span that changed", () => {
    expect(caretAfterChange("abcX", "abc")).toBe(3);
    expect(caretAfterChange("abc", "abcX")).toBe(4);
    expect(caretAfterChange("hello world", "hello brave world")).toBe(12);
    expect(caretAfterChange("abcXYZdef", "abcdef")).toBe(3);
  });
});

describe("undo/redo shortcuts", () => {
  it("maps Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y and their Cmd forms", () => {
    expect(undoRedoAction({ key: "z", code: "KeyZ", ctrlKey: true })).toBe("undo");
    expect(undoRedoAction({ key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true })).toBe("redo");
    expect(undoRedoAction({ key: "y", code: "KeyY", ctrlKey: true })).toBe("redo");
    expect(undoRedoAction({ key: "z", code: "KeyZ", metaKey: true })).toBe("undo");
    expect(undoRedoAction({ key: "z", code: "KeyZ", metaKey: true, shiftKey: true })).toBe("redo");
  });

  it("still answers Ctrl+Z when a Korean IME reports the Hangul key ('ㅋ')", () => {
    expect(undoRedoAction({ key: "ㅋ", code: "KeyZ", ctrlKey: true })).toBe("undo");
    expect(undoRedoAction({ key: "ㅛ", code: "KeyY", ctrlKey: true })).toBe("redo");
  });

  it("ignores plain keys, Alt combos and other Ctrl shortcuts", () => {
    expect(undoRedoAction({ key: "z", code: "KeyZ" })).toBeNull();
    expect(undoRedoAction({ key: "z", code: "KeyZ", ctrlKey: true, altKey: true })).toBeNull();
    expect(undoRedoAction({ key: "c", code: "KeyC", ctrlKey: true })).toBeNull();
    expect(undoRedoAction({ key: "y", code: "KeyY", ctrlKey: true, shiftKey: true })).toBeNull();
  });
});

describe("clipboard helpers for Google image copy", () => {
  it("tells a bare <img> fragment from prose-with-a-picture", () => {
    expect(htmlHasProse('<img src="https://encrypted-tbn0.gstatic.com/images?q=tbn:abc&amp;s=10">')).toBe(false);
    expect(htmlHasProse("<!--StartFragment--><meta charset='utf-8'><img src='https://x/a.png'><!--EndFragment-->")).toBe(false);
    expect(htmlHasProse("   <img src=\"https://x/a.png\">  ")).toBe(false);
    expect(htmlHasProse("<p>문단과 <img src='https://x/a.png'> 그림</p>")).toBe(true);
    expect(htmlHasProse("<div>&nbsp;</div>")).toBe(false);
    expect(htmlHasProse("")).toBe(false);
  });

  it("does not double a copied picture that Chromium lists in both items and files with fresh timestamps", () => {
    const fromItem = { name: "image.png", type: "image/png", size: 4, lastModified: 1000 };
    const fromFiles = { name: "image.png", type: "image/png", size: 4, lastModified: 1001 };
    const picked = imageFilesFromDataTransfer({
      items: [{ kind: "file", type: "image/png", getAsFile: () => fromItem }],
      files: [fromFiles],
    });
    expect(picked).toHaveLength(1);
  });

  it("keeps two genuinely different pictures", () => {
    const a = new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" });
    const b = new File([new Uint8Array([4, 5, 6, 7])], "b.png", { type: "image/png" });
    const picked = imageFilesFromDataTransfer({ items: [], files: [a, b] });
    expect(picked.map((f) => f.name)).toEqual(["a.png", "b.png"]);
  });

  it("wires the paste/drop editor to prefer the copied bitmap over a bare <img src> clip", () => {
    const ws = readFileSync(resolve(process.cwd(), "web/src/hooks/workspace/useAttachments.ts"), "utf8");
    const paste = ws.slice(ws.indexOf("const handleEditorPaste"), ws.indexOf("const handleEditorDrop"));
    const pref = paste.indexOf("if (imageFiles.length > 0 && !htmlHasProse(html))");
    const rich = paste.indexOf("if (html.trim()) {\n      await insertRichClip");
    expect(pref).toBeGreaterThan(-1);
    expect(rich).toBeGreaterThan(pref);
    expect(paste.slice(pref, rich)).toContain("await uploadImageFiles(kind, imageFiles, caret)");
    const drop = ws.slice(ws.indexOf("const handleEditorDrop"), ws.indexOf("// --- Read view"));
    expect(drop).toContain("if (imageFiles.length > 0 && !htmlHasProse(html))");
    // The undo history answers the keyboard on both editor textareas.
    const detail = readFileSync(resolve(process.cwd(), "web/src/components/NoteDetail.tsx"), "utf8");
    const composer = readFileSync(resolve(process.cwd(), "web/src/components/NoteComposer.tsx"), "utf8");
    expect(detail).toContain("useEditorHistoryKeys(\"edit\", editRef)");
    expect(composer).toContain("useEditorHistoryKeys(\"draft\", draftRef)");
    expect(detail).toContain("setDraft(e.target.value, \"typing\")");
    expect(composer).toContain("setDraft(e.target.value, \"typing\")");
  });
});
