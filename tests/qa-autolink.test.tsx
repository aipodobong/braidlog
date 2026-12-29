// @vitest-environment jsdom
/**
 * 2026-12-29 — the app's MarkdownView links a bare `http(s)://…` by default.
 *
 * The note body, the public share page (`/p/shr_…`), comments and the editor preview all render
 * through MarkdownView, so these checks cover the React side of the GFM autolink contract that
 * `autolink.test.ts` checks on the SSR side.
 */
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { MarkdownView } from "../web/src/lib/markdown";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function mount(node: ReactNode): { container: HTMLElement; root: Root } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  return { container, root };
}

const ALI = "https://ko.aliexpress.com/item/1005005029620590.html";
const COUPANG = "https://www.coupang.com/vp/products/8017906289";

describe("MarkdownView autolink — bare URL becomes a link by default", () => {
  it("links a bare URL in a paragraph with safe target/rel", () => {
    const { container } = mount(<MarkdownView content={`구매: ${ALI}`} />);
    const a = container.querySelector("a")!;
    expect(a).toBeTruthy();
    expect(a.getAttribute("href")).toBe(ALI);
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toContain("noopener");
    expect(a.getAttribute("rel")).toContain("noreferrer");
    expect(a.textContent).toBe(ALI);
    expect(container.textContent).toContain(`구매: ${ALI}`);
  });

  it("links a bare URL in a table cell, a list item and a heading", () => {
    const md = [
      "## 링크 모음",
      "",
      "| 품목 | 링크 |",
      "| --- | --- |",
      `| 센서등 | ${COUPANG} |`,
      "",
      `- 쿠팡 ${COUPANG}`,
    ].join("\n");
    const { container } = mount(<MarkdownView content={md} />);
    const cellLink = container.querySelector("td a")!;
    expect(cellLink).toBeTruthy();
    expect(cellLink.getAttribute("href")).toBe(COUPANG);
    expect(cellLink.textContent).toBe(COUPANG);
    expect(container.querySelector("li a")?.getAttribute("href")).toBe(COUPANG);
  });

  it("keeps URL parentheses and drops the sentence's unmatched ')' from the href", () => {
    const { container } = mount(<MarkdownView content="(https://en.wikipedia.org/wiki/Foo_(bar))" />);
    const a = container.querySelector("a")!;
    expect(a.getAttribute("href")).toBe("https://en.wikipedia.org/wiki/Foo_(bar)");
    expect(a.textContent).toBe("https://en.wikipedia.org/wiki/Foo_(bar)");
    expect(container.textContent).toBe("(https://en.wikipedia.org/wiki/Foo_(bar))");

    const wrapped = mount(<MarkdownView content="(https://example.com/a)" />);
    expect(wrapped.container.querySelector("a")!.getAttribute("href")).toBe("https://example.com/a");
    expect(wrapped.container.textContent).toBe("(https://example.com/a)");
  });

  it("leaves a Korean particle and trailing punctuation outside the anchor", () => {
    const { container } = mount(<MarkdownView content="https://example.com/item를 확인하세요. 그리고 https://example.com/b." />);
    const links = Array.from(container.querySelectorAll("a"));
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://example.com/item", "https://example.com/b"]);
    expect(links[0].textContent).toBe("https://example.com/item");
    expect(links[0].nextSibling?.textContent).toContain("를 확인하세요.");
    expect(links[1].nextSibling?.textContent).toBe(".");
    expect(container.textContent).toContain("https://example.com/item를 확인하세요.");
  });

  it("keeps query strings intact", () => {
    const url = "https://www.aliexpress.com/item/x.html?a=1&b=2";
    const { container } = mount(<MarkdownView content={url} />);
    expect(container.querySelector("a")!.getAttribute("href")).toBe(url);
  });

  it("does not link URLs inside inline code or a fenced code block", () => {
    const inline = mount(<MarkdownView content="`https://example.com/code`" />);
    expect(inline.container.querySelector("a")).toBeNull();
    expect(inline.container.querySelector("code")!.textContent).toBe("https://example.com/code");

    const fenced = mount(<MarkdownView content={"```\nhttps://example.com/block\n```"} />);
    expect(fenced.container.querySelector("a")).toBeNull();
    expect(fenced.container.querySelector("pre code")!.textContent).toContain("https://example.com/block");
  });

  it("does not modify an existing [label](url) link", () => {
    const { container } = mount(<MarkdownView content={`[알리 보기](${ALI})`} />);
    const links = container.querySelectorAll("a");
    expect(links.length).toBe(1);
    expect(links[0].getAttribute("href")).toBe(ALI);
    expect(links[0].textContent).toBe("알리 보기");
  });

  it("refuses javascript:/data: prose and never lets a URL open markup", () => {
    const bad = mount(<MarkdownView content="javascript:alert(1) data:text/html;base64,PHNjcmlwdD4=" />);
    expect(bad.container.querySelector("a")).toBeNull();

    const hostile = mount(
      <MarkdownView content={`<img src=x onerror="alert(1)"> https://example.com/" onclick="alert(1)`} />,
    );
    expect(hostile.container.querySelector("img")).toBeNull();
    const a = hostile.container.querySelector("a")!;
    expect(a).toBeTruthy();
    expect(a.getAttribute("onclick")).toBeNull();
    expect(a.getAttribute("href")).toBe("https://example.com/");
    expect(hostile.container.querySelector("script")).toBeNull();
  });

  it("also links in compact mode (comments)", () => {
    const { container } = mount(<MarkdownView content={`댓글 ${COUPANG}`} compact />);
    expect(container.querySelector("a")?.getAttribute("href")).toBe(COUPANG);
  });
});
