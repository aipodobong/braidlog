import { expect, it } from "vitest";
import { DEFAULT_BLOG_SETTINGS, markdownToHtml, renderBlogPostHtml, type PublicPostRow } from "../src/lib/public-blog.js";
import { MINROCK_CSS, QUIRE_CSS, SOTD_CSS } from "../src/lib/blog-skins/index.js";

it("keeps the Cloudflare card instructions literal and resumes prose immediately", () => {
  const code = [
    "세련된 다크 네이비 배경...", "", "왼쪽에서 오른쪽으로 4개의 큰 카드:", "",
    '1. 첫 번째 카드 — "1. 폰으로 말하기"',
    "   - 아이콘: 스마트폰과 AI 비서",
    "   - 작은 설명: **내 폰 피클에게 시키기**", "",
    '2. 두 번째 카드 — "2. 일회용 비밀 통로"',
    "   - 명령: `cloudflared tunnel --url http://localhost:8000`",
    '- 첫 번째 카드 — "1. 폰으로 말하기"', "- 두 번째 카드", "# 제목", "---",
  ].join("\n");
  const html = markdownToHtml("도입\n```text\n" + code + "\n```\n**주의**\n## 다음 제목");
  expect(html).toBe('<p>도입</p><pre><code class="language-text">' + code.replaceAll('"', "&quot;") +
    "</code></pre><p><strong>주의</strong>\n</p><h2>다음 제목</h2>");
});

it("matches fence character and length, accepts CRLF and escapes unclosed samples", () => {
  expect(markdownToHtml('   ~~~c++" onclick=x\r\n<tag> &\r\n```\r\n ~~~~\r\n끝'))
    .toBe('<pre><code class="language-c++">&lt;tag&gt; &amp;\n```</code></pre><p>끝</p>');
  expect(markdownToHtml("````\n```\n# raw\n````\n~~~\n- raw\n\nhttps://example.org"))
    .toBe('<pre><code class="language-">```\n# raw</code></pre><pre><code class="language-">- raw\n\nhttps://example.org</code></pre>');
});

it("separates rules, lists and paragraphs without blank lines", () => {
  const html = markdownToHtml("앞\n---\n ***  \n   ____\n1. 하나\n2. 둘\n- 셋\n뒤");
  expect(html.replace(/\n/g, "")).toBe("<p>앞</p><hr><hr><hr><ol><li>하나</li><li>둘</li></ol><ul><li>셋</li></ul><p>뒤</p>");
});

it("keeps table breaks, escaping, links and quotes scoped to prose", () => {
  const html = markdownToHtml("# 제목\n> 첫눈\n```txt\n> code\n```\n[[글|표시]] `https://x.org`\n\n| a |\n|---|\n| <i><br> https://x.org |", "제목");
  expect(html).toContain('<blockquote>첫눈</blockquote><pre><code class="language-txt">&gt; code</code></pre>');
  expect(html).toContain("표시 <code>https://x.org</code>");
  expect(html).toContain('<td>&lt;i&gt;<br> <a href="https://x.org"');
  expect(html).not.toMatch(/<h1|<p>\s*<(?:div|blockquote|pre|\/p)/);
});

const settings = { ...DEFAULT_BLOG_SETTINGS, id: 1, updated_at: "2027-01-02" };
const cover = "/api/v1/files/x.webp";
const other = "/api/v1/files/y.webp";
const post: PublicPostRow = {
  id: "p", memo_id: "m", slug: "sample", title: "제목", excerpt_md: null,
  content_md: `![cover](${cover})\n본문\n![other](${other})\n![repeat](${cover})`,
  og_video_url: null, og_image_url: null, series_id: null, series_part: null, series_total: null,
  status: "normal", published_at: "2027-01-01", last_synced_at: "2027-01-01", published_by: "author",
  canonical_url: null, hreflang_en_url: null,
};
const base = "https://example.org";

for (const skin of ["quire", "minrock", "sotd"] as const) {
  it(`${skin} renders the cover once and preserves other figures`, () => {
    const html = renderBlogPostHtml(post, settings, base, { skin });
    expect(html.match(/<img\b/g)).toHaveLength(2);
    expect(html.match(/<img src="\/api\/v1\/files\/x.webp"/g)).toHaveLength(1);
    expect(html).toContain(`<img src="${other}"`);
    expect(html).not.toMatch(/<figcaption>(cover|repeat)/);
    expect(html).toContain(`<meta property="og:image" content="${cover}">`);
  });

  it(`${skin} wraps long code and scales mobile headings`, () => {
    const css = { quire: QUIRE_CSS, minrock: MINROCK_CSS, sotd: SOTD_CSS }[skin];
    for (const rule of [
      "clamp(.9375rem, .35vw + .75rem, 1.0625rem)", "clamp(1.6rem, 6vw, 2.2rem)",
      "clamp(1.25rem, 4.6vw, 1.4rem)", "clamp(1.08rem, 3.8vw, 1.15rem)",
      "hr { border: 0; border-top: 1px solid var(--border)", "pre code { font: inherit",
    ]) expect(css).toContain(rule);
    expect(css).toMatch(/ pre \{[^}]*12\.5px[^}]*13px[^}]*line-height: 1\.55;[^}]*white-space: pre-wrap;[^}]*overflow-wrap: anywhere/);
    expect(css).not.toContain("white-space: pre;");
  });
}

it("matches explicit OG media after proxying query parameters", () => {
  const url = "https://example.org/i?a=1&b=2";
  const content_md = `<meta property="og:image" content="${url}">\n![image](${url})`;
  const html = renderBlogPostHtml({ ...post, content_md }, settings, base);
  expect(html.match(/<img\b/g)).toHaveLength(1);
  expect(html).toContain(`src="/api/v1/proxy/image?url=${encodeURIComponent(url)}"`);
});

it("decodes baked attributes, preserving mixed figures and content without a hero", () => {
  const content_md = `![cover](${cover}?a=1&b=2)`;
  const kept = `<figure>본문<img data-src="${cover}" src="${other}"><figcaption>설명</figcaption></figure>`;
  const articleHtml = `<img src='${cover}?a=1&amp;b=2'>` + kept.replace("본문", `본문<img src="${cover}?a=1&#38;b=2">`);
  const html = renderBlogPostHtml({ ...post, content_md }, settings, base, { articleHtml });
  expect(html).toContain(kept);
  expect(html.match(/<img\b/g)).toHaveLength(2);
  expect(renderBlogPostHtml({ ...post, content_md: "글" }, settings, base, { articleHtml })).toContain(articleHtml);
});

it("keeps baked captions and leaves text-only posts alone", () => {
  const articleHtml = `<figure><img src="${cover}"><figcaption>설명</figcaption></figure>`;
  expect(renderBlogPostHtml(post, settings, base, { articleHtml }))
    .toContain("<figure><figcaption>설명</figcaption></figure>");
  const plain = renderBlogPostHtml({ ...post, content_md: "본문" }, settings, base);
  expect(plain).toContain('<div class="braidlog-article-content"><p>본문</p></div>');
  expect(plain).not.toContain("<img ");
});
