// @vitest-environment jsdom
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoteComposer } from "../web/src/components/NoteComposer";
import { NoteDetail } from "../web/src/components/NoteDetail";
import { createTranslator } from "../web/src/i18n";
import { detailProps } from "./qa-note-detail-fixture";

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

function renderDetail(overrides: Record<string, unknown> = {}) {
  const { container } = mount(<NoteDetail {...(detailProps(overrides) as never)} />);
  const toolbar = container.querySelector('[data-toolbar-primary="pin"]')!.parentElement!;
  const buttons = Array.from(toolbar.querySelectorAll("button"));
  return { container, toolbar, buttons };
}

describe("모바일 상세 툴바", () => {
  it("더보기 없이 아홉 버튼을 한 줄에 순서대로 표시한다", () => {
    const { container, toolbar, buttons } = renderDetail({ detailShareState: "public" });
    expect(container.querySelector(`button[aria-label="${t("note.more")}"], dialog, [role="dialog"]`)).toBeNull();
    expect(toolbar.className).not.toMatch(/overflow-x|flex-wrap/);
    const labels = [
      t("note.pin"), t("note.copy"), t("note.copyHtml"), t("note.edit"), t("share.liveLink") + " · " + t("share.button"),
      t("note.archive"), t("history.title"), t("note.insightRun"), t("note.delete"),
    ];
    expect(buttons.map(btn => btn.getAttribute("aria-label"))).toEqual(labels);
    expect(buttons.map(btn => btn.title)).toEqual(labels.map((label, i) => i === 4 ? t("share.toolbarOnTitle") : label));
    for (const btn of buttons) {
      expect(btn.className).toContain("h-10 w-10 sm:h-11 sm:w-11");
      expect(btn.parentElement).toBe(toolbar);
      btn.focus();
      expect(document.activeElement).toBe(btn);
      expect(btn.className).not.toContain("hidden");
    }
    expect(buttons.map(btn => btn.dataset.toolbarPrimary).filter(Boolean)).toEqual(["pin", "copy", "edit", "share"]);
    expect(container.querySelectorAll("button[data-share-state]")).toHaveLength(1);
  });

  it.each(["unknown", "public", "private"])("%s 공유 버튼의 표시와 폭을 유지한다", detailShareState => {
    const { buttons } = renderDetail({ detailShareState });
    expect(buttons).toHaveLength(9);
    expect(buttons[4].dataset.shareState).toBe(detailShareState);
    expect(buttons[4].textContent).toBe(detailShareState === "unknown" ? "?" : "");
    expect(buttons[4].style.color).toBe(detailShareState === "public" ? "var(--success-text)" : "var(--muted)");
    expect(buttons[4].classList.contains("w-10")).toBe(true);
  });

  it("상단에서 HTML을 복사하고 삭제 확인을 연다", async () => {
    const copyText = vi.fn(async () => true);
    const setDeleteOpen = vi.fn();
    const { buttons } = renderDetail({ copyText, setDeleteOpen });
    await act(async () => buttons[2].click());
    expect(copyText).toHaveBeenCalledWith(expect.stringMatching(/<h1[^>]*>테스트 메모<\/h1>/));
    act(() => buttons[8].click());
    expect(setDeleteOpen).toHaveBeenCalledWith(true);
  });

  it("읽기 전용이고 본문을 기다리는 동안 공유와 기록만 활성화한다", () => {
    const { buttons } = renderDetail({ readOnly: true, detailBodyPending: true });
    expect(buttons.map(btn => btn.disabled)).toEqual([true, true, true, true, false, true, false, true, true]);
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
