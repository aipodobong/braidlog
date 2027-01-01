// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DetailTitle } from "../web/src/App";
import { NoteDetail } from "../web/src/components/NoteDetail";
import { NoteFeed } from "../web/src/components/NoteFeed";
import { createTranslator } from "../web/src/i18n";
import { clearEditRecovery, saveEditRecovery } from "../web/src/lib/edit-recovery";
import { detailProps } from "./qa-note-detail-fixture";

const t = createTranslator("ko");
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("상단과 문서 제목에서 사진 마크다운을 지우고 상세 종료 시 기본 제목을 복원한다", () => {
  const render = (title: string) => act(() => root.render(<DetailTitle title={title} photoMemo={t("note.photoMemo")} />));
  render("![Screenshot_20270102_021526_Cha](https://example.org/photo.png)");
  expect(host.querySelector("[data-detail-title]")?.textContent).toBe("사진 메모");
  expect(document.title).toBe("사진 메모");
  render("회의 [[기록]]");
  expect(document.title).toBe("회의 [[기록]]");
  act(() => root.render(null));
  expect(document.title).toBe("Braidlog — Shared Living Memory for Humans & AI Agents");
});

it.each([false, true])("복구 안내 아래 폐기와 복구 또는 비교 버튼을 오른쪽에 정렬한다 (충돌 %s)", conflict => {
  const props = detailProps();
  const workspaceId = location.origin;
  const memoId = props.detail.id;
  saveEditRecovery({
    workspaceId, memoId, identityId: "local", content: "초안", folder: "", updatedAt: Date.now(),
    baseVersion: props.detail.version - Number(conflict),
  });
  try {
    act(() => root.render(<NoteDetail {...(props as never)} />));
    const prompt = host.querySelector('[role="status"][aria-live="polite"] > p')!;
    expect(prompt.textContent).toBe(t(conflict ? "editRecovery.conflictPrompt" : "editRecovery.restorePrompt"));
    const row = prompt.nextElementSibling!;
    expect(row.classList.contains("justify-end")).toBe(true);
    expect(row.classList.contains("gap-2")).toBe(true);
    const buttons = Array.from(row.querySelectorAll("button"));
    expect(buttons.map(btn => btn.textContent)).toEqual(["폐기", conflict ? t("editRecovery.compare") : "복구"]);
    expect(buttons[1].className).toContain("text-[var(--accent-soft-text)]");
    act(() => buttons[0].click());
    expect(host.contains(prompt)).toBe(false);
  } finally {
    clearEditRecovery(workspaceId, "local", memoId);
  }
});

it("공개 필터 네 개 중 선택된 탭에만 밑줄을 표시한다", () => {
  const props = {
    t, locale: "ko", items: [], visibleItems: [], viewMode: "list", folderPaths: [], folderFilter: null,
    search: "", scope: "shared", visibilityFilter: "blog", setVisibilityFilter: vi.fn(),
  };
  act(() => root.render(<NoteFeed {...(props as never)} />));
  const group = host.querySelector(`[role="group"][aria-label="${t("nav.shared")}"]`)!;
  expect(group.className).not.toContain("flex-wrap");
  const tabs = Array.from(group.querySelectorAll("button"));
  expect(tabs.map(tab => tab.textContent)).toEqual(["전체", "링크 공개", "블로그 발행", "발행 예약"]);
  tabs.forEach((tab, i) => {
    expect(tab.classList.contains("h-8")).toBe(true);
    expect(tab.className).not.toMatch(/min-h-\[44px\]|rounded-full/);
    expect(tab.getAttribute("aria-pressed")).toBe(String(i === 2));
    expect(!!tab.querySelector('[aria-hidden="true"][class~="h-0.5"]')).toBe(i === 2);
  });
});

it("링크 만료와 미확인 배지를 표시하고 미확인 경고는 한 번만 표시한다", () => {
  const items = ["unknown", "expired"].map(link => ({
    id: link, title: "Example", tags: [], summary_l0: "", updated_at: new Date().toISOString(),
    visibility: { link, blog: link === "unknown" ? "unknown" : "none" },
  }));
  const props = { t, locale: "ko", items, visibleItems: items, viewMode: "list", folderPaths: [],
    folderFilter: null, search: "", scope: "all", visibilityFilter: "public" };
  act(() => root.render(<NoteFeed {...(props as never)} />));
  expect(host.textContent?.split("⚠ " + t("visibility.unknown"))).toHaveLength(2);
  expect(host.textContent).toContain("⏳ " + t("visibility.linkExpired"));
});
