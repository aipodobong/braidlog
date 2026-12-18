// @vitest-environment jsdom
/**
 * 2026-12-18 — the four things the note `5f9441bc` and its three comments asked for, checked as
 * behaviour instead of as source text:
 *
 *   1. a table is as tall as it is: no inner vertical scrollbar, only a sideways box (2026-12-18:
 *      the low-level rule lives in `themes.css` `.table-scroll` — vertical off, 4px sideways bar);
 *   2. a Korean word is not cut in the middle of a cell (`keep-all` + a first-column floor), and
 *      `<br>` inside a cell is a real line break;
 *   3. an external picture is displayed through the same-origin proxy, because a host that sends
 *      `Cross-Origin-Resource-Policy: same-origin` (muse.ai does) is refused by the browser even
 *      when the bytes arrive;
 *   4. Ctrl+V in the comment box hands the pasted screenshot to the comment's photo chip, without
 *      touching `/api/v1/files` (which answers 501 while R2 is off).
 */
import { readFileSync } from "node:fs";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { MarkdownView } from "../web/src/lib/markdown";
import { CommentsSection } from "../web/src/components/CommentsSection";
import { createTranslator } from "../web/src/i18n";
import { proxiedImageSrc } from "../web/src/lib/image-src";
import { COMMENT_CONTENT_BUDGET, commentContentBytes, commentContent, fitsCommentContent } from "../web/src/lib/comment-photos";
import {
  folderChildAncestors,
  folderGuideInset,
  folderGuideSegments,
  folderIconInset,
  folderRootIconInset,
  folderRowInset,
  folderTickWidth,
  FOLDER_TREE_ICON,
  FOLDER_TREE_LEAF_SLOT,
  FOLDER_TREE_ROOT_DEPTH,
  FOLDER_TREE_ROW_GAP,
  FOLDER_TREE_SLOT,
  FOLDER_TREE_STEP,
  FOLDER_TREE_TOP_LEVEL_DEPTH,
} from "../web/src/lib/folder-tree";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

function mount(node: ReactNode): { container: HTMLElement; root: Root } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  return { container, root };
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

const TABLE = [
  "| 구분 | 기기 | 조사한 스펙 |",
  "| --- | --- | --- |",
  "| 네트워크 | ipTIME AX3000M | 4층 메인 공유기, DHCP |",
  "| 현관 감지 | KERUI M7 계단 센서 | 433MHz<br>EV1527 방식 |",
  "| 컴퓨터 | 갤럭시 북4<br/>NT750XGR-A31AS | 16GB LPDDR4X-4266 |",
].join("\n");

