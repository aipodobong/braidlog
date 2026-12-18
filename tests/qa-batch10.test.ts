/**
 * 2026-12-18 — the published post gets the same table and the same pictures as the app.
 *
 * The note `5f9441bc` reported the table (an inner scrollbar, Korean words cut in half, a literal
 * `<br>`), and the same table is what `/p/:slug` prints. The blog renderer is its own SSR path
 * (`markdownToHtml`), so each fix has to be made there too: the wrapper may only scroll sideways,
 * a cell keeps its words whole and its first column wide enough, `<br>` is a break rather than
 * text, and a third-party picture loads through the proxy that outlives its host's hotlink rules.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_BLOG_SETTINGS, markdownToHtml, renderBlogPostHtml } from "../src/lib/public-blog.js";

const settings = { id: 1, ...DEFAULT_BLOG_SETTINGS, updated_at: "2026-12-12T00:00:00Z" };
const post = {
  id: "p1",
  memo_id: "m1",
  slug: "table-check",
  title: "표 확인",
  content_md: "",
  excerpt_md: null,
  og_video_url: null,
  og_image_url: null,
  series_id: null,
  series_part: null,
  series_total: null,
  status: "normal" as const,
  published_at: "2026-12-12T00:00:00Z",
  published_by: "human",
  last_synced_at: "2026-12-12T00:00:00Z",
  canonical_url: null,
  hreflang_en_url: null,
};

const TABLE_MD = [
  "## 보유 기기",
  "",
  "| 구분　　　 | 기기 | 조사한 스펙 |",
  "| ---------------- | ------------------------ | --------------------------------- |",
  "| 네트워크　　　 | ipTIME AX3000M | 4층 메인 공유기, DHCP |",
  "| 현관 감지　　　 | KERUI M7 계단 센서 | 433MHz<br>EV1527 방식 |",
  "| 컴퓨터　　　 | 갤럭시 북4<br />NT750XGR | 16GB LPDDR4X-4266 |",
].join("\n");

describe("2026-12-18 — the published table reads like the note's", () => {
  it("keeps the sideways box and drops the 70vh inner scroll", () => {
    const html = renderBlogPostHtml(post, settings, "https://braidlog-staging.aipodobong.workers.dev");
    expect(html).toContain(".braidlog-table-wrap { margin: 1.5rem 0; overflow-x: auto; }");
    expect(html).not.toContain("max-height: min(70vh, 40rem)");
    // A sticky header without a vertical scroll box was a rule that could never fire.
    expect(html).not.toContain(".braidlog-table thead th { position: sticky");
    expect(html).not.toContain(".braidlog-article-content table { display: block");
  });

  it("applies keep-all and no first-column floor in the post's CSS", () => {
    const html = renderBlogPostHtml(post, settings, "https://braidlog-staging.aipodobong.workers.dev");
    expect(html).toContain("word-break: keep-all; overflow-wrap: break-word;");
    // The published post's first column lost its own floor too (2026-12-18).
    expect(html).not.toContain("min-width: 6.5rem");
  });

  it("turns <br> inside a cell into a break, and leaves every other tag as text", () => {
    const html = markdownToHtml(TABLE_MD);
    expect(html).toContain("<td>433MHz<br>EV1527 방식</td>");
    expect(html).toContain("<td>갤럭시 북4<br>NT750XGR</td>");
    expect(html).not.toContain("&lt;br&gt;");
    // Hero browsing hygiene: only `<br>` is opened; anything else the writer typed stays escaped.
    const hostile = markdownToHtml("| a |\n| --- |\n| <img src=x onerror=alert(1)> |");
    expect(hostile).toContain("&lt;img");
    expect(hostile).not.toContain("<img src=x");
  });

  it("serves an external picture through the same-origin proxy", () => {
    const src = "https://muse.ai/files/1505291949325745/1198960819658857/kgir878hvg57rgy01lr7dgx8/network-diagram.jpg";
    const html = markdownToHtml(`![구성도](${src})`);
    expect(html).toContain(`src="/api/v1/proxy/image?url=${encodeURIComponent(src)}"`);
    // A picture that already lives here is not sent on a round trip.
    expect(markdownToHtml("![로고](/logo.png)")).toContain('src="/logo.png"');
  });
});
