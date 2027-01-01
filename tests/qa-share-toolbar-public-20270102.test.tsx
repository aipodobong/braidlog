// @vitest-environment jsdom
/**
 * 2027-01-02 — a publicly shared note must look public from the note's own toolbar.
 *
 * The reader pointed at the toolbar's share icon on a public note that looked exactly like a
 * private one. Rendered behaviour (jsdom):
 *   1. a public note's share button carries the emerald active state, aria-pressed + a dot, and
 *      says "공개 중 · 공유 설정" instead of the plain "공유";
 *   2. a private note keeps the neutral grey button with no dot;
 *   3. the button still opens the share dialog, and the hook reads the state when a note opens.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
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
    detailShared: false,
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

function shareButton(container: HTMLElement): HTMLButtonElement {
  const btn = container.querySelector<HTMLButtonElement>("button[data-share-state]");
  expect(btn).toBeTruthy();
  return btn!;
}

describe("NoteDetail toolbar share button marks a public note", () => {
  it("shows the emerald public state and dot on a shared note", () => {
    const { container } = mount(<NoteDetail {...(detailProps({ detailShared: true }) as never)} />);
    const btn = shareButton(container);
    expect(btn.getAttribute("data-share-state")).toBe("public");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(btn.getAttribute("aria-label")).toBe("공개 중 · 공유 설정");
    expect(btn.getAttribute("title")).toContain("공개 중");
    expect(btn.style.backgroundColor).toBe("var(--success-text)");
    expect(btn.querySelector("[data-share-dot='public']")).toBeTruthy();
  });

  it("keeps the neutral grey button with no dot on a private note", () => {
    const { container } = mount(<NoteDetail {...(detailProps({ detailShared: false }) as never)} />);
    const btn = shareButton(container);
    expect(btn.getAttribute("data-share-state")).toBe("private");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(btn.getAttribute("aria-label")).toBe("공유");
    expect(btn.getAttribute("title")).toBe("공유");
    expect(btn.style.color).toBe("var(--muted)");
    expect(btn.querySelector("[data-share-dot='public']")).toBeNull();
  });

  it("still opens the share dialog from the toolbar", () => {
    const openShare = vi.fn();
    const { container } = mount(<NoteDetail {...(detailProps({ detailShared: true, openShare }) as never)} />);
    act(() => {
      shareButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(openShare).toHaveBeenCalledTimes(1);
  });

  it("reads the share state when a note opens and keeps it in step with the dialog", () => {
    const hook = readFileSync(resolve(process.cwd(), "web/src/hooks/useWorkspace.ts"), "utf8");
    // Opening a note asks the share endpoint beside the body (0ms from the list row, then confirmed).
    expect(hook).toContain("const shareRequest = readShareState(id);");
    expect(hook).toContain("setDetailShared(typeof rowShared === \"boolean\" ? rowShared : null);");
    // Toggling inside the share dialog updates the toolbar state at once.
    const modal = readFileSync(resolve(process.cwd(), "web/src/components/Modals.tsx"), "utf8");
    expect(modal).toContain("shareInfo?.shared ? { backgroundColor: \"var(--success-text)\"");
    expect(hook.match(/setDetailShared\(Boolean\(data\.shared\)\)/g)?.length).toBe(2);
  });
});
