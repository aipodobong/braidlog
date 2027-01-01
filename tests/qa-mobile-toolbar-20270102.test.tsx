// @vitest-environment jsdom
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoteComposer } from "../web/src/components/NoteComposer";
import { NoteDetail } from "../web/src/components/NoteDetail";
import { createTranslator } from "../web/src/i18n";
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

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  vi.restoreAllMocks();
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
    openShare: () => {},
    detailShareState: "unknown",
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


function renderDetail(overrides: Record<string, unknown> = {}) {
  const { container } = mount(<NoteDetail {...(detailProps(overrides) as never)} />);
  const more = container.querySelector<HTMLButtonElement>(`button[aria-label="${t("note.more")}"]`)!;
  const sheet = () => container.querySelector<HTMLElement>('[role="dialog"]');
  const open = () => {
    act(() => more.click());
    return sheet()!;
  };
  return { container, more, sheet, open };
}

describe("모바일 상세 툴바", () => {
  it("핵심 네 버튼의 순서와 크기, 단일 공유 아이콘을 유지한다", () => {
    const { container, more, open } = renderDetail({ detailShareState: "public" });
    const primary = Array.from(container.querySelectorAll<HTMLButtonElement>("button[data-toolbar-primary]"));
    expect(primary.map(btn => btn.dataset.toolbarPrimary)).toEqual(["edit", "copy", "share", "pin"]);
    for (const btn of [...primary, more]) expect(btn.className).toContain("h-11 w-11");
    expect(more.parentElement!.className).not.toContain("overflow-x-auto");
    const share = primary[2];
    expect(share.dataset.shareState).toBe("public");
    expect(share.getAttribute("aria-pressed")).toBe("true");
    expect(share.getAttribute("aria-label")).toBe(t("share.toolbarOn"));
    expect(share.title).toBe(t("share.toolbarOnTitle"));
    expect(share.style.color).toBe("var(--success-text)");
    expect(share.style.backgroundColor).toBe("");
    expect(share.classList.contains("border-transparent")).toBe(true);
    expect(container.querySelectorAll("button[data-share-state]")).toHaveLength(1);
    open();
    expect(container.querySelectorAll("button[data-share-state]")).toHaveLength(1);
  });

  it("더보기에서 HTML을 복사하고 삭제 확인을 연다", async () => {
    const copyText = vi.fn(async () => true);
    const setDeleteOpen = vi.fn();
    const { more, sheet, open } = renderDetail({ copyText, setDeleteOpen });
    expect(more.title).toBe(t("note.more"));
    expect(more.getAttribute("aria-haspopup")).toBe("dialog");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(sheet()).toBeNull();
    const dialog = open();
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-label")).toBe(t("note.moreSheet"));
    const items = Array.from(dialog.querySelectorAll("button"));
    expect(items.map(item => item.textContent)).toEqual([
      t("note.copyHtml"), t("note.archive"), t("history.title"), t("note.insightRun"), t("note.delete"),
    ]);
    for (const item of items) expect(item.classList.contains("min-h-11")).toBe(true);
    expect(document.activeElement).toBe(items[0]);
    await act(async () => items[0].click());
    expect(copyText).toHaveBeenCalledWith(expect.stringMatching(/<h1[^>]*>테스트 메모<\/h1>/));
    expect(sheet()).toBeNull();
    const remove = open().querySelectorAll("button")[4];
    act(() => remove.click());
    expect(setDeleteOpen).toHaveBeenCalledWith(true);
    expect(sheet()).toBeNull();
  });

  it("Escape와 배경 클릭으로 닫으면 더보기로 포커스가 돌아간다", () => {
    const { more, sheet, open } = renderDetail();
    open();
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(more);
    const dialog = open();
    act(() => dialog.click());
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("읽기 전용이고 본문을 기다리는 동안 기록만 활성화한다", () => {
    const { open } = renderDetail({ readOnly: true, detailBodyPending: true });
    const items = Array.from(open().querySelectorAll("button"));
    expect(items.map(btn => btn.disabled)).toEqual([true, true, false, true, true]);
    expect(document.activeElement).toBe(items[2]);
  });

  it.each(["public", "private", "unknown"])("%s 메모 편집 시 공개 여부에 맞게 안내한다", detailShareState => {
    const { container } = renderDetail({ editing: true, detailShareState });
    const statuses = Array.from(container.querySelectorAll('[role="status"]'));
    expect(statuses.some(el => el.textContent === t("note.publicEditNotice"))).toBe(detailShareState === "public");
  });

  it("작성 제출 버튼은 44px 정사각형이다", () => {
    const noop = () => {};
    const { container } = mount(
      <NoteComposer
        t={t} readOnly={false} demoMode={false} blobEnabled uploading={false} submitting={false}
        composerFolder="" setComposerFolder={noop} folderPaths={[]} composerTab="write" setComposerTab={noop}
        composerFull={false} setComposerFull={noop} draftRef={{ current: null }}
        keepOriginal={false} setKeepOriginal={noop} handleCreate={noop}
        handleEditorPaste={noop} handleEditorDrop={noop} runToolbarAction={noop}
        pickEditorFile={noop} handleWikiClick={noop} setLightbox={noop}
      />,
    );
    const submit = container.querySelector(`button[aria-label="${t("composer.submit")}"]`);
    expect(submit?.className).toContain("h-11 w-11");
  });
});
