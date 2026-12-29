/**
 * 2026-12-29 — bare URLs in a note are links by default (GFM autolink literals).
 *
 * The user wrote `"기본이 주소 넣으면 링크되게 만들어 모든 메모를 디폴트로 글 쓸때부터.."`: a raw
 * `https://…` typed into a note must be clickable without wrapping it in `[text](url)`.
 *
 * The SSR renderer (`/p/:slug`, `/blog/:slug`, RSS) is its own markdown path, separate from the
 * app's React MarkdownView (covered in `qa-autolink.test.tsx`), so both sides get the contract:
 * bare URLs link, existing links and code stay as they are, and nothing unsafe becomes markup.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_BLOG_SETTINGS, generateRssXml, markdownToHtml, renderBlogPostHtml } from "../src/lib/public-blog.js";
import { trimAutolinkUrl } from "../src/lib/autolink.js";
import { markdownToHtml as exportMarkdownToHtml } from "../web/src/lib/html-sandbox-core.js";

const ALI = "https://ko.aliexpress.com/item/1005005029620590.html";
const COUPANG = "https://www.coupang.com/vp/products/8017906289";
const anchor = (url: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;

describe("autolink rules (shared trimmer)", () => {
  it("keeps a balanced URL while dropping sentence punctuation, unmatched ')' and Korean particles", () => {
    expect(trimAutolinkUrl("https://example.com/a.")).toBe("https://example.com/a");
    expect(trimAutolinkUrl("https://example.com/a,")).toBe("https://example.com/a");
    expect(trimAutolinkUrl("https://example.com/a)")).toBe("https://example.com/a");
    expect(trimAutolinkUrl("https://example.com/a_(b))")).toBe("https://example.com/a_(b)");
    expect(trimAutolinkUrl("https://en.wikipedia.org/wiki/Foo_(bar).")).toBe("https://en.wikipedia.org/wiki/Foo_(bar)");
    expect(trimAutolinkUrl("https://.")).toBe("");
  });

  it("trims a long trailing run of ')' in linear time and keeps matching parens (S-12)", () => {
    const raw = "https://example.com/x" + ")".repeat(20000);
    const t0 = performance.now();
    expect(trimAutolinkUrl(raw)).toBe("https://example.com/x");
    expect(performance.now() - t0).toBeLessThan(500);
    expect(trimAutolinkUrl("https://example.com/(a)")).toBe("https://example.com/(a)");
    expect(trimAutolinkUrl("https://example.com/a(b)).")).toBe("https://example.com/a(b)");
    expect(trimAutolinkUrl("https://example.com/a))(")).toBe("https://example.com/a))(");
  });
});

describe("SSR markdownToHtml — GFM autolink literals", () => {
  it("links a bare URL in a paragraph", () => {
    const html = markdownToHtml(`구매 링크: ${ALI} 참고`);
    expect(html).toContain(`구매 링크: ${anchor(ALI)} 참고`);
  });

  it("links a bare URL inside a GFM table cell", () => {
    const md = ["| 품목 | 링크 |", "| --- | --- |", `| 센서등 | ${COUPANG} |`].join("\n");
    const html = markdownToHtml(md);
    expect(html).toContain(`<td>${anchor(COUPANG)}</td>`);
  });

  it("handles a URL wrapped in parentheses and one that ends in a period", () => {
    expect(markdownToHtml("(https://example.com/a)")).toContain(`(${anchor("https://example.com/a")})`);
    expect(markdownToHtml("(https://en.wikipedia.org/wiki/Foo_(bar))")).toContain(
      `(${anchor("https://en.wikipedia.org/wiki/Foo_(bar)")})`,
    );
    expect(markdownToHtml("끝이다 https://example.com/b.")).toContain(`${anchor("https://example.com/b")}.</p>`);
  });

  it("leaves a Korean particle outside the anchor", () => {
    const html = markdownToHtml("https://example.com/item를 확인하세요");
    expect(html).toContain(`${anchor("https://example.com/item")}를 확인하세요`);
    expect(html).not.toContain("item를");
  });

  it("keeps query strings and ampersands intact in the href", () => {
    const html = markdownToHtml("https://www.aliexpress.com/item/x.html?a=1&b=2");
    expect(html).toContain(`<a href="https://www.aliexpress.com/item/x.html?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">`);
  });

  it("does not double-wrap an existing [label](url) link or touch its label", () => {
    const html = markdownToHtml(`[알리 보기](${ALI})`);
    expect(html).toContain(`<a href="${ALI}" target="_blank" rel="noopener noreferrer">알리 보기</a>`);
    expect(html).not.toContain(anchor(ALI));
  });

  it("does not link URLs inside inline code or a fenced code block", () => {
    const inline = markdownToHtml("`https://example.com/code`");
    expect(inline).toContain("<code>https://example.com/code</code>");
    expect(inline).not.toContain("<a href");

    const fenced = markdownToHtml("```\nhttps://example.com/block\n```");
    expect(fenced).toContain("<pre><code");
    expect(fenced).not.toContain("<a href");
  });

  it("refuses script/data URLs and never turns HTML in prose into markup", () => {
    expect(markdownToHtml("javascript:alert(1)")).not.toContain("<a href");
    expect(markdownToHtml("data:text/html;base64,PHNjcmlwdD4=")).not.toContain("<a href");
    const hostile = markdownToHtml('<script>alert(1)</script> https://example.com/" onmouseover="alert(1)');
    expect(hostile).toContain("&lt;script&gt;");
    expect(hostile).not.toContain("<script");
    expect(hostile).not.toMatch(/<a[^>]*\sonmouseover=/i);
    expect(hostile).not.toContain('onmouseover="alert(1)');
  });
});

describe("SSR /p/:slug public page and RSS", () => {
  const settings = { id: 1, ...DEFAULT_BLOG_SETTINGS, updated_at: "2026-12-29T00:00:00Z" };
  const post = {
    id: "p1",
    memo_id: "m1",
    slug: "autolink-post",
    title: "생 URL 확인",
    content_md: `본문 ${ALI}\n\n| 품목 | 링크 |\n| --- | --- |\n| 쿠팡 | ${COUPANG} |\n\n\`https://code.example/x\``,
    excerpt_md: null,
    og_video_url: null,
    og_image_url: null,
    series_id: null,
    series_part: null,
    series_total: null,
    status: "normal" as const,
    published_at: "2026-12-29T00:00:00Z",
    published_by: "human",
    last_synced_at: "2026-12-29T00:00:00Z",
    canonical_url: null,
    hreflang_en_url: null,
  };

  it("renders bare URLs as anchors on the published page", () => {
    const html = renderBlogPostHtml(post, settings, "https://braidlog-staging.example.workers.dev");
    expect(html).toContain(anchor(ALI));
    expect(html).toContain(`<td>${anchor(COUPANG)}</td>`);
    expect(html).not.toContain(`href="https://code.example/x"`);
  });

  it("puts the same anchors in the RSS content", () => {
    const rss = generateRssXml([post], settings, "https://braidlog-staging.example.workers.dev", { lang: "ko" });
    expect(rss).toContain(anchor(ALI));
  });
});

describe("Copy-HTML export uses the same autolink", () => {
  it("links a bare URL in the exported fragment", () => {
    const html = exportMarkdownToHtml(`링크 ${ALI}\n\n\`https://code.example/x\`\n\n[알리](${ALI})`);
    expect(html).toContain(anchor(ALI));
    expect(html).toContain("<code>https://code.example/x</code>");
    expect(html).not.toContain(`href="https://code.example/x"`);
    // The existing markdown link is still the label link only, not a second anchor.
    expect(html.match(new RegExp(`href="${ALI.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`, "g"))?.length).toBe(2);
  });
});
