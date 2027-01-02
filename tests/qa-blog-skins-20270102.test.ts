import { expect, it } from "vitest";
import {
  BLOG_SKINS, DEFAULT_BLOG_SETTINGS, isBlogSkin, markdownToHtml, renderBlogIndexHtml,
  renderBlogPostHtml, resolveBlogSkin, type BlogSkin, type PublicPostRow,
} from "../src/lib/public-blog.js";
import { MINROCK_CSS, QUIRE_CSS } from "../src/lib/blog-skins/index.js";
import { bearer, setup } from "./attachment-fixture.js";

const base = "https://example.org";
const settings = { ...DEFAULT_BLOG_SETTINGS, id: 1, skin: "magazine" as const, updated_at: "2027-01-02" };
const post: PublicPostRow = {
  id: "p", memo_id: "m", slug: "garden", title: "겨울 정원", content_md: "첫눈", excerpt_md: null,
  og_video_url: null, og_image_url: null, series_id: null, series_part: null, series_total: null,
  status: "normal", published_at: "2027-01-01", last_synced_at: "2027-01-01", published_by: "author",
  canonical_url: null, hreflang_en_url: null,
};
const hostile = "<script>alert(1)</script>";
const invalid = ["../../x", hostile, "QUIRE", "", "a".repeat(10000), " quire", "constructor"];

it("only remaps the stored legacy default and accepts exact preview names", () => {
  expect(DEFAULT_BLOG_SETTINGS.skin).toBe("quire");
  expect(resolveBlogSkin("magazine")).toBe("quire");
  expect(resolveBlogSkin("unknown", "minrock")).toBe("minrock");
  for (const skin of BLOG_SKINS) {
    expect(resolveBlogSkin("magazine", skin)).toBe(skin);
    if (skin !== "magazine") expect(resolveBlogSkin(skin)).toBe(skin);
  }
  for (const value of invalid) {
    expect(isBlogSkin(value)).toBe(false);
    expect(resolveBlogSkin("magazine", value)).toBe("quire");
    expect(resolveBlogSkin("docs", value)).toBe("docs");
  }
  const opts = { skin: hostile as BlogSkin };
  expect(renderBlogIndexHtml([], settings, base, opts)).toBe(renderBlogIndexHtml([], settings, base));
  expect(renderBlogPostHtml(post, settings, base, opts)).toBe(renderBlogPostHtml(post, settings, base));
});

it.each(["quire", "minrock"] as const)("keeps %s local to the page and its navigation", skin => {
  const css = skin === "quire" ? QUIRE_CSS : MINROCK_CSS;
  for (const rule of ["prefers-color-scheme: dark", 'data-theme="light"', 'data-theme="dark"', "65ch", "clamp(", ":focus-visible"]) {
    expect(css).toContain(rule);
  }
  for (const lang of ["ko", "en"] as const) {
    const prefix = lang === "ko" ? "" : "/en";
    const index = renderBlogIndexHtml([post], settings, base, { skin, lang, page: 2, totalPages: 3 });
    const article = renderBlogPostHtml(post, settings, base, { skin, lang });
    for (const [html, path] of [[index, prefix + "/blog?page=2"], [article, prefix + "/p/garden"]]) {
      expect(html).toContain(`skin-${skin} lang-${lang}"`);
      expect(html).toContain(`<style>${css}</style>`);
      expect(html).toContain(`<link rel="canonical" href="${base}${path}">`);
      expect(html).toContain(`<meta property="og:url" content="${base}${path}">`);
      expect(html.match(/<link [^>]*hreflang=[^>]+>/g)).toHaveLength(3);
      expect(html).not.toMatch(/<[^>]*hreflang=[^>]*skin=|<[^>]*skin=[^>]*hreflang=/);
      for (const target of ["quire", "minrock"]) {
        const href = path + (html === index ? "&amp;" : "?") + "skin=" + target;
        expect(html).toContain(`<a href="${href}"${target === skin ? ' aria-current="true"' : ""}>`);
      }
      expect(html.replace('<script type="application/ld+json">', "")).not.toContain("<script");
    }
    const canonical = base + prefix + "/p/garden";
    expect(article).toContain(`name="source_url" value="${canonical}"`);
    expect(article).toContain(`&url=${encodeURIComponent(canonical)}"`);
    expect(article).not.toContain("skin%3D");
    if (skin === "minrock") {
      expect(index).toContain('?page=3&amp;skin=minrock" rel="next"');
      expect(index).toContain('/p/garden?skin=minrock"');
    }
  }
});

it("routes valid and invalid previews without persisting them or changing the legacy CSS", async () => {
  const { app, storage, publish, note } = await setup();
  const token = await publish(await note("첫눈"));
  const read = async (path: string) => {
    const response = await app.request(path);
    expect(response.status).toBe(200);
    return response.text();
  };
  expect(await read("/blog")).toContain("braidlog-index skin-quire");
  expect(await read("/blog?skin=magazine")).toContain("braidlog-index skin-magazine");
  for (const path of ["/blog", "/en/blog", "/p/garden", "/en/p/garden"]) {
    const html = await read(path);
    expect(html).toContain(" skin-quire ");
    expect(await read(path + "?skin=minrock")).toContain(" skin-minrock ");
    expect(await read(path + "?skin=" + encodeURIComponent(hostile))).toBe(html);
  }
  const put = (skin: unknown) => app.request("/api/v1/blog/settings", {
    method: "PUT", headers: { ...bearer(token), "Content-Type": "application/json" }, body: JSON.stringify({ skin }),
  });
  const stored = () => storage.first("SELECT * FROM blog_settings WHERE id = 1");
  const original = await stored();
  expect(original).toMatchObject({ skin: "magazine" });
  for (const skin of ["quire", "minrock"]) {
    const response = await put(skin);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ preview_url: "/blog?skin=" + skin, settings: original });
  }
  for (const skin of [...invalid, null, 1]) {
    const response = await put(skin);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "ERR|invalid_skin" });
  }
  expect(await stored()).toEqual(original);
});

it("renders escaped Markdown quotes without interpreting quoted code", () => {
  const html = markdownToHtml("> 첫눈\n\n```txt\nexample\n> code\n```");
  expect(html).toContain("<blockquote>첫눈</blockquote>");
  expect(html).toContain("&gt; code");
});
