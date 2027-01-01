import { expect, it, onTestFinished, vi } from "vitest";
import { generateRssXml, renderBlogIndexHtml, type BlogSettingsRow, type PublicPostRow } from "../src/lib/public-blog.js";
import { setupNote } from "./perf-fixture.js";

it("renders both locales byte-for-byte from narrow index and feed queries", async () => {
  const { app, storage, id } = await setupNote();
  await app.request("/blog");
  await storage.execute(
    `INSERT INTO public_posts (id, memo_id, slug, title, content_md, excerpt_md, series_id, series_part,
      series_total, published_at, published_by, last_synced_at, published_html)
     VALUES ('p', ?, 'sample', 'Card title', '![cover](https://example.com/cover.jpg)', 'Card excerpt',
      'series', 2, 3, '2026-01-01T00:00:00Z', 'owner', '2026-01-01T00:00:00Z', 'unused')`, [id],
  );
  const posts = await storage.query<PublicPostRow>("SELECT * FROM public_posts");
  const settings = (await storage.first<BlogSettingsRow>("SELECT * FROM blog_settings"))!;
  const batch = vi.spyOn(storage, "batch");
  const query = vi.spyOn(storage, "query");
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => { vi.useRealTimers(); });
  for (const lang of ["ko", "en"] as const) {
    const prefix = lang === "en" ? "/en" : "";
    const html = await (await app.request(prefix + "/blog")).text();
    expect(html).toBe(renderBlogIndexHtml(posts, settings, "http://localhost", { lang }));
    expect(html).toContain("Card title");
    expect(html).toContain("Card excerpt");
    expect(html).toMatch(/braidlog-series-badge">[^<]*2\/3/);
    expect(html).toContain('property="og:image" content="https://example.com/cover.jpg"');
    const xml = await (await app.request(prefix + "/rss.xml")).text();
    expect(xml).toBe(generateRssXml(posts, settings, "http://localhost", { lang }));
  }
  const reads = [
    ...batch.mock.calls.flatMap(([specs]) => specs.map(s => s.sql)),
    ...query.mock.calls.map(([sql]) => sql),
  ].filter(sql => /FROM public_posts WHERE.*ORDER BY published_at DESC/s.test(sql));
  expect(reads).toHaveLength(4);
  for (const sql of reads) expect(sql).not.toMatch(/SELECT\s+\*|published_html|draft_html/i);
});
