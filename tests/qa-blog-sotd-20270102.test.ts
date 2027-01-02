import { expect, it } from "vitest";
import { SOTD_CSS } from "../src/lib/blog-skins/index.js";
import {
  BLOG_SKINS, DEFAULT_BLOG_SETTINGS, extractSummaryL0, isBlogSkin, renderBlogIndexHtml,
  renderBlogPostHtml, resolveBlogSkin, type PublicPostRow,
} from "../src/lib/public-blog.js";
import { bearer, setup } from "./attachment-fixture.js";

const base = "https://example.org";
const settings = { ...DEFAULT_BLOG_SETTINGS, id: 1, skin: "magazine" as const, updated_at: "2027-01-02" };
const post: PublicPostRow = {
  id: "p", memo_id: "m", slug: "garden", title: "제목", excerpt_md: null,
  content_md: "# 제목\n\n소개\n\n```python\nprint(1)\n```\n\n끝 문장",
  og_video_url: null, og_image_url: null, series_id: null, series_part: null, series_total: null,
  status: "normal", published_at: "2027-01-01T16:00:00Z", last_synced_at: "2027-01-02", published_by: "author",
  canonical_url: null, hreflang_en_url: null,
};
const hostile = 'sotd"><script>alert(1)</script>';

it("only accepts the exact Award preview key", () => {
  expect(BLOG_SKINS).toContain("sotd");
  expect(resolveBlogSkin("magazine", "sotd")).toBe("sotd");
  expect(resolveBlogSkin("magazine")).toBe("quire");
  for (const value of [hostile, "SOTD", " sotd", "sotd "]) {
    expect(isBlogSkin(value)).toBe(false);
    expect(resolveBlogSkin("magazine", value)).toBe("quire");
  }
});

it("serves scoped editorial styles with automatic and manual themes", () => {
  for (const token of ["prefers-color-scheme: dark", 'data-theme="light"', 'data-theme="dark"', "65ch",
    "clamp(", ":focus-visible", "#fafaf5", "#d14836", "#0b0b0c", "#e05a47", "counter-reset:",
    "counter-increment:", "decimal-leading-zero", "prefers-reduced-motion"]) {
    expect(SOTD_CSS.toLowerCase()).toContain(token);
  }
  const empty = renderBlogIndexHtml([], settings, base, { skin: "sotd" });
  expect(empty).toContain("아직 공개된 글이 없습니다.");
  expect(empty).toContain('class="braidlog-rss"');
});

it.each(["ko", "en"] as const)("renders %s styles, fonts and navigation without leaking previews", lang => {
  const prefix = lang === "ko" ? "" : "/en";
  const opts = { skin: "sotd" as const, lang };
  const index = renderBlogIndexHtml([post, { ...post, slug: "next" }], settings, base, { ...opts, page: 2, totalPages: 3 });
  const article = renderBlogPostHtml(post, settings, base, opts);
  for (const [html, path] of [[index, prefix + "/blog?page=2"], [article, prefix + "/p/garden"]]) {
    const head = html.split("</head>")[0];
    expect(head).toMatch(/<html [^>]*class="[^"]*skin-sotd /);
    expect(head).toContain(`<style>${SOTD_CSS}</style>`);
    expect(head).toContain('name="theme-color" content="#FAFAF5"');
    expect(head).toContain('name="theme-color" content="#0B0B0C"');
    expect(head.match(/<link rel="stylesheet" [^>]+>/g)).toEqual([
      '<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">',
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Serif+KR:wght@500;700;900&amp;display=swap">',
    ]);
    expect(html.replace('<script type="application/ld+json">', "")).not.toContain("<script");
    expect(head).toContain(`<link rel="canonical" href="${base}${path}">`);
    expect(head).toContain(`<meta property="og:url" content="${base}${path}">`);
    expect(head.match(/<link [^>]*hreflang=[^>]+>/g)).toHaveLength(3);
    expect(head).not.toContain("skin=");
    const links = html.match(/<nav class="braidlog-skin-switch"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
    const labels = lang === "ko" ? ["매거진", "종이", "어워드"] : ["Magazine", "Paper", "Award"];
    expect(links?.match(/<a [^>]*>[^<]*<\/a>/g)).toEqual(["quire", "minrock", "sotd"].map((target, i) =>
      `<a href="${path}${html === index ? "&amp;" : "?"}skin=${target}"${target === "sotd" ? ' aria-current="true"' : ""}>${labels[i]}</a>`));
  }
  expect(index.match(lang === "ko" ? /약 1분/g : /1 min read/g)).toHaveLength(2);
  expect(index).toContain(">2027-01-02</time>");
  expect(index).toContain('?page=3&amp;skin=sotd" rel="next"');
  expect(index).toContain('/p/garden?skin=sotd"');
  expect(index).toContain('<p class="braidlog-card-excerpt">소개 끝 문장</p>');
  expect(article).toContain('<meta name="description" content="소개 끝 문장">');
  const canonical = base + prefix + "/p/garden";
  expect(article).toContain(`name="source_url" value="${canonical}"`);
  expect(article).toContain(`&url=${encodeURIComponent(canonical)}"`);
  expect(article).not.toContain("skin%3D");
});

it("previews Award on public routes and leaves stored settings untouched", async () => {
  const { app, storage, publish, note } = await setup();
  const token = await publish(await note("첫눈"));
  const read = async (path: string) => {
    const response = await app.request(path);
    expect(response.status).toBe(200);
    return response.text();
  };
  for (const path of ["/blog", "/en/blog", "/p/garden", "/en/p/garden"]) {
    const html = await read(path);
    expect(html).toContain(" skin-quire ");
    expect(await read(path + "?skin=sotd")).toContain(" skin-sotd ");
    expect(await read(path + "?skin=" + encodeURIComponent(hostile))).toBe(html);
  }
  const stored = () => storage.first("SELECT * FROM blog_settings WHERE id = 1");
  const original = await stored();
  expect(original).toMatchObject({ skin: "magazine" });
  const response = await app.request("/api/v1/blog/settings", {
    method: "PUT", headers: { ...bearer(token), "Content-Type": "application/json" }, body: JSON.stringify({ skin: "sotd" }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ preview_url: "/blog?skin=sotd", settings: original });
  expect(await stored()).toEqual(original);
});

it("removes whole fenced blocks through the matching close or end of input", () => {
  expect(extractSummaryL0(post.content_md)).toBe("소개 끝 문장");
  expect(extractSummaryL0("앞\r\n  ~~~text\r\n명령\r\n  ~~~\r\n뒤")).toBe("앞 뒤");
  expect(extractSummaryL0("앞\n````md\n```\n예시\n~~~\n````\n뒤")).toBe("앞 뒤");
  for (const marker of ["```", "~~~"]) {
    expect(extractSummaryL0("소개\n" + marker + "powershell\nGet-Item\n끝")).toBe("소개");
  }
});

it("keeps prose, adjacent link labels and inline identifiers within the summary limit", () => {
  expect(extractSummaryL0("# 제목\n![표지](/a.png)\n## 소개\n> **하나** *둘* [가](/a)[나](/b) `a_b`"))
    .toBe("소개 하나 둘 가 나 `a_b`");
  expect(extractSummaryL0("[링크](/a)는 `[이름](주소)`로 표시")).toBe("링크는 `[이름](주소)`로 표시");
  expect(extractSummaryL0("~~~text\n" + "x".repeat(210) + "\n~~~\n" + "가".repeat(201))).toBe("가".repeat(200));
});
