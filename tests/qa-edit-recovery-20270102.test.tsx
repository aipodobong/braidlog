// @vitest-environment jsdom
import { getDraftText, setDraftText } from "../web/src/lib/draft-store";
import { readEditRecovery, saveEditRecovery } from "../web/src/lib/edit-recovery";
import { act, useState } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  setDraftText("edit", "", "reset");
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

const detail = makeDetail();
const read = () => readEditRecovery(location.origin, "actor", detail.id);
function seed(baseVersion = detail.version) {
  saveEditRecovery({
    workspaceId: location.origin, identityId: "actor", memoId: detail.id,
    content: "복구할 본문", folder: "초안 폴더", baseVersion, updatedAt: Date.now(),
  });
}

function Pane({ note = detail, ...overrides }: { note?: MemoDetail; [key: string]: unknown }) {
  const [editing, setEditing] = useState(false);
  const [editFolder, setEditFolder] = useState("");
  const [editConflict, setEditConflict] = useState(null);
  const props = detailProps({
    identityId: "actor", detail: note, editing, setEditing, editFolder, setEditFolder,
    editConflict, setEditConflict, ...overrides,
  });
  return <NoteDetail {...(props as never)} />;
}

function click(label: string) {
  const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
  expect(button, label).toBeTruthy();
  act(() => button!.click());
}
function edit() {
  act(() => document.querySelector<HTMLButtonElement>('[data-toolbar-primary="edit"]')!.click());
}
function typeDraft(text: string) {
  act(() => { setDraftText("edit", text); });
}

describe("메모 수정 복구", () => {
  it("같은 버전의 본문과 폴더를 복구한다", () => {
    seed();
    const { container } = mount(<Pane />);
    expect(container.textContent).toContain(t("editRecovery.restorePrompt"));
    expect(container.textContent).toContain(t("editRecovery.discard"));
    click(t("editRecovery.restore"));
    expect(getDraftText("edit")).toBe("복구할 본문");
    expect(container.querySelector("textarea")?.value).toBe("복구할 본문");
    expect(container.querySelector("input")?.value).toBe("초안 폴더");
  });

  it("버전이 다르면 비교만 열고 유지한 초안의 버전을 바꾸지 않는다", () => {
    seed(2);
    const save = vi.fn();
    const { container } = mount(<Pane handleSaveEdit={save} />);
    expect(container.textContent).toContain(t("editRecovery.conflictPrompt"));
    click(t("editRecovery.compare"));
    expect(container.textContent).toContain(t("note.conflictTitle"));
    expect(getDraftText("edit")).toBe("복구할 본문");
    click(t("note.cancel"));
    click(t("editRecovery.keepDraft"));
    expect(read()?.baseVersion).toBe(2);
    expect(save).not.toHaveBeenCalled();
  });

  it("메모를 바꾸면 배너를 갱신하고 폐기하면 삭제한다", () => {
    seed();
    const { root, container } = mount(<Pane />);
    act(() => root.render(<Pane note={makeDetail({ id: "other" })} />));
    expect(container.textContent).not.toContain(t("editRecovery.restorePrompt"));
    act(() => root.render(<Pane />));
    click(t("editRecovery.discard"));
    expect(read()).toBeNull();
    expect(container.textContent).not.toContain(t("editRecovery.restorePrompt"));
  });

  it("변경이 없으면 바로 닫고 변경이 있으면 유지, 재편집, 폐기가 가능하다", () => {
    const { container } = mount(<Pane />);
    edit();
    click(t("note.cancel"));
    expect(container.textContent).not.toContain(t("editRecovery.unsavedTitle"));
    expect(container.querySelector('[data-toolbar-primary="edit"]')?.getAttribute("aria-pressed")).toBe("false");
    edit();
    typeDraft("변경");
    click(t("note.cancel"));
    expect(container.textContent).toContain(t("editRecovery.unsavedTitle"));
    expect(container.textContent).toContain(t("editRecovery.save"));
    click(t("editRecovery.keepDraft"));
    expect(read()?.content).toBe("변경");
    expect(container.textContent).toContain(t("editRecovery.restorePrompt"));
    edit();
    expect(getDraftText("edit")).toBe("변경");
    click(t("note.cancel"));
    click(t("editRecovery.discard"));
    expect(read()).toBeNull();
    expect(getDraftText("edit")).toBe(detail.content_md);
  });

  it("폴더만 변경해도 취소 시 저장할 수 있다", () => {
    const save = vi.fn();
    setDraftText("edit", detail.content_md, "reset");
    mount(<Pane editing editFolder="new" handleSaveEdit={save} />);
    click(t("note.cancel"));
    click(t("editRecovery.save"));
    expect(save).toHaveBeenCalledOnce();
  });

  it("보관이 비활성화된 경우 초안 유지에 실패해도 편집기를 닫지 않는다", () => {
    localStorage.setItem("sn2.editRecovery.off", "1");
    const showToast = vi.fn();
    const { container } = mount(<Pane showToast={showToast} />);
    edit();
    typeDraft("남길 본문");
    click(t("note.cancel"));
    click(t("editRecovery.keepDraft"));
    expect(showToast).toHaveBeenCalledWith(t("editRecovery.keepFailed"));
    expect(container.querySelector("textarea")?.value).toBe("남길 본문");
    expect(read()).toBeNull();
  });

  it("편집 도중 재조회된 최신 버전은 비교 없이 저장하지 않는다", () => {
    const save = vi.fn();
    const { root, container } = mount(<Pane handleSaveEdit={save} />);
    edit();
    typeDraft("내 수정");
    act(() => root.render(<Pane note={makeDetail({ version: 4, content_md: "다른 수정" })} handleSaveEdit={save} />));
    click(t("note.editSave"));
    expect(save).not.toHaveBeenCalled();
    expect(container.textContent).toContain(t("note.conflictTitle"));
    click(t("note.conflictUseMine"));
    click(t("note.editSave"));
    expect(save).toHaveBeenCalledOnce();
  });

  it("자동 복구가 꺼져 있으면 미저장 상태를 표시한다", () => {
    vi.useFakeTimers();
    localStorage.setItem("sn2.editRecovery.off", "1");
    const { container } = mount(<Pane />);
    edit();
    typeDraft("수정");
    act(() => vi.advanceTimersByTime(500));
    expect(container.textContent).toContain(t("editRecovery.notSaved"));
    expect(read()).toBeNull();
  });

  it("500ms 지연 저장, 숨김과 pagehide 즉시 저장, 버전 고정, 원복 삭제", () => {
    vi.useFakeTimers();
    const { root } = mount(<Pane />);
    edit();
    typeDraft("one");
    act(() => vi.advanceTimersByTime(499));
    expect(read()).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(read()?.content).toBe("one");
    typeDraft("two");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(read()?.content).toBe("two");
    act(() => root.render(<Pane note={makeDetail({ version: 4 })} />));
    typeDraft("three");
    window.dispatchEvent(new Event("pagehide"));
    expect(read()).toMatchObject({ content: "three", baseVersion: 3 });
    typeDraft(detail.content_md);
    act(() => vi.advanceTimersByTime(500));
    expect(read()).toBeNull();
  });
});
