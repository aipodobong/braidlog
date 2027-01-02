// @vitest-environment jsdom
/**
 * 2026-12-29 — the edit screen draws standalone `![alt](url)` lines as real pictures in place.
 *
 * Rendered behaviour (jsdom) rather than source text:
 *   1. a note with an image line opens the block editor — text chunk textareas around a picture
 *      card whose <img> is at the exact place the line sits — while a plain note keeps the one
 *      textarea it always had;
 *   2. deleting a card removes its line, Ctrl+Z puts it back byte-for-byte, caption edits and
 *      the 원문 toggle rewrite only that line, and 교체 uploads a new picture and swaps the URL;
 *   3. an unsafe target (`javascript:`) is never drawn, a fenced code block never becomes a card,
 *      and a third-party picture waits for a click before it is fetched;
 *   4. the block editor answers the toolbar/paste caret bridge in whole-body offsets.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InlineImageEditor } from "../web/src/components/InlineImageEditor";
import { NoteDetail } from "../web/src/components/NoteDetail";
import { createTranslator } from "../web/src/i18n";
import { getDraftText, setDraftText, useDraftText } from "../web/src/lib/draft-store";
import { getEditSelectionGlobal, setEditSelectionGlobal } from "../web/src/lib/edit-selection-bridge";
import type { MemoDetail } from "../web/src/types";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const t = createTranslator("ko");
const IMG = "/api/v1/files/ad37308d-6284-4403-99f8-4ca1429bf7f2-diagram.jpg";
const BODY = `앞 글\n\n![구성도](${IMG})\n\n뒷 글`;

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
  setDraftText("edit", "", "reset");
  vi.restoreAllMocks();
});

function click(el: Element | null) {
  expect(el).toBeTruthy();
  act(() => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

/** React tracks the value through the prototype setter; set it natively then fire input. */
function typeInto(el: Element | null, value: string) {
  expect(el).toBeTruthy();
  const node = el as HTMLInputElement | HTMLTextAreaElement;
  const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  act(() => {
    setter?.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function keyDown(target: EventTarget, init: KeyboardEventInit) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });
}

const noop = () => {};

/** The block editor wired to the real draft store, as `NoteDetail`'s EditBody does. */
function EditorHarness({
  replaceImage,
  onImageClick,
}: {
  replaceImage?: (file: File) => Promise<string | null>;
  onImageClick?: (src: string, alt: string) => void;
}) {
  const [draft, setDraft] = useDraftText("edit");
  return (
    <InlineImageEditor
      t={t}
      draft={draft}
      setDraft={setDraft}
      onPaste={noop}
      onDrop={noop}
      onImageClick={onImageClick}
      replaceImage={replaceImage}
    />
  );
}

