// @vitest-environment jsdom
/**
 * 2026-12-21 — "그냥 붙여넣으면 바로 그림이 보였으면 하는데 수정누르기 전에도" +
 * "다른 웹이나 폴더에서 드래그해서 떨어뜨려도 바로 뜨게" + 코드블럭 복사 버튼.
 *
 * Rendered behaviour instead of source text:
 *   1. the strip under the editor paints images found in the draft (edit / composer) without
 *      switching to the preview tab, and shows an "업로드 중" tile for a pending:// placeholder;
 *   2. on the read view (not editing), Ctrl+V with a clipboard image calls the read-view upload
 *      handler — only with a write credential and storage on, and never while a text field is
 *      focused or the editor is open;
 *   3. the same read view accepts a drag highlight and a drop carrying an <img> HTML fragment or
 *      an image file;
 *   4. every fenced code block in MarkdownView has a copy button (navigator.clipboard, with the
 *      selection-copy fallback and a failure label).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DraftImageStrip } from "../web/src/components/ImageStrip";
import { NoteDetail } from "../web/src/components/NoteDetail";
import { NoteComposer } from "../web/src/components/NoteComposer";
import { MarkdownView } from "../web/src/lib/markdown";
import { createTranslator } from "../web/src/i18n";
import {
  beginDraftGroup,
  draftHistoryDepth,
  endDraftGroup,
  getDraftText,
  redoDraftText,
  setDraftText,
  undoDraftText,
} from "../web/src/lib/draft-store";
import { clearPendingPreview, registerPendingPreview } from "../web/src/lib/pending-previews";
import type { MemoDetail } from "../web/src/types";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const t = createTranslator("ko");
const mounted: Array<{ root: Root; container: HTMLElement }> = [];

function mount(node: ReactNode): { container: HTMLElement; root: Root } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  mounted.push({ root, container });
  return { container, root };
}

function unmountAll() {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
}

afterEach(() => {
  unmountAll();
  setDraftText("draft", "", "reset");
  setDraftText("edit", "", "reset");
  clearPendingPreview("job-test");
  vi.restoreAllMocks();
});

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function clipboardEvent(type: "paste", data: unknown): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: data });
  return event;
}

function dragEvent(type: string, data: unknown): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: data });
  return event;
}

function plainDrag(overrides: Partial<{ files: File[]; html: string; uriList: string; types: string[] }>) {
  const html = overrides.html ?? "";
  const uriList = overrides.uriList ?? "";
  return {
    files: overrides.files ?? [],
    types: overrides.types ?? ["Files"],
    dropEffect: "none",
    getData: (kind: string) => (kind === "text/html" ? html : kind === "text/uri-list" ? uriList : ""),
  };
}

describe("draft image strip — pictures appear the moment they are pasted", () => {
  it("renders a markdown image already in the draft as a thumbnail without opening preview", () => {
    const onImageClick = vi.fn();
    setDraftText("draft", "앞 글\n![shot.webp](/api/v1/files/abc.webp)\n뒷 글");
    const { container } = mount(<DraftImageStrip t={t} kind="draft" onImageClick={onImageClick} />);
    const strip = container.querySelector("[data-sn2='draft-image-strip']");
    expect(strip).toBeTruthy();
    const img = container.querySelector("img") as HTMLImageElement;
    expect(img).toBeTruthy();
    expect(img.getAttribute("src")).toBe("/api/v1/files/abc.webp");
    expect(img.getAttribute("alt")).toBe("shot.webp");
    click(container.querySelector("button") as HTMLElement);
    expect(onImageClick).toHaveBeenCalledWith("/api/v1/files/abc.webp", "shot.webp");
  });

  it("shows an 업로드 중 tile for a pending placeholder, with the local preview when one exists", () => {
    setDraftText("draft", "![photo](pending://job-test)");
    registerPendingPreview("job-test", "blob:local-preview");
    const { container } = mount(<DraftImageStrip t={t} kind="draft" />);
    const tile = container.querySelector("[data-state='uploading']");
    expect(tile).toBeTruthy();
    expect(tile?.getAttribute("aria-busy")).toBe("true");
    expect(tile?.textContent).toContain("업로드 중");
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:local-preview");
  });

  it("does not auto-fetch an external image — it shows a chip instead", () => {
    setDraftText("draft", "![remote](https://cdn.example.com/pic.png)");
    const { container } = mount(<DraftImageStrip t={t} kind="draft" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("remote");
  });

  it("is wired under both the composer textarea and the edit-mode textarea", () => {
    const composerSource = readFileSync(resolve(process.cwd(), "web/src/components/NoteComposer.tsx"), "utf8");
    const detailSource = readFileSync(resolve(process.cwd(), "web/src/components/NoteDetail.tsx"), "utf8");
    expect(composerSource).toContain('<DraftImageStrip');
    expect(composerSource).toContain('kind="draft"');
    expect(detailSource).toContain('<DraftImageStrip');
    expect(detailSource).toContain('kind="edit"');
  });

  it("captures the caret before awaits and isolates pasted images into their own paragraph", () => {
    const ws = readFileSync(resolve(process.cwd(), "web/src/hooks/workspace/useAttachments.ts"), "utf8");
    expect(ws).toContain("const captureCaret =");
    // The caret is read synchronously in both event handlers, before any conversion/upload await.
    expect(ws).toMatch(/handleEditorPaste[\s\S]*?const caret = captureCaret\(kind\);[\s\S]*?event\.preventDefault\(\)/);
    expect(ws).toMatch(/handleEditorDrop[\s\S]*?const caret = captureCaret\(kind\);[\s\S]*?event\.preventDefault\(\)/);
    expect(ws).toContain("await uploadImageFiles(kind, imageFiles, caret)");
    expect(ws).toContain("await uploadImageFiles(kind, imageFiles, pos)");
    // No handler reads selectionStart after an await any more.
    expect(ws).not.toContain("for (const file of imageFiles) await uploadImageFile(kind, file)");
    expect(ws).toContain("insertBlockText(value, caret.start, caret.end");
    expect(ws).toContain("insertBlockText(value, range.start, range.end, text)");
  });

  it("composer renders the strip right under the write textarea while the draft has an image", () => {
    setDraftText("draft", "![shot](/api/v1/files/abc.webp)");
    const noop = () => {};
    const { container } = mount(
      <NoteComposer
        t={t}
        readOnly={false}
        demoMode={false}
        blobEnabled
        uploading={false}
        submitting={false}
        composerFolder=""
        setComposerFolder={noop as never}
        folderPaths={[]}
        composerTab="write"
        setComposerTab={noop as never}
        composerFull={false}
        setComposerFull={noop as never}
        draftRef={{ current: null }}
        keepOriginal={false}
        setKeepOriginal={noop as never}
        handleCreate={noop}
        handleEditorPaste={noop}
        handleEditorDrop={noop}
        runToolbarAction={noop}
        pickEditorFile={noop}
        handleWikiClick={noop}
        setLightbox={noop as never}
      />,
    );
    expect(container.querySelector("textarea")).toBeTruthy();
    expect(container.querySelector("[data-sn2='draft-image-strip'] img")?.getAttribute("src")).toBe(
      "/api/v1/files/abc.webp",
    );
  });
});

function makeDetail(overrides: Partial<MemoDetail> = {}): MemoDetail {
  return {
    id: "note-1",
    title: "테스트 메모",
    content_md: "# 테스트 메모\n\n본문입니다.",
    version: 3,
    last_actor: "유병학",
    updated_at: "2026-12-21T09:00:00.000Z",
    folder: "",
    pinned: false,
    status: "normal",
    ...overrides,
  };
}

function detailProps(overrides: Record<string, unknown> = {}) {
  const detail = (overrides.detail as MemoDetail | undefined) ?? makeDetail();
  const ref = <T,>() => ({ current: null }) as { current: T | null };
  return {
    t,
    locale: "ko",
    detail,
    demoMode: false,
    readOnly: false,
    blobEnabled: true,
    detailBodyPending: false,
    detailPreview: null,
    detailError: null,
    detailWarnings: [],
    dismissDetailWarnings: () => {},
    copied: false,
    setCopied: () => {},
    copyText: async () => true,
    setMemoFlag: () => {},
    openDetail: async () => {},
    openShare: async () => {},
    openHistory: async () => {},
    handleInsight: () => {},
    insightLoading: false,
    insightMd: "",
    insightVersion: null,
    insightUpdatedAt: null,
    setDeleteOpen: () => {},
    editing: false,
    setEditing: () => {},
    editFolder: "",
    setEditFolder: () => {},
    setEditFolderBase: () => {},
    editSaving: false,
    editError: null,
    setEditError: () => {},
    editConflict: null,
    setEditConflict: () => {},
    editorTab: "write",
    setEditorTab: () => {},
    editorFull: false,
    setEditorFull: () => {},
    keepOriginal: false,
    setKeepOriginal: () => {},
    editAfterLoadRef: { current: null },
    handleSaveEdit: () => {},
    reloadLatestEdit: async () => {},
    handleEditorPaste: () => {},
    handleEditorDrop: () => {},
    runToolbarAction: () => {},
    pickEditorFile: () => {},
    showToast: () => {},
    detailPaneRef: ref<HTMLDivElement>(),
    detailContentRef: ref<HTMLDivElement>(),
    headings: [],
    outlineWidth: 220,
    setOutlineWidth: () => {},
    mainRef: ref<HTMLElement>(),
    handleWikiClick: () => {},
    toggleTaskAt: () => {},
    setLightbox: () => {},
    setDocPreview: () => {},
    setFolderFilter: () => {},
    setScope: () => {},
    closeDetail: () => {},
    loadList: () => {},
    search: "",
    detailId: detail.id,
    loadComments: () => {},
    comments: [],
    commentsLoading: false,
    commentsError: false,
    commentsFadeRef: ref<HTMLDivElement>(),
    commentDraft: "",
    setCommentDraft: () => {},
    commentBusy: false,
    postComment: () => {},
    attachCommentFiles: () => {},
    commentAttachBusy: false,
    commentDropHot: false,
    setCommentDropHot: () => {},
    commentFileRef: ref<HTMLInputElement>(),
    commentImages: [],
    setCommentImages: () => {},
    editRef: ref<HTMLTextAreaElement>(),
    myActor: "유병학",
    isAdmin: true,
    updateComment: async () => true,
    deleteComment: async () => true,
    ...overrides,
  };
}

function fakeImage(name = "shot.png", type = "image/png") {
  return new File([new Uint8Array([137, 80, 78, 71])], name, { type });
}

describe("read view — Ctrl+V and drag/drop attach straight to the note", () => {
  it("Ctrl+V on the read view hands clipboard images to the upload handler", () => {
    const onReadImageInput = vi.fn();
    mount(<NoteDetail {...(detailProps({ onReadImageInput }) as never)} />);
    const file = fakeImage();
    const event = clipboardEvent("paste", {
      files: [file],
      items: [],
      getData: () => "",
    });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(onReadImageInput).toHaveBeenCalledTimes(1);
    const arg = onReadImageInput.mock.calls[0][0] as { files: File[]; html: string };
    expect(arg.files).toHaveLength(1);
    expect(arg.files[0].name).toBe("shot.png");
    expect(arg.html).toBe("");
    expect(event.defaultPrevented).toBe(true);
  });

  it("ignores Ctrl+V while a text field is focused (the comment box keeps its own paste)", () => {
    const onReadImageInput = vi.fn();
    mount(<NoteDetail {...(detailProps({ onReadImageInput }) as never)} />);
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    textarea.focus();
    const event = clipboardEvent("paste", {
      files: [fakeImage()],
      items: [],
      getData: () => "",
    });
    act(() => {
      textarea.dispatchEvent(event);
    });
    expect(onReadImageInput).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    textarea.remove();
  });

  it("does nothing without a write credential, storage, or while the editor is open", () => {
    const cases: Array<Record<string, unknown>> = [
      { demoMode: true },
      { readOnly: true },
      { blobEnabled: false },
      { editing: true },
    ];
    for (const override of cases) {
      const onReadImageInput = vi.fn();
      const { root } = mount(<NoteDetail {...(detailProps({ ...override, onReadImageInput }) as never)} />);
      const event = clipboardEvent("paste", {
        files: [fakeImage()],
        items: [],
        getData: () => "",
      });
      act(() => {
        window.dispatchEvent(event);
      });
      expect(onReadImageInput, JSON.stringify(override)).not.toHaveBeenCalled();
      expect(event.defaultPrevented, JSON.stringify(override)).toBe(false);
      act(() => root.unmount());
      mounted.pop();
    }
  });

  it("Ctrl+V of a copied web picture (HTML <img>, no file) is also handed over", () => {
    const onReadImageInput = vi.fn();
    mount(<NoteDetail {...(detailProps({ onReadImageInput }) as never)} />);
    const event = clipboardEvent("paste", {
      files: [],
      items: [],
      getData: (kind: string) => (kind === "text/html" ? '<img src="https://cdn.example.com/pic.png">' : ""),
    });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(onReadImageInput).toHaveBeenCalledTimes(1);
    expect(onReadImageInput.mock.calls[0][0].html).toContain("<img");
  });

  it("dragging over the read view highlights the pane, and dropping an <img> HTML fragment uploads it", () => {
    const onReadImageInput = vi.fn();
    const { container } = mount(<NoteDetail {...(detailProps({ onReadImageInput }) as never)} />);
    const pane = container.querySelector("[data-sn2='detail-pane']") as HTMLElement;
    const html = '<img src="https://cdn.example.com/pic.png">';
    const dt = plainDrag({ html, types: ["text/html", "text/uri-list"] });
    act(() => {
      pane.dispatchEvent(dragEvent("dragenter", dt));
      pane.dispatchEvent(dragEvent("dragover", dt));
    });
    expect(container.querySelector("[data-sn2='read-drop-overlay']")).toBeTruthy();
    const drop = dragEvent("drop", dt);
    act(() => {
      pane.dispatchEvent(drop);
    });
    expect(drop.defaultPrevented).toBe(true);
    expect(container.querySelector("[data-sn2='read-drop-overlay']")).toBeNull();
    expect(onReadImageInput).toHaveBeenCalledTimes(1);
    expect(onReadImageInput.mock.calls[0][0]).toMatchObject({ files: [], html });
  });

  it("dropping an image file from a folder also uploads it", () => {
    const onReadImageInput = vi.fn();
    const { container } = mount(<NoteDetail {...(detailProps({ onReadImageInput }) as never)} />);
    const pane = container.querySelector("[data-sn2='detail-pane']") as HTMLElement;
    const file = fakeImage("folder-drag.jpg", "image/jpeg");
    const dt = plainDrag({ files: [file], types: ["Files"] });
    act(() => {
      pane.dispatchEvent(dragEvent("dragenter", dt));
      pane.dispatchEvent(dragEvent("drop", dt));
    });
    expect(onReadImageInput).toHaveBeenCalledTimes(1);
    const arg = onReadImageInput.mock.calls[0][0] as { files: File[] };
    expect(arg.files[0].name).toBe("folder-drag.jpg");
  });

  it("a plain text drag gets no drop highlight and no upload", () => {
    const onReadImageInput = vi.fn();
    const { container } = mount(<NoteDetail {...(detailProps({ onReadImageInput }) as never)} />);
    const pane = container.querySelector("[data-sn2='detail-pane']") as HTMLElement;
    const dt = plainDrag({ html: "<p>hello</p>", types: ["text/html", "text/plain"] });
    act(() => {
      pane.dispatchEvent(dragEvent("dragenter", dt));
      pane.dispatchEvent(dragEvent("dragover", dt));
    });
    expect(container.querySelector("[data-sn2='read-drop-overlay']")).toBeNull();
    act(() => {
      pane.dispatchEvent(dragEvent("drop", dt));
    });
    expect(onReadImageInput).not.toHaveBeenCalled();
  });

  it("paints an immediate local preview at the end of the note while an upload is in flight", () => {
    const detail = makeDetail();
    const { container } = mount(
      <NoteDetail
        {...(detailProps({
          detail,
          readUploadPreviews: [{ id: "p1", noteId: detail.id, url: "blob:instant-preview", name: "shot.png" }],
        }) as never)}
      />,
    );
    const preview = container.querySelector("[data-sn2='read-upload-preview']");
    expect(preview).toBeTruthy();
    expect(preview?.querySelector("img")?.getAttribute("src")).toBe("blob:instant-preview");
    expect(preview?.textContent).toContain("업로드 중");
  });
});

describe("code block copy button", () => {
  it("renders a copy button on every fenced code block and copies with the Clipboard API", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const md = ["```text", "프롬프트 원문입니다.", "둘째 줄", "```"].join("\n");
    const { container } = mount(<MarkdownView content={md} codeLabels={{ copy: "복사", copied: "복사됨", failed: "복사 실패" }} />);
    const block = container.querySelector("[data-sn2='code-block']");
    expect(block).toBeTruthy();
    expect(block?.querySelector("pre code")?.textContent).toBe("프롬프트 원문입니다.\n둘째 줄");
    const button = block?.querySelector("button") as HTMLButtonElement;
    expect(button.textContent).toContain("복사");
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith("프롬프트 원문입니다.\n둘째 줄");
    expect(button.textContent).toContain("복사됨");
  });

  it("falls back to the selection copy when the Clipboard API is unavailable or refuses", async () => {
    const execCommand = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
      configurable: true,
    });
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    const { container } = mount(<MarkdownView content={"```js\nconsole.log(1)\n```"} />);
    const button = container.querySelector("[data-sn2='code-block'] button") as HTMLButtonElement;
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(button.textContent).toContain("Copied");
  });

  it("says 복사 실패 when both copy paths fail", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    Object.defineProperty(document, "execCommand", { value: undefined, configurable: true });
    const { container } = mount(
      <MarkdownView content={"```text\nhi\n```"} codeLabels={{ copy: "복사", copied: "복사됨", failed: "복사 실패" }} />,
    );
    const button = container.querySelector("[data-sn2='code-block'] button") as HTMLButtonElement;
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(button.textContent).toContain("복사 실패");
  });

  it("leaves mermaid/svg/d2/html blocks to their own renderers", () => {
    const { container } = mount(<MarkdownView content={"```mermaid\ngraph TD\nA-->B\n```"} codeLabels={{ copy: "복사", copied: "복사됨" }} />);
    // The lazy mermaid chunk is not awaited here; what matters is that this path is not CodeBlock.
    expect(container.querySelector("[data-sn2='code-block']")).toBeNull();
  });
});

describe("draft-store history wiring", () => {
  it("undoes a programmatic insert (image paste), then a typed line, and redoes them", () => {
    setDraftText("edit", "# 메모\n\n본문", "reset");
    // 1) image paste: placeholder, then the uploaded markdown (same group = one step)
    const group = beginDraftGroup("edit");
    setDraftText("edit", getDraftText("edit") + "\n\n![image](pending://j1)");
    setDraftText("edit", getDraftText("edit").replace("pending://j1", "/api/v1/files/1.png"));
    endDraftGroup("edit", group);
    // 2) typing
    setDraftText("edit", getDraftText("edit") + "!", "typing");
    expect(getDraftText("edit")).toBe("# 메모\n\n본문\n\n![image](/api/v1/files/1.png)!");
    expect(draftHistoryDepth("edit")).toEqual({ past: 2, future: 0 });

    let r = undoDraftText("edit");
    expect(r?.text).toBe("# 메모\n\n본문\n\n![image](/api/v1/files/1.png)");
    expect(r?.caret).toBe(r?.text.length);
    r = undoDraftText("edit");
    expect(r?.text).toBe("# 메모\n\n본문");
    expect(undoDraftText("edit")).toBeNull();
    r = redoDraftText("edit");
    expect(r?.text).toBe("# 메모\n\n본문\n\n![image](/api/v1/files/1.png)");
    expect(getDraftText("edit")).toBe(r?.text);
    expect(redoDraftText("edit")?.text.endsWith("!")).toBe(true);
  });

  it("a reset (opening another note) empties the history instead of becoming an undo step", () => {
    setDraftText("edit", "첫 번째 메모", "reset");
    setDraftText("edit", "첫 번째 메모 수정", "typing");
    setDraftText("edit", "두 번째 메모", "reset");
    expect(draftHistoryDepth("edit")).toEqual({ past: 0, future: 0 });
    expect(undoDraftText("edit")).toBeNull();
    expect(getDraftText("edit")).toBe("두 번째 메모");
  });
});