describe("2026-12-18 · a table keeps its height to the page", () => {
  it("scrolls sideways only — the 70vh inner box and its sticky header are gone", () => {
    const { container } = mount(<MarkdownView content={TABLE} tableLabel="표" />);
    const box = container.querySelector("div[role='region']") as HTMLElement;
    expect(box).toBeTruthy();
    expect(box.className).toContain("overflow-x-auto");
    expect(box.className).toContain("table-scroll");
    expect(box.className).not.toContain("max-h-");
    expect(box.className).not.toContain("overflow-auto");
    expect(box.className).not.toContain("overflow-y-auto");
    expect(box.className).not.toContain("overflow-y-scroll");
    // The header no longer sticks to a box that never scrolls.
    expect((container.querySelector("th") as HTMLElement).className).not.toContain("sticky");
  });

  it("keeps the sideways scroll and forbids the vertical axis in CSS — a 4px thumb, never taller than its table", () => {
    const css = read("../web/src/themes.css");
    const start = css.indexOf(".table-scroll {");
    expect(start).toBeGreaterThan(-1);
    const rule = css.slice(start, css.indexOf("}", start));
    expect(rule).toContain("overflow-x: auto;");
    expect(rule).toContain("overflow-y: hidden;");
    expect(rule).toContain("overscroll-behavior-x: contain;");
    // The last row's drag handle hangs 4px below the table; this padding is its room so the box
    // never grows a scrollable overflow of 3px (the vertical bar measured on the live build).
    expect(rule).toContain("padding-bottom:");
    // Chromium 121+ lets a standard `scrollbar-width` override ::-webkit-scrollbar and grow the
    // bar from 4px to the native 10px thin bar, so the main rule must not set it — only the
    // Firefox-only fallback does.
    expect(rule).not.toContain("scrollbar-width");
    expect(css).toMatch(/@supports not selector\(::-webkit-scrollbar\) \{\s*\.table-scroll \{[^}]*scrollbar-width: thin;/);
    expect(css).toMatch(/\.table-scroll::-webkit-scrollbar \{[^}]*height: 4px;/);
    // The published post's table wrap gets the same quiet bar and the same vertical-off axis.
    const blog = read("../src/lib/public-blog.ts");
    expect(blog).toContain(".braidlog-table-wrap { overflow-y: hidden; overscroll-behavior-x: contain;");
    expect(blog).toMatch(/\.braidlog-table-wrap::-webkit-scrollbar \{ height: 4px;/);
  });

  it("never breaks a Korean word in the middle, and no column has a fixed floor any more", () => {
    const { container } = mount(<MarkdownView content={TABLE} />);
    const th = container.querySelector("th") as HTMLElement;
    const tds = Array.from(container.querySelectorAll("td")) as HTMLElement[];
    expect(th.className).toContain("[word-break:keep-all]");
    for (const cell of tds) expect(cell.className).toContain("[word-break:keep-all]");
    // The first column no longer carries a floor of its own (2026-12-18): every column, header
    // and body alike, shrinks naturally with its content.
    expect(th.className).not.toContain("min-w-");
    for (const cell of tds) expect(cell.className).not.toContain("min-w-");
    // Wrapping body cells use pretty wrapping; the header balances its lines.
    expect(th.className).toContain("[text-wrap:balance]");
    for (const cell of tds) expect(cell.className).toContain("[text-wrap:pretty]");
  });

  it("renders <br>, <br/>, <br /> inside a cell as one line break each — and nothing else as HTML", () => {
    const { container } = mount(<MarkdownView content={TABLE} />);
    const cells = Array.from(container.querySelectorAll("td")) as HTMLElement[];
    const withBreak = cells.find((cell) => cell.textContent?.includes("433MHz"))!;
    expect(withBreak.querySelector("br")).toBeTruthy();
    expect(withBreak.textContent).toBe("433MHzEV1527 방식");
    const second = cells.find((cell) => cell.textContent?.includes("NT750XGR"))!;
    expect(second.querySelector("br")).toBeTruthy();
    // Only `<br>` is allowed through: any other tag stays text.
    const { container: other } = mount(<MarkdownView content={"| a |\n| --- |\n| <img src=x onerror=alert(1)> |"} />);
    expect(other.querySelector("img")).toBeNull();
    expect(other.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("2026-12-18 · an external picture is shown through the proxy", () => {
  const SRC = "https://muse.ai/files/1505291949325745/1198960819658857/kgir878hvg57rgy01lr7dgx8/network-diagram.jpg";

  it("builds a same-origin proxy URL for a third-party picture only", () => {
    expect(proxiedImageSrc(SRC, "https://braidlog-staging.aipodobong.workers.dev")).toBe(
      `/api/v1/proxy/image?url=${encodeURIComponent(SRC)}`,
    );
    // Same-origin, relative, inline data and an already-proxied URL are left alone.
    const origin = "https://braidlog-staging.aipodobong.workers.dev";
    expect(proxiedImageSrc(`${origin}/api/v1/files/a.png`, origin)).toBe(`${origin}/api/v1/files/a.png`);
    expect(proxiedImageSrc("/logo.png", origin)).toBe("/logo.png");
    expect(proxiedImageSrc("data:image/png;base64,AAAA", origin)).toBe("data:image/png;base64,AAAA");
    expect(proxiedImageSrc("/api/v1/proxy/image?url=https%3A%2F%2Fx.test%2Fa.png", origin)).toBe(
      "/api/v1/proxy/image?url=https%3A%2F%2Fx.test%2Fa.png",
    );
  });

  it("points the <img> at the proxy once the reader loads the picture", () => {
    const { container } = mount(<MarkdownView content={`![상도동 자택 네트워크 구성도 사진](${SRC})`} onImageClick={() => {}} />);
    const gate = container.querySelector("button") as HTMLButtonElement;
    expect(gate).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    click(gate);
    const img = container.querySelector("img") as HTMLImageElement;
    expect(img).toBeTruthy();
    expect(img.getAttribute("src")).toBe(`/api/v1/proxy/image?url=${encodeURIComponent(SRC)}`);
    expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("gives the lightbox the same proxied URL, so the enlarged view is not the broken one", () => {
    const modals = read("../web/src/components/Modals.tsx");
    expect(modals).toContain("src={proxiedImageSrc(lightbox.src)}");
  });
});

describe("2026-12-18 · Ctrl+V puts a picture in the comment box", () => {
  const t = createTranslator("ko");

  function commentProps(attach: (files: FileList | File[] | null | undefined) => void) {
    return {
      t,
      locale: "ko" as const,
      detailId: "note-1",
      comments: [],
      commentsLoading: false,
      commentsError: false,
      commentsFadeRef: { current: null },
      loadComments: () => {},
      demoMode: false,
      commentDraft: "",
      setCommentDraft: () => {},
      commentBusy: false,
      postComment: () => {},
      attachCommentFiles: attach,
      commentAttachBusy: false,
      commentDropHot: false,
      setCommentDropHot: () => {},
      commentFileRef: { current: null },
      commentImages: [],
      setCommentImages: () => {},
      setLightbox: () => {},
    };
  }

  function paste(target: HTMLElement, data: { items?: unknown[]; files?: File[] }) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    act(() => {
      target.dispatchEvent(event);
    });
    return event;
  }

  it("hands the pasted screenshot to the photo chip and stops the default paste", () => {
    const attach = vi.fn();
    const { container } = mount(<CommentsSection {...commentProps(attach)} />);
    const box = container.querySelector("textarea") as HTMLTextAreaElement;
    const file = new File([new Uint8Array([1, 2, 3])], "clipboard.png", { type: "image/png" });
    const event = paste(box, {
      items: [{ kind: "file", type: "image/png", getAsFile: () => file }],
      files: [file],
    });
    expect(event.defaultPrevented).toBe(true);
    expect(attach).toHaveBeenCalledTimes(1);
    expect(attach.mock.calls[0][0]).toEqual([file]);
  });

  it("leaves a text paste alone", () => {
    const attach = vi.fn();
    const { container } = mount(<CommentsSection {...commentProps(attach)} />);
    const box = container.querySelector("textarea") as HTMLTextAreaElement;
    const event = paste(box, { items: [{ kind: "string", type: "text/plain", getAsFile: () => null }], files: [] });
    expect(event.defaultPrevented).toBe(false);
    expect(attach).not.toHaveBeenCalled();
  });

  it("keeps a comment with its photo under the server's byte cap, and says so before a send", () => {
    // One re-encoded photo (280 KB) fits; a second one does not.
    const photo = `data:image/webp;base64,${"A".repeat(373_000)}`;
    expect(fitsCommentContent("사진", [photo])).toBe(true);
    expect(fitsCommentContent("사진", [photo, photo])).toBe(false);
    expect(commentContent(" 사진 ", [photo]).startsWith("사진\n![사진](data:image/webp;base64,")).toBe(true);
    expect(commentContentBytes("사진", [photo])).toBeLessThanOrEqual(COMMENT_CONTENT_BUDGET);
    // The hook checks the same budget before sending, so the reader sees a message, not a 400.
    const hook = read("../web/src/hooks/useWorkspace.ts");
    expect(hook).toContain("if (!fitsCommentContent(commentDraft, commentImages))");
  });
});

describe("2026-12-18 · the folder tree hangs off 전체 and its lines are visible in every theme", () => {
  it("puts 전체 at the root and every folder one step inside it, tighter than before", () => {
    // 전체 is the leftmost row; a top-level folder is drawn one level in from it.
    expect(FOLDER_TREE_ROOT_DEPTH).toBe(0);
    expect(FOLDER_TREE_TOP_LEVEL_DEPTH).toBe(1);
    // 2026-12-18: the step and chevron slot were pulled in (18/20 → 14/14) so children hug the line.
    expect(FOLDER_TREE_STEP).toBe(14);
    expect(FOLDER_TREE_SLOT).toBe(14);
    expect(folderRowInset(FOLDER_TREE_TOP_LEVEL_DEPTH) - folderRowInset(FOLDER_TREE_ROOT_DEPTH)).toBe(14);
    expect(folderRowInset(2) - folderRowInset(1)).toBe(14);
    // The guide for a row's children is halfway into that row's chevron slot…
    expect(folderGuideInset(0)).toBe(folderRowInset(0) + FOLDER_TREE_SLOT / 2);
    expect(folderGuideInset(1)).toBe(folderRowInset(1) + FOLDER_TREE_SLOT / 2);
    // …and the tick reaches from the guide to the child's own chevron; constant at every depth.
    for (const depth of [1, 2, 3]) expect(folderRowInset(depth) - folderGuideInset(depth - 1)).toBe(folderTickWidth());
    expect(folderTickWidth()).toBe(FOLDER_TREE_STEP - FOLDER_TREE_SLOT / 2);
  });

  it("centres 전체's folder icon on the guide line instead of a chevron slot to its right", () => {
    // Each folder icon is FOLDER_TREE_ICON wide; the root icon's left edge puts its centre on the
    // guide that drops from it, and both 전체 and 미분류 share that left edge.
    expect(folderRootIconInset()).toBe(folderGuideInset(FOLDER_TREE_ROOT_DEPTH) - FOLDER_TREE_ICON / 2);
    expect(folderRootIconInset() + FOLDER_TREE_ICON / 2).toBe(folderGuideInset(0));
    expect(folderRootIconInset()).toBe(folderRowInset(FOLDER_TREE_ROOT_DEPTH));
    const sidebar = read("../web/src/components/Sidebar.tsx");
    expect(sidebar.match(/paddingLeft: folderRootIconInset\(\)/g)).toHaveLength(2);
    // No leftover size-5 spacer in front of the root or 미분류 icon.
    expect(sidebar).not.toContain('className="size-5 shrink-0" aria-hidden="true"');
  });

  it("keeps the fold chevron button clear of the tick at every depth", () => {
    // The chevron button starts at the row's left padding and is exactly FOLDER_TREE_SLOT wide;
    // the tick ends at that padding, so the corner never runs under the button.
    for (const depth of [1, 2, 3]) {
      const tickEnd = folderGuideInset(depth - 1) + folderTickWidth();
      expect(tickEnd).toBe(folderRowInset(depth));
    }
    const sidebar = read("../web/src/components/Sidebar.tsx");
    expect(sidebar).toContain("h-5 w-3.5 shrink-0 items-center justify-center");
    expect(sidebar).not.toContain("size-5 shrink-0 items-center justify-center");
  });

  it("pulls a leaf folder's icon right up to the tick instead of an empty 16px slot", () => {
    // A folder with children waits for its chevron (14px); a leaf only leaves FOLDER_TREE_LEAF_SLOT
    // plus the row gap (2px) — 6px between the tick's end and the folder icon.
    const tickEnd = folderGuideInset(0) + folderTickWidth();
    expect(tickEnd).toBe(folderRowInset(1));
    expect(folderIconInset(1, true)).toBe(folderRowInset(1) + FOLDER_TREE_SLOT + FOLDER_TREE_ROW_GAP);
    expect(folderIconInset(1, false)).toBe(folderRowInset(1) + FOLDER_TREE_LEAF_SLOT + FOLDER_TREE_ROW_GAP);
    expect(folderIconInset(1, false) - tickEnd).toBeLessThanOrEqual(8);
    expect(folderIconInset(1, false)).toBeLessThan(folderIconInset(1, true));
    const sidebar = read("../web/src/components/Sidebar.tsx");
    expect(sidebar).toContain("style={{ width: FOLDER_TREE_LEAF_SLOT }}");
    expect(sidebar).not.toContain('className="h-5 w-3.5 shrink-0" aria-hidden="true"');
  });

  it("uses one font step up for the folder rows and their count badges", () => {
    const sidebar = read("../web/src/components/Sidebar.tsx");
    expect(sidebar).toContain("text-[13.5px]");
    expect(sidebar).not.toContain("text-[12.5px]");
    expect(sidebar).toContain("text-[13px]");
  });

  it("draws 전체 as the root with the folders under its guide, and keeps the old wrapper indent out", () => {
    const sidebar = read("../web/src/components/Sidebar.tsx");
    // 전체 is drawn at the root depth, and the first folder list starts one level in.
    expect(sidebar).toContain('renderFolderNodes("", FOLDER_TREE_TOP_LEVEL_DEPTH, onClose)');
    expect(sidebar).toContain("folderRowInset(depth)");
    expect(sidebar).toContain("folderGuideInset(segment.level)");
    expect(sidebar).toContain("folderTickWidth()");
    expect(sidebar).toContain("folderGuideSegments(depth, isLastSibling, ancestorsLast)");
    // The guides use the tree token, not the page border (which read 1.2:1 on the sidebar).
    expect(sidebar.match(/backgroundColor: "var\(--tree-line\)"/g)).toHaveLength(2);
    // The double indent (padding + wrapper margin-left/border) is what made the line miss.
    expect(sidebar).not.toContain("ml-[13px] border-l pl-1.5");
    expect(sidebar).not.toContain("4 + depth * 10");
  });

  it("ends a branch at its last child instead of drawing a spine under it", () => {
    // The only folder under 전체: one elbow, no full line.
    expect(folderGuideSegments(1, true, [])).toEqual([{ level: 0, half: true }]);
    // A folder with a sibling after it: the line continues.
    expect(folderGuideSegments(1, false, [])).toEqual([{ level: 0, half: false }]);
    // Two levels deep under a last-place parent: only the parent's elbow is drawn.
    expect(folderGuideSegments(2, true, folderChildAncestors([], 1, true))).toEqual([{ level: 1, half: true }]);
    // …while a parent with siblings below it keeps the spine all the way down.
    expect(folderGuideSegments(2, false, folderChildAncestors([], 1, false))).toEqual([
      { level: 0, half: false },
      { level: 1, half: false },
    ]);
    // The row's own last-place flag lands on its own depth, which is what its children read.
    expect(folderChildAncestors([], 1, true)).toEqual([undefined, true] as unknown as boolean[]);
    expect(folderChildAncestors([undefined, false], 2, true)[1]).toBe(false);
  });

  it("gives the tree line 3:1 against the sidebar in every theme", () => {
    const css = read("../web/src/themes.css");
    const channel = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const lum = (hex: string) => {
      const n = parseInt(hex.slice(1), 16);
      return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
    };
    const ratio = (a: string, b: string) => {
      const [x, y] = [lum(a), lum(b)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const blocks = css.split("\n[").slice(1);
    const themes = blocks
      // `[data-theme="default"]` shares the :root block, which is checked on its own below.
      .filter((block) => !block.includes('data-theme="default"'))
      .map((block) => ({
        token: (name: string) => block.match(new RegExp(`--${name}: (#[0-9A-Fa-f]{6})`))?.[1],
      }))
      .filter((t) => t.token("sidebar"));
    // :root itself is the `default` theme and is checked through the same tokens.
    const root = css.slice(0, css.indexOf('[data-theme="midnight-indigo"]'));
    const rootToken = (name: string) => root.match(new RegExp(`--${name}: (#[0-9A-Fa-f]{6})`))?.[1];
    const pairs: Array<[string | undefined, string | undefined]> = [
      [rootToken("tree-line"), rootToken("sidebar")],
      ...themes.map((t) => [t.token("tree-line"), t.token("sidebar")] as [string | undefined, string | undefined]),
    ];
    expect(pairs.length).toBe(7);
    for (const [line, sidebar] of pairs) {
      expect(line).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(sidebar).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(ratio(line as string, sidebar as string)).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps every folder row 32px tall on a phone so more of the tree fits at once", () => {
    // 2026-12-18: the folder rows dropped the 44px mobile floor (min-h-11) to the desktop 32px
    // (min-h-8) across 전체, the tree rows and 미분류, and the label padding shrank from py-1.
    const sidebar = read("../web/src/components/Sidebar.tsx");
    const folderRows = sidebar.match(/min-h-8 items-center gap-1 rounded-lg border border-transparent pr-1/g) ?? [];
    expect(folderRows).toHaveLength(2); // 전체 + 미분류
    expect(sidebar).toContain("relative flex min-h-8 items-center gap-0.5 rounded-lg border border-transparent pr-1");
    expect(sidebar).not.toContain("min-h-11 items-center gap-1 rounded-lg border border-transparent pr-1");
    expect(sidebar).not.toContain("relative flex min-h-11 items-center");
    expect(sidebar.match(/items-center gap-1\.5 py-0\.5(?: text-left)?/g)?.length).toBeGreaterThanOrEqual(3);
    expect(sidebar).not.toContain("items-center gap-1.5 py-1 text-left text-[13.5px]");
    // Rows sit flush (no 2px gap between them) so the guide spans meet at the seam:
    // `top: -2` from the padding box lands exactly on the previous row's line end.
    expect(sidebar).not.toContain('<div className="flex flex-col gap-0.5">');
    expect(sidebar).toContain("top: -2,");
    expect(sidebar).toContain('bottom: segment.half ? "50%" : 0,');
    expect(sidebar).toContain('top: "50%",');
  });

  it("halves the trash row and shows how many notes sit in it", () => {
    // 2026-12-18: the trash row dropped from 44px on a phone (32px on desktop) to 24px, and the
    // count from `/summary` is printed at its right edge like the folder rows' counts.
    const sidebar = read("../web/src/components/Sidebar.tsx");
    const app = read("../web/src/App.tsx");
    const surfaces = read("../web/src/hooks/workspace/useCollabSurfaces.ts");
    const boot = read("../web/src/hooks/boot-feed.ts");
    const types = read("../web/src/hooks/workspace/list-types.ts");

    expect(sidebar).toContain('<div className="mt-auto pt-1.5">');
    expect(sidebar).toContain("flex min-h-6 cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-0.5 transition-colors md:min-h-6");
    expect(sidebar).not.toContain("flex min-h-11 cursor-pointer items-center gap-2");
    expect(sidebar).not.toContain("px-2.5 transition-colors md:min-h-8");
    // The badge: the same tabular count treatment as 전체, pushed to the right edge.
    expect(sidebar).toContain("trashCount?: number | null;");
    expect(sidebar).toContain("stitch-tabular ml-auto shrink-0 pr-1 text-[12px] md:text-[11px]");
    expect(sidebar).toContain("data-trash-count={trashCount}");
    expect(sidebar).toContain("{trashCount}");
    // Until `/summary` answers, the badge is absent (no dash glued to the label).
    expect(sidebar).toContain('typeof trashCount === "number" && Number.isFinite(trashCount)');

    // Both Sidebar instances (desktop column and phone drawer) read the same summary number.
    expect(app.match(/trashCount=\{summaryLoaded \? \(summary\?\.trashed \?\? null\) : null\}/g)).toHaveLength(2);
    expect(types).toContain("trashed?: number | null;");
    expect(boot).toContain("trashed: typeof body.trashed === \"number\" && Number.isFinite(body.trashed) ? body.trashed : null,");
    // Restore and purge re-read `/summary` directly so the badge moves even when `/query` is 304/filtered.
    expect(surfaces).toContain("loadSummary: () => Promise<void>;");
    expect(surfaces.match(/void loadSummary\(\);/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