describe("inline image editor — the picture sits where the line sits", () => {
  it("renders text chunks around the picture card, in document order", () => {
    setDraftText("edit", BODY, "reset");
    const { container } = mount(<EditorHarness />);
    const editor = container.querySelector("[data-sn2='inline-image-editor']");
    expect(editor).toBeTruthy();
    const kids = Array.from(editor!.children);
    expect(kids.map((el) => el.tagName)).toEqual(["TEXTAREA", "DIV", "TEXTAREA"]);
    const areas = Array.from(editor!.querySelectorAll("textarea")).map((el) => el.value);
    expect(areas).toEqual(["앞 글", "뒷 글"]);
    const img = editor!.querySelector("[data-sn2='inline-image-card'] img") as HTMLImageElement;
    expect(img).toBeTruthy();
    expect(img.getAttribute("src")).toBe(IMG);
    expect(img.getAttribute("alt")).toBe("구성도");
    const caption = editor!.querySelector("[data-sn2='inline-image-caption']") as HTMLInputElement;
    expect(caption.value).toBe("구성도");
  });

  it("opens the lightbox for the picture on click", () => {
    const onImageClick = vi.fn();
    setDraftText("edit", BODY, "reset");
    const { container } = mount(<EditorHarness onImageClick={onImageClick} />);
    click(container.querySelector("[data-sn2='inline-image-card'] img"));
    expect(onImageClick).toHaveBeenCalledWith(IMG, "구성도");
  });

  it("shows a broken-image notice when the picture fails to load", () => {
    setDraftText("edit", BODY, "reset");
    const { container } = mount(<EditorHarness />);
    const img = container.querySelector("[data-sn2='inline-image-card'] img") as HTMLImageElement;
    act(() => {
      img.dispatchEvent(new Event("error"));
    });
    const broken = container.querySelector("[data-state='broken']");
    expect(broken).toBeTruthy();
    expect(broken?.textContent).toContain("이미지를 불러오지 못했습니다");
    // The controls stay: the reader can still replace or delete the dead picture.
    expect(container.querySelector("[data-sn2='inline-image-delete']")).toBeTruthy();
  });

  it("never draws a fenced code block's image line as a card", () => {
    setDraftText("edit", "```md\n![예시](/api/v1/files/example.png)\n```\n\n![진짜](" + IMG + ")", "reset");
    const { container } = mount(<EditorHarness />);
    const cards = container.querySelectorAll("[data-sn2='inline-image-card']");
    expect(cards).toHaveLength(1);
    expect(cards[0].getAttribute("data-image-src")).toBe(IMG);
    expect(container.querySelector("textarea")?.value).toContain("![예시]");
  });

  it("does not auto-fetch a third-party picture — a click loads it through the proxy", () => {
    setDraftText("edit", "![remote](https://cdn.example.com/pic.png)", "reset");
    const { container } = mount(<EditorHarness />);
    expect(container.querySelector("[data-sn2='inline-image-card'] img")).toBeNull();
    const chip = container.querySelector("[data-sn2='inline-image-card'] button") as HTMLButtonElement;
    expect(chip.textContent).toContain("외부 이미지 불러오기");
    click(chip);
    const img = container.querySelector("[data-sn2='inline-image-card'] img") as HTMLImageElement;
    expect(img).toBeTruthy();
    expect(img.getAttribute("src")).toBe(
      `/api/v1/proxy/image?url=${encodeURIComponent("https://cdn.example.com/pic.png")}`,
    );
  });
});

