// @vitest-environment jsdom
/**
 * 2026-12-18 — one hairline in the sidebar, between the workspace menus and the folder tree.
 *
 * The column had two halves with nothing between them: 전체 메모 · 고정 · 보관함 · 활동 · 그래프 ·
 * 통계 · 문서 뷰어 테스트 on top, then 폴더 starting a few pixels later, so 폴더 read as an eighth
 * menu row that happened to be small and grey. The fix is a single `border-t` in `--border`, the
 * same rule the sidebar already draws above 미분류.
 *
 * The point of these tests is placement, not the class name alone: the rule has to sit *after* the
 * last menu button and *before* the 폴더 heading, exactly once, and it must not turn the gap under
 * it into a second gap (the folder section's own margin shrinks by what the rule adds).
 */
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { Sidebar } from "../web/src/components/Sidebar";
import type { DropProps, SidebarProps } from "../web/src/components/Sidebar";
import { createTranslator } from "../web/src/i18n";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};
const drop: DropProps = { onDragOver: noop, onDragLeave: noop, onDrop: noop };

/** The sidebar with everything a real workspace passes, minus the props a test cares about. */
function props(overrides: Partial<SidebarProps> = {}): SidebarProps {
  return {
    t: createTranslator("ko"),
    locale: "ko",
    setLocale: noop,
    theme: "default",
    setTheme: noop,
    accountMenuOpen: false,
    setAccountMenuOpen: noop,
    accountSub: "none",
    setAccountSub: noop,
    myName: "podobong",
    myRole: "admin",
    signOut: async () => {},
    setPwOpen: noop,
    setPwMsg: noop,
    setPwCurrent: noop,
    setPwNext: noop,
    setPwConfirm: noop,
    openInvite: noop,
    openTrash: noop,
    exportObsidian: noop,
    setImportOpen: noop,
    workspaceTotal: 12,
    totalNotes: 12,
    summaryNotes: 12,
    agentCount: 2,
    humanCount: 1,
    tagsKnown: true,
    allTags: ["메모"],
    tagCounts: new Map([["메모", 3]]),
    scope: "all",
    selectedId: null,
    closeDetail: noop,
    setSearch: noop,
    setSearchText: noop,
    setTagFilter: noop,
    setFolderFilter: noop,
    setActorFilter: noop,
    setScope: noop,
    loadList: noop,
    applyScope: noop,
    openStats: noop,
    goHome: noop,
    folders: [{ folder: "업무", count: 3 }],
    folderPaths: ["업무"],
    foldersLoaded: true,
    folderFilter: null,
    selectFolder: noop,
    collapsedFolders: [],
    toggleFolderCollapse: noop,
    dropTargetProps: () => drop,
    dropFolder: null,
    dragMemoId: null,
    actorOptions: [],
    actorFilter: null,
    selectActor: noop,
    tagFilter: null,
    toggleTag: noop,
    trashDropProps: drop,
    dropTrash: false,
    ...overrides,
  };
}

function mount(node: ReactNode): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  return container;
}

const mountSidebar = (overrides: Partial<SidebarProps> = {}) => mount(<Sidebar {...props(overrides)} />);

/** The 폴더 section: the wrapper whose heading says 폴더 (section > heading > span). */
function folderSection(container: HTMLElement): HTMLElement {
  const label = Array.from(container.querySelectorAll("span")).find((el) => el.textContent === "폴더");
  expect(label).toBeTruthy();
  const heading = label?.parentElement as HTMLElement;
  return heading.parentElement as HTMLElement;
}

