// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { NoteDetail } from "../web/src/components/NoteDetail";
import { NoteFeed } from "../web/src/components/NoteFeed";
import { Modals } from "../web/src/components/Modals";
import { MarkdownToolbar } from "../web/src/lib/markdown-toolbar";
import { createTranslator } from "../web/src/i18n";
import { detailProps } from "./qa-note-detail-fixture";

const t = createTranslator("ko");
function mount(node: React.ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });
  act(() => root.render(node));
  return host;
}

it("omits both mobile shortcuts at 390px and keeps the desktop outline", () => {
  vi.stubGlobal("innerWidth", 390);
  const props = detailProps({ headings: ["테스트 메모"], insightMd: "summary" });
  const host = mount(<NoteDetail {...props as never} />);
  const buttons = [...host.querySelectorAll("button")];
  expect(buttons.some(b => b.textContent.includes(t("note.outline")))).toBe(false);
  expect(buttons.some(b => b.textContent.includes(t("comments.title")))).toBe(false);
  const rail = host.querySelector("aside")!;
  expect(rail.classList.contains("hidden")).toBe(true);
  expect(rail.classList.contains("lg:block")).toBe(true);
  expect(rail.textContent).toContain(t("note.outline"));
  const heading = host.querySelector("h1")!;
  heading.scrollIntoView = vi.fn();
  act(() => rail.querySelector("li button")!.click());
  expect(heading.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
});

it.each([2, 3])("keeps insight v%i neutral and hides stale actions when collapsed", insightVersion => {
  const props = detailProps({ insightMd: "summary", insightVersion, onDeleteInsight: vi.fn() });
  const host = mount(<NoteDetail {...props as never} />);
  const insight = [...host.querySelectorAll("span")].find(el => el.textContent.includes("✨"))!;
  expect(insight.style.color).toBe("var(--accent-soft-text)");
  const card = insight.closest<HTMLElement>(".border")!;
  expect(card.style.borderColor).toBe("var(--border)");
  expect(card.querySelectorAll("button.size-11")).toHaveLength(2);
  const stale = insightVersion < props.detail.version;
  expect(card.textContent.includes(t("note.insightStale"))).toBe(stale);
  expect(card.textContent.includes(t("note.insightRegenerate"))).toBe(stale);
  act(() => card.querySelector<HTMLButtonElement>("[aria-expanded]")!.click());
  expect(card.textContent).not.toContain(t("note.insightStale"));
  expect(card.textContent).not.toContain(t("note.insightRegenerate"));
});

it("uses neutral borders on soft accent controls", () => {
  const css = readFileSync("web/src/themes.css", "utf8");
  const rule = css.match(/\.stitch-accent-soft\s*\{[^}]+/)![0];
  expect(rule).toContain("border: 1px solid var(--border)");
  expect(rule).toContain("border-color: var(--border)");
});

it("names scrollable content and omits the comments shortcut without headings", () => {
  const detail = { ...detailProps().detail, content_md: "```ts\nfoo\n```\n\n| a | b |\n| --- | --- |\n| c | d |\n\n- [ ] todo" };
  const host = mount(<NoteDetail {...detailProps({ detail }) as never} />);
  const buttons = [...host.querySelectorAll("button")];
  expect(buttons.some(b => b.textContent.includes(t("note.outline")))).toBe(false);
  expect(buttons.some(b => b.textContent.includes(t("comments.title")))).toBe(false);
  for (const selector of ["pre", ".table-scroll"]) {
    const el = host.querySelector<HTMLElement>(selector)!;
    expect(el.tabIndex).toBe(0);
    expect(el.getAttribute("aria-label")).toBeTruthy();
  }
  expect(host.querySelector('[role="checkbox"]')?.className).toContain("size-11");
});

it("keeps eight composer actions on one mobile row and restores 44px at sm", () => {
  const host = mount(<MarkdownToolbar {...{ t, kind: "draft" } as never} />);
  const toolbar = host.querySelector('[role="toolbar"]')!;
  expect(toolbar.classList.contains("flex-nowrap")).toBe(true);
  expect(toolbar.classList.contains("flex-wrap")).toBe(false);
  expect(host.querySelectorAll("button")).toHaveLength(8);
  for (const button of host.querySelectorAll("button")) {
    expect([...button.classList]).toEqual(expect.arrayContaining(["size-[34px]", "shrink-0", "sm:h-11", "sm:w-11"]));
    expect(button.className).not.toContain("min-w-0");
  }
});

it("labels the feed count and keeps the full-width action inside its gutters", () => {
  const items = [{ ...detailProps().detail, tags: [], summary_l0: "" }];
  const host = mount(<NoteFeed {...{ t, locale: "ko", items, visibleItems: items, viewMode: "list", folderPaths: [],
    scope: "all", totalNotes: 91, nextCursor: "next", searchOpen: true, searchText: "", search: "" } as never} />);
  expect(host.textContent).toContain("표시 1 / 전체 91");
  const more = [...host.querySelectorAll("button")].find(b => b.textContent === t("common.loadMore"))!;
  expect(more.className).toContain("h-11 w-full");
  expect(more.className).not.toContain("mx-3");
  expect(more.parentElement!.className).toContain("px-3 sm:px-0");
  for (const selector of ["select", "input", '[role="group"] button']) {
    expect(host.querySelector(selector)?.className).toContain("h-11");
  }
});

it.each(["ko", "en"])("names history and preserves custom reasons (%s)", locale => {
  const historyRows = ["edit", "patch", "other"].map((reason, id) => ({
    id, reason, actor: "Editor", created_at: "2027-01-01", edit_reason: id === 1 ? "교정" : null,
    change_summary: { lines_added: 28, lines_removed: 0 },
  }));
  const host = mount(<Modals {...{ t, locale, historyOpen: true, historyRows, historyCurrent: 3 } as never} />);
  expect(host.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(t("history.title"));
  expect(host.querySelector("button")?.className).toContain("h-11 w-11");
  for (const label of [locale === "ko" ? "수정" : "Edit", "교정", "other"]) expect(host.textContent).toContain(label + " · +28 −0");
});