describe("inline image editor — delete, caption, source, replace, undo", () => {
  it("deleting a card removes its line and Ctrl+Z brings the exact original back", () => {
    setDraftText("edit", BODY, "reset");
    const { container } = mount(<EditorHarness />);
    click(container.querySelector("[data-sn2='inline-image-delete']"));
    expect(getDraftText("edit")).toBe("앞 글\n\n뒷 글");
    expect(container.querySelector("[data-sn2='inline-image-card']")).toBeNull();

    // The editor put focus back on the text where the picture was; Ctrl+Z there undoes the delete.
    const active = document.activeElement as HTMLElement | null;
    keyDown(active && active.tagName === "TEXTAREA" ? active : document.body, {
      key: "z",
      code: "KeyZ",
      ctrlKey: true,
    });
    expect(getDraftText("edit")).toBe(BODY);
    expect(container.querySelector("[data-sn2='inline-image-card'] img")).toBeTruthy();
  });

  it("Ctrl+Z after a delete also works with nothing focused (context-menu undo path)", () => {
    setDraftText("edit", BODY, "reset");
    const { container } = mount(<EditorHarness />);
    click(container.querySelector("[data-sn2='inline-image-delete']"));
    expect(getDraftText("edit")).toBe("앞 글\n\n뒷 글");
    (document.activeElement as HTMLElement | null)?.blur?.();
    keyDown(document.body, { key: "z", code: "KeyZ", ctrlKey: true });
    expect(getDraftText("edit")).toBe(BODY);
  });

  it("editing the caption rewrites only the alt text, keeping the URL", () => {
    setDraftText("edit", BODY, "reset");
    const { container } = mount(<EditorHarness />);
    typeInto(container.querySelector("[data-sn2='inline-image-caption']"), "새 구성도");
    expect(getDraftText("edit")).toBe(`앞 글\n\n![새 구성도](${IMG})\n\n뒷 글`);
    expect(container.querySelector("[data-sn2='inline-image-card'] img")?.getAttribute("alt")).toBe("새 구성도");
  });

  it("원문 toggle shows the raw Markdown line and direct edits update the draft", () => {
    setDraftText("edit", BODY, "reset");
    const { container } = mount(<EditorHarness />);
    expect(container.querySelector("[data-sn2='inline-image-raw']")).toBeNull();
    click(container.querySelector("[data-sn2='inline-image-source']"));
    const raw = container.querySelector("[data-sn2='inline-image-raw']") as HTMLTextAreaElement;
    expect(raw.value).toBe(`![구성도](${IMG})`);
    typeInto(raw, "![바뀐 캡션](https://cdn.example.com/a.png)");
    expect(getDraftText("edit")).toBe("앞 글\n\n![바뀐 캡션](https://cdn.example.com/a.png)\n\n뒷 글");
  });

  it("교체 uploads a new picture and swaps only the URL of that line", async () => {
    setDraftText("edit", BODY, "reset");
    const replaceImage = vi.fn(async () => "/api/v1/files/new-picture.webp");
    const { container } = mount(<EditorHarness replaceImage={replaceImage} />);
    const input = container.querySelector("[data-sn2='inline-image-replace-input']") as HTMLInputElement;
    const file = new File([new Uint8Array([1, 2, 3])], "new.png", { type: "image/png" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(replaceImage).toHaveBeenCalledTimes(1);
    expect(replaceImage).toHaveBeenCalledWith(file);
    expect(getDraftText("edit")).toBe("앞 글\n\n![구성도](/api/v1/files/new-picture.webp)\n\n뒷 글");
    expect(container.querySelector("[data-sn2='inline-image-card'] img")?.getAttribute("src")).toBe(
      "/api/v1/files/new-picture.webp",
    );
  });

  it("keeps the original line when the replacement upload fails", async () => {
    setDraftText("edit", BODY, "reset");
    const replaceImage = vi.fn(async () => null);
    const { container } = mount(<EditorHarness replaceImage={replaceImage} />);
    const input = container.querySelector("[data-sn2='inline-image-replace-input']") as HTMLInputElement;
    Object.defineProperty(input, "files", {
      value: [new File([new Uint8Array([1])], "x.png", { type: "image/png" })],
      configurable: true,
    });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(getDraftText("edit")).toBe(BODY);
  });

  it("typing in a text chunk edits only that chunk, and Ctrl+Z undoes it", () => {
    setDraftText("edit", BODY, "reset");
    const { container } = mount(<EditorHarness />);
    const areas = Array.from(container.querySelectorAll("textarea"));
    areas[0].focus();
    act(() => {
      areas[0].setSelectionRange(2, 2);
    });
    typeInto(areas[0], "앞 글X");
    expect(getDraftText("edit")).toBe(`앞 글X\n\n![구성도](${IMG})\n\n뒷 글`);
    expect(container.querySelectorAll("textarea")[1].value).toBe("뒷 글");
    keyDown(areas[0], { key: "z", code: "KeyZ", ctrlKey: true });
    expect(getDraftText("edit")).toBe(BODY);
    expect(container.querySelectorAll("textarea")[0].value).toBe("앞 글");
  });

  it("does not split the draft on an unsafe image target — it stays text", () => {
    const body = "before\n\n![x](javascript:alert(1))\n\nafter";
    setDraftText("edit", body, "reset");
    // NoteDetail picks the block editor only when there is a renderable image line.
    const { container } = mount(<NoteDetail {...(detailProps({ editing: true, detail: makeDetail({ content_md: body }) }) as never)} />);
    expect(container.querySelector("[data-sn2='inline-image-editor']")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    const area = Array.from(container.querySelectorAll("textarea")).find((el) => el.value === body);
    expect(area).toBeTruthy();
  });
});

describe("inline image editor — toolbar/paste caret bridge", () => {
  it("reports the caret in whole-body offsets and places it back in the right chunk", () => {
    setDraftText("edit", BODY, "reset");
    const { container } = mount(<EditorHarness />);
    const areas = Array.from(container.querySelectorAll("textarea"));
    areas[1].focus();
    act(() => {
      areas[1].setSelectionRange(2, 2);
    });
    const outroStart = BODY.indexOf("뒷 글");
    expect(getEditSelectionGlobal()).toEqual({ start: outroStart + 2, end: outroStart + 2 });

    // The toolbar inserts at the whole-body offset it was given (e.g. a heading at the top chunk).
    setEditSelectionGlobal(3, 3);
    expect(document.activeElement).toBe(areas[0]);
    expect((document.activeElement as HTMLTextAreaElement).selectionStart).toBe(3);
  });

  it("unregisters on unmount so a plain note's textarea answers again", () => {
    setDraftText("edit", BODY, "reset");
    const { root } = mount(<EditorHarness />);
    expect(getEditSelectionGlobal()).not.toBeNull();
    act(() => root.unmount());
    mounted.pop();
    expect(getEditSelectionGlobal()).toBeNull();
  });
});

describe("NoteDetail edit mode wiring", () => {
  it("a note with an image line opens the block editor with the picture rendered", () => {
    setDraftText("edit", BODY, "reset");
    const { container } = mount(
      <NoteDetail {...(detailProps({ editing: true, detail: makeDetail({ content_md: BODY }) }) as never)} />,
    );
    const editor = container.querySelector("[data-sn2='inline-image-editor']");
    expect(editor).toBeTruthy();
    expect(editor!.querySelector("[data-sn2='inline-image-card'] img")?.getAttribute("src")).toBe(IMG);
    expect(Array.from(editor!.querySelectorAll("textarea")).map((el) => el.value)).toEqual(["앞 글", "뒷 글"]);
  });

  it("a plain note keeps the single textarea — the block editor is not mounted", () => {
    const plain = "이미지 없는 평범한 메모\n\n두 번째 문단";
    setDraftText("edit", plain, "reset");
    const { container } = mount(
      <NoteDetail {...(detailProps({ editing: true, detail: makeDetail({ content_md: plain }) }) as never)} />,
    );
    expect(container.querySelector("[data-sn2='inline-image-editor']")).toBeNull();
    const area = Array.from(container.querySelectorAll("textarea")).find((el) => el.value === plain);
    expect(area).toBeTruthy();
  });

  it("the 교체 button is wired to the workspace upload through NoteDetail's replaceImage prop", async () => {
    setDraftText("edit", BODY, "reset");
    const replaceImage = vi.fn(async () => "/api/v1/files/through-note-detail.webp");
    const { container } = mount(
      <NoteDetail
        {...(detailProps({ editing: true, detail: makeDetail({ content_md: BODY }), replaceImage }) as never)}
      />,
    );
    const input = container.querySelector("[data-sn2='inline-image-replace-input']") as HTMLInputElement;
    expect(input).toBeTruthy();
    Object.defineProperty(input, "files", {
      value: [new File([new Uint8Array([9])], "next.jpg", { type: "image/jpeg" })],
      configurable: true,
    });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(replaceImage).toHaveBeenCalledTimes(1);
    expect(getDraftText("edit")).toBe(`앞 글\n\n![구성도](/api/v1/files/through-note-detail.webp)\n\n뒷 글`);
  });

  it("useWorkspace exposes the inline-image upload and the paste handlers read the bridge", () => {
    const ws = readFileSync(resolve(process.cwd(), "web/src/hooks/workspace/useAttachments.ts"), "utf8");
    const actions = readFileSync(resolve(process.cwd(), "web/src/hooks/workspace/useEditorActions.ts"), "utf8");
    expect(ws).toContain("const uploadEditorImageFile = async (file: File)");
    expect(ws).toContain("uploadEditorImageFile,");
    expect(ws).toContain("getEditSelectionGlobal()");
    expect(ws).toContain("setEditSelectionGlobal(");
    expect(actions).toContain("getEditSelectionGlobal()");
    expect(actions).toContain("setEditSelectionGlobal(result.selStart, result.selEnd)");
    const app = readFileSync(resolve(process.cwd(), "web/src/App.tsx"), "utf8");
    expect(app).toContain("replaceImage={uploadEditorImageFile}");
  });
});

function makeDetail(overrides: Partial<MemoDetail> = {}): MemoDetail {
  return {
    id: "note-1",
    title: "테스트 메모",
    content_md: "# 테스트 메모\n\n본문입니다.",
    version: 3,
    last_actor: "유병학",
    updated_at: "2026-12-28T09:00:00.000Z",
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
    replaceImage: undefined,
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
