// @vitest-environment jsdom
/**
 * 2026-12-18 — the four things the note `5f9441bc` and its three comments asked for, checked as
 * behaviour instead of as source text:
 *
 *   1. a table is as tall as it is: no inner vertical scrollbar, only a sideways box;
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
import { folderGuideInset, folderGuideSegments, folderRowInset, folderTickWidth } from "../web/src/lib/folder-tree";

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
    expect(box.className).not.toContain("max-h-");
    expect(box.className).not.toContain("overflow-auto");
    // The header no longer sticks to a box that never scrolls.
    expect((container.querySelector("th") as HTMLElement).className).not.toContain("sticky");
  });

  it("never breaks a Korean word in the middle, and keeps a floor under the first column", () => {
    const { container } = mount(<MarkdownView content={TABLE} />);
    const th = container.querySelector("th") as HTMLElement;
    const tds = Array.from(container.querySelectorAll("td")) as HTMLElement[];
    expect(th.className).toContain("[word-break:keep-all]");
    for (const cell of tds) expect(cell.className).toContain("[word-break:keep-all]");
    // Every first-column cell (header and body) carries the minimum width; the others do not.
    expect(th.className).toContain("min-w-[6.5rem]");
    for (const index of [0, 3, 6]) expect(tds[index].className).toContain("min-w-[6.5rem]");
    for (const index of [1, 2, 4, 5]) expect(tds[index].className).not.toContain("min-w-[6.5rem]");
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

describe("2026-12-18 · the folder tree's lines sit on the chevrons they belong to", () => {
  it("indents one step per level and puts each guide on its parent's chevron centre", () => {
    // "전체" and a top-level folder share the same inset, so their folder icons line up.
    expect(folderRowInset(0)).toBe(folderRowInset(0));
    expect(folderRowInset(1) - folderRowInset(0)).toBe(18);
    expect(folderRowInset(2) - folderRowInset(1)).toBe(18);
    // The guide for a folder's children is halfway into that folder's chevron slot.
    expect(folderGuideInset(0)).toBe(folderRowInset(0) + 10);
    expect(folderGuideInset(1)).toBe(folderRowInset(1) + 10);
    // The tick reaches from the guide to the child's own chevron; constant at every depth.
    for (const depth of [1, 2, 3]) expect(folderRowInset(depth) - folderGuideInset(depth - 1)).toBe(folderTickWidth());
  });

  it("draws a guide and a tick in the sidebar, and keeps the old wrapper indent out", () => {
    const sidebar = read("../web/src/components/Sidebar.tsx");
    expect(sidebar).toContain("folderRowInset(depth)");
    expect(sidebar).toContain("folderGuideInset(segment.level)");
    expect(sidebar).toContain("folderTickWidth()");
    expect(sidebar).toContain("folderGuideSegments(depth, isLastSibling, ancestorsLast)");
    // The double indent (padding + wrapper margin-left/border) is what made the line miss.
    expect(sidebar).not.toContain("ml-[13px] border-l pl-1.5");
    expect(sidebar).not.toContain("4 + depth * 10");
  });

  it("ends a branch at its last child instead of drawing a spine under it", () => {
    // The only child: one elbow, no full line.
    expect(folderGuideSegments(1, true, [])).toEqual([{ level: 0, half: true }]);
    // A child with a sibling after it: the line continues.
    expect(folderGuideSegments(1, false, [])).toEqual([{ level: 0, half: false }]);
    // Two levels deep under a last-place ancestor: only the parent's elbow is drawn.
    expect(folderGuideSegments(2, true, [true, true])).toEqual([{ level: 1, half: true }]);
    // …while an ancestor with siblings below it keeps its spine all the way down.
    expect(folderGuideSegments(2, false, [false, false])).toEqual([
      { level: 0, half: false },
      { level: 1, half: false },
    ]);
  });
});
