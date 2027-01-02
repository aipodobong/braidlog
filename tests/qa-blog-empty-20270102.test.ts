import { expect, it } from "vitest";
import { DEFAULT_BLOG_SETTINGS, renderBlogIndexHtml } from "../src/lib/public-blog.js";

it.each(["ko", "en"] as const)("shows the empty blog card only without posts (%s)", lang => {
  const settings = { ...DEFAULT_BLOG_SETTINGS, id: 1, updated_at: "2027-01-02" };
  const post = { slug: "sample", title: "Sample", content_md: "Body", excerpt_md: null,
    series_id: null, series_part: null, series_total: null, published_at: "2027-01-01" };
  const message = lang === "ko" ? "아직 공개된 글이 없습니다." : "No posts published yet.";
  expect(renderBlogIndexHtml([], settings, "https://example.org", { lang })).toContain(message);
  expect(renderBlogIndexHtml([post], settings, "https://example.org", { lang })).not.toContain(message);
});