describe("2026-12-18 · a hairline between the workspace menus and the folders", () => {
  it("keeps the viewer out of normal navigation and names the account dialog", () => {
    const container = mountSidebar({ accountMenuOpen: true });
    expect(container.querySelector("nav")?.textContent).not.toContain("문서 뷰어 테스트");
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBeTruthy();
  });

  it("draws the rule after 문서 뷰어 테스트 and before the 폴더 heading, exactly once", () => {
    const container = mountSidebar({ showViewerTest: true });
    const nav = container.querySelector("nav") as HTMLElement;
    // The menus end where they are supposed to, so the rule sits under the last one.
    expect(nav.lastElementChild?.textContent).toContain("문서 뷰어 테스트");

    const rule = nav.nextElementSibling as HTMLElement;
    expect(rule).toBeTruthy();
    expect(rule.tagName).toBe("DIV");
    expect(rule.getAttribute("aria-hidden")).toBe("true");
    expect(rule.className).toContain("border-t");
    // The section follows immediately: nothing else may slip between the line and the heading.
    const section = folderSection(container);
    expect(rule.nextElementSibling).toBe(section);
    expect(section.previousElementSibling).toBe(rule);
  });

  it("uses the same hairline as the one above 미분류, in every theme", () => {
    const container = mountSidebar();
    const nav = container.querySelector("nav") as HTMLElement;
    const rule = nav.nextElementSibling as HTMLElement;
    // 1px top border in the page's border token — not the tree line, not an accent colour.
    expect(rule.className).toContain("border-t");
    expect(rule.className).not.toMatch(/border-[blrx]-/);
    expect(rule.style.borderColor).toBe("var(--border)");
    // Full width of the column, the way a section rule reads (미분류 keeps its 6px tree inset).
    expect(rule.style.marginLeft).toBe("");
  });

  it("keeps the gap under the rule the same size as the gap it replaced", () => {
    const container = mountSidebar();
    const nav = container.querySelector("nav") as HTMLElement;
    const rule = nav.nextElementSibling as HTMLElement;
    const section = rule.nextElementSibling as HTMLElement;
    // Above the rule: the old `mt-3 md:mt-2` shape, so the menus do not move.
    expect(rule.className).toContain("mt-2.5");
    expect(rule.className).toContain("md:mt-2");
    // Below it: the folder section no longer adds a full section gap of its own — the rule is
    // the separator, and its two margins together stay in the neighbourhood of the old 12/8px.
    expect(section.className).toContain("mt-1.5");
    expect(section.className).toContain("md:mt-1");
    expect(section.className).not.toContain("mt-3");
    expect(section.className).not.toContain("md:mt-2");
  });

  it("shows a plain 휴지통 menu row in the mobile drawer and keeps the drop zone on desktop", () => {
    // Desktop column: no `onClose`, so the dashed "여기로 끌면 휴지통" drop zone stays.
    const desktop = mountSidebar();
    const desktopTrash = desktop.querySelector("[data-drop-trash='1']") as HTMLElement;
    expect(desktopTrash.className).toContain("border-dashed");
    expect(desktopTrash.textContent).toContain("여기로 끌면 휴지통");
    // Mobile drawer (`onClose` is passed): nothing can be dragged onto it, so it reads 휴지통
    // as a normal menu button — no dashed drop zone.
    const drawer = mountSidebar({ onClose: noop });
    const drawerTrash = drawer.querySelector("[data-drop-trash='1']") as HTMLElement;
    expect(drawerTrash.textContent).toBe("휴지통");
    expect(drawerTrash.className).not.toContain("border-dashed");
    expect(drawerTrash.style.borderColor).toBe("transparent");
    expect(drawerTrash.style.color).toBe("");
  });

  it("still separates 미분류 with its own inset rule (the two rules are not confused)", () => {
    const container = mountSidebar();
    const uncategorized = Array.from(container.querySelectorAll("button")).find((el) =>
      el.textContent?.includes("미분류"),
    );
    expect(uncategorized).toBeTruthy();
    // Its hairline is the sibling row above it, inset to the tree root's left edge.
    const row = uncategorized?.closest("div[data-drop-folder='']")?.parentElement as HTMLElement;
    const uncatRule = row?.previousElementSibling as HTMLElement;
    expect(uncatRule.className).toContain("border-t");
    expect(uncatRule.style.marginLeft).toBe("6px");
  });
});
