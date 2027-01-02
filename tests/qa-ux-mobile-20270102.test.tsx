// @vitest-environment jsdom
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

it("jumps from the mobile outline to the body and comments", () => {
  const props = detailProps({ headings: ["테스트 메모"], insightMd: "summary" });
  const host = mount(<NoteDetail {...props as never} />);
  const toggle = [...host.querySelectorAll("button")].find(b => b.textContent.includes(t("note.outline")))!;
  const panel = toggle.parentElement!.parentElement!;
  expect(panel.classList.contains("lg:hidden")).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const heading = host.querySelector("h1")!;
  heading.scrollIntoView = vi.fn();
  act(() => toggle.click());
  act(() => panel.querySelector("li button")!.click());
  expect(heading.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
  expect(panel.querySelector("li")).toBeNull();
  const comments = props.commentsFadeRef.current!;
  comments.scrollIntoView = vi.fn();
  act(() => panel.querySelectorAll("button")[1].click());
  expect(comments.scrollIntoView).toHaveBeenCalledOnce();
  const insight = [...host.querySelectorAll("span")].find(el => el.textContent.includes("✨"))!;
  expect(insight.style.color).toBe("var(--accent-soft-text)");
  expect(host.querySelectorAll("button.size-11").length).toBeGreaterThan(0);
});

it("names scrollable content and keeps the comments shortcut without headings", () => {
  const detail = { ...detailProps().detail, content_md: "```ts\nfoo\n```\n\n| a | b |\n| --- | --- |\n| c | d |\n\n- [ ] todo" };
  const host = mount(<NoteDetail {...detailProps({ detail }) as never} />);
  const buttons = [...host.querySelectorAll("button")];
  expect(buttons.some(b => b.textContent.includes(t("note.outline")))).toBe(false);
  expect(buttons.some(b => b.textContent.includes(t("comments.title")))).toBe(true);
  for (const selector of ["pre", ".table-scroll"]) {
    const el = host.querySelector<HTMLElement>(selector)!;
    expect(el.tabIndex).toBe(0);
    expect(el.getAttribute("aria-label")).toBeTruthy();
  }
  expect(host.querySelector('[role="checkbox"]')?.className).toContain("size-11");
});

it("wraps composer actions without shrinking targets", () => {
  const host = mount(<MarkdownToolbar {...{ t, kind: "draft" } as never} />);
  expect(host.querySelector('[role="toolbar"]')?.className).toContain("flex-wrap");
  expect(host.querySelectorAll("button")).toHaveLength(8);
  for (const button of host.querySelectorAll("button")) {
    expect(button.className).toContain("h-11 w-11 shrink-0");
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
