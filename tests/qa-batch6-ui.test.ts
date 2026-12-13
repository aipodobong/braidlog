// Batch 6 — the frontend half of the roadmap `ada08f9e` v8 findings, pinned as source contracts.
//
// These are the promises the web build has to keep:
//   · a ```svg block is sanitised with DOMPurify's SVG profile, stripped of every external
//     reference and drawn inside a shadow root (no server sees the note);
//   · a ```d2 block loads `@d2lang/d2` through a dynamic import, so the ~6 MB WASM chunk is never
//     part of the initial bundle, and it follows the page theme;
//   · saving an edit shows "저장 중..." / "Saving…" on the button, a "Saved" toast, and no longer
//     blocks the pane on `await openDetail` / `await loadList`.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

describe("Batch 6 — diagrams render without leaving the page", () => {
  it("routes ```svg and ```d2 fences to their own renderers", () => {
    const markdown = read("../web/src/lib/markdown.tsx");
    expect(markdown).toContain('lang === "svg"');
    expect(markdown).toContain("<SvgBlock");
    expect(markdown).toContain('lang === "d2"');
    expect(markdown).toContain("<D2Block");
    // The fence still falls back to plain code for every other language.
    expect(markdown).toContain("<pre");
  });

  it("sanitises SVG with the SVG profile and strips every network reference", () => {
    const block = read("../web/src/lib/svg-block.tsx");
    expect(block).toContain("USE_PROFILES: { svg: true, svgFilters: true }");
    expect(block).toContain('"script"');
    expect(block).toContain('"foreignObject"');
    // Only a same-document `#id` survives; `https:`, `data:` and protocol-relative refs go.
    expect(block).toContain('startsWith("#")');
    expect(block).toContain("attachShadow");
    expect(block).toContain("shadowRoot");
    // React must not own the diagram nodes: the shadow tree is filled outside the virtual DOM.
    expect(block).toContain("root.replaceChildren");
    expect(block).not.toContain("dangerouslySetInnerHTML={");
  });

  it("lazy-loads the D2 WASM engine and follows the page theme", () => {
    const block = read("../web/src/lib/d2-block.tsx");
    expect(block).toContain('import("@d2lang/d2")');
    // A static import would put the 6 MB chunk in the first paint.
    expect(block).not.toMatch(/^import\s+\{[^}]*\}\s+from\s+"@d2lang\/d2"/m);
    expect(block).toContain("useDiagramTheme");
    expect(block).toContain("themeID: theme === \"dark\" ? 200 : 0");
    expect(block).toContain("darkThemeID: 200");
    const pkg = JSON.parse(read("../web/package.json")) as { dependencies: Record<string, string> };
    expect(pkg.dependencies["@d2lang/d2"]).toBeTruthy();
  });

  it("names the diagram fallbacks in every locale", () => {
    const i18n = read("../web/src/i18n.ts");
    for (const key of ["diagram.svgError", "diagram.d2Error", "diagram.d2Loading", "note.editSaving", "note.editSaved"]) {
      const hits = i18n.split(`"${key}"`).length - 1;
      // en, ko, ja, zh, es — a missing translation falls back to English, but the key itself
      // must exist in every table so the label is never an empty string.
      expect(hits, key).toBeGreaterThanOrEqual(5);
    }
  });
});

describe("Batch 6 — saving a note feels instant", () => {
  it("shows a saving label and a saved toast", () => {
    const detail = read("../web/src/components/NoteDetail.tsx");
    expect(detail).toContain('editSaving ? t("note.editSaving") : t("note.editSave")');
    expect(detail).toContain("aria-busy={editSaving}");
    const workspace = read("../web/src/hooks/useWorkspace.ts");
    expect(workspace).toContain('showToast(t("note.editSaved"))');
  });

  it("paints the accepted body and refreshes the list in the background", () => {
    const workspace = read("../web/src/hooks/useWorkspace.ts");
    const start = workspace.indexOf("const handleSaveEdit = async () => {");
    expect(start).toBeGreaterThan(-1);
    const end = workspace.indexOf("const reloadLatestEdit", start);
    const save = workspace.slice(start, end);
    // The saved body is painted from the PUT answer, not from a second read of the note.
    expect(save).toContain("cache.setDetail(detail.id, savedDetail)");
    expect(save).toContain("setDetail((current) =>");
    expect(save).toContain("void loadList(search)");
    // The two serial round trips that made the button feel stuck are gone.
    expect(save).not.toContain("await openDetail(");
    expect(save).not.toContain("await loadList(");
  });
});
