// Public Blog Mode — route handlers.
// Human-only write routes (403 for agent tokens), public read routes (no auth, never query private `notes`).
import { MAX_INGEST_BYTES } from "../constants.js";
import { errText, batchChanges } from "../errors.js";
import { readJsonBody } from "../http/body.js";
import { randomHex } from "../http/keys.js";
import {
  scanPublicPii,
  extractOgMedia,
  ensurePublicBlogSchema,
  DEFAULT_BLOG_SETTINGS,
  type BlogSettingsRow,
  type PublicPostRow,
  renderBlogPostHtml,
  renderBlogIndexHtml,
  generateSitemapXml,
  generateRobotsTxt,
  generateRssXml,
  generateAdsTxt,
  pingIndexNow,
  extractSummaryL0,
} from "../../lib/public-blog.js";
import { BLOG_DDL, BLOG_SQL } from "../../storage/schema.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, AuthIdentity } from "../types.js";

const SLUG_RE = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

const SETTINGS_FIELD_MAP: Record<string, string> = {
  skin: "skin",
  custom_domain: "custom_domain",
  customDomain: "custom_domain",
  adsense_pub_id: "adsense_pub_id",
  adsensePubId: "adsense_pub_id",
  adsense_slot_id: "adsense_slot_id",
  adsenseSlotId: "adsense_slot_id",
  adsense_auto_ads: "adsense_auto_ads",
  adsenseAutoAds: "adsense_auto_ads",
  indexnow_key: "indexnow_key",
  indexnowKey: "indexnow_key",
  newsletter_enabled: "newsletter_enabled",
  newsletterEnabled: "newsletter_enabled",
  site_title: "site_title",
  siteTitle: "site_title",
  site_description: "site_description",
  siteDescription: "site_description",
  author_name: "author_name",
  authorName: "author_name",
  author_bio: "author_bio",
  authorBio: "author_bio",
  author_avatar_url: "author_avatar_url",
  authorAvatarUrl: "author_avatar_url",
  social_twitter: "social_twitter",
  socialTwitter: "social_twitter",
  social_github: "social_github",
  socialGithub: "social_github",
  social_linkedin: "social_linkedin",
  socialLinkedin: "social_linkedin",
};

export function registerPublicBlogRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate, ensureExtraTables, actorSet, emitChange } = ctx;

  // ============================================================
  // HELPERS
  // ============================================================

  /** Ensure blog tables exist (idempotent). */
  async function ensureBlogTables(): Promise<Response | null> {
    try {
      if (typeof (deps.storage as any)?.prepare === "function") {
        ensurePublicBlogSchema(deps.storage as any);
      } else {
        if (typeof ensureExtraTables === "function") {
          await ensureExtraTables();
        }
        for (const stmt of BLOG_DDL) {
          if (stmt.trim()) await deps.storage.execute(stmt);
        }
      }
      return null;
    } catch {
      return new Response("ERR|blog_unavailable", { status: 503 });
    }
  }

  /** Get blog settings (singleton row, create defaults if missing). */
  async function getBlogSettings(): Promise<BlogSettingsRow> {
    let row = await deps.storage.first<BlogSettingsRow>("SELECT * FROM blog_settings WHERE id = 1");
    if (!row) {
      const now = new Date().toISOString();
      await deps.storage.execute(
        `INSERT INTO blog_settings (id, skin, custom_domain, adsense_pub_id, adsense_slot_id, adsense_auto_ads, indexnow_key, newsletter_enabled, site_title, site_description, author_name, author_bio, author_avatar_url, social_twitter, social_github, social_linkedin, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          DEFAULT_BLOG_SETTINGS.skin,
          DEFAULT_BLOG_SETTINGS.custom_domain,
          DEFAULT_BLOG_SETTINGS.adsense_pub_id,
          DEFAULT_BLOG_SETTINGS.adsense_slot_id,
          DEFAULT_BLOG_SETTINGS.adsense_auto_ads,
          DEFAULT_BLOG_SETTINGS.indexnow_key,
          DEFAULT_BLOG_SETTINGS.newsletter_enabled,
          DEFAULT_BLOG_SETTINGS.site_title,
          DEFAULT_BLOG_SETTINGS.site_description,
          DEFAULT_BLOG_SETTINGS.author_name,
          DEFAULT_BLOG_SETTINGS.author_bio,
          DEFAULT_BLOG_SETTINGS.author_avatar_url,
          DEFAULT_BLOG_SETTINGS.social_twitter,
          DEFAULT_BLOG_SETTINGS.social_github,
          DEFAULT_BLOG_SETTINGS.social_linkedin,
          now,
        ],
      );
      row = await deps.storage.first<BlogSettingsRow>("SELECT * FROM blog_settings WHERE id = 1");
    }
    return row!;
  }

  /** Get base URL for canonical links (ignore untrusted X-Forwarded-Host). */
  function getBaseUrl(c: { req: { url: string } }, settings: BlogSettingsRow): string {
    if (settings.custom_domain && DOMAIN_RE.test(settings.custom_domain)) {
      return `https://${settings.custom_domain}`;
    }
    return new URL(c.req.url).origin;
  }

  /** Require human authentication (403 for agent tokens, 401 for none). */
  async function requireHuman(
    c: { req: { header: (k: string) => string | undefined; method: string; path: string }; set: (k: "auth", v: AuthIdentity) => void; get: (k: "auth") => AuthIdentity; text: (body: string, status: 401 | 403) => Response }
  ): Promise<Response | null> {
    const authErr = await authenticate(c, true) as unknown;
    if (authErr instanceof Response) return authErr;
    let auth = c.get("auth");
    if (!auth && authErr && typeof authErr === "object" && "kind" in authErr) {
      auth = authErr as AuthIdentity;
      c.set("auth", auth);
    }
    if (!auth) {
      return c.text(errText("unauthorized", 401).body, 401);
    }
    if (auth.kind !== "human") {
      return c.text(errText("public_blog_forbidden", 403).body, 403);
    }
    return null;
  }

  /** Generate a URL-safe slug from a title (supports Korean/Unicode NFC without Jamo decomposition). */
  function generateSlug(title: string): string {
    const slug = title
      .toLowerCase()
      .normalize("NFC")
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .trim()
      .replace(/[\s-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80);
    if (!slug || slug.startsWith("shr_")) {
      return `post-${randomHex(4)}`;
    }
    return slug;
  }

  /** Ensure slug is unique by appending -2, -3, etc. */
  async function ensureUniqueSlug(baseSlug: string): Promise<string> {
    let slug = baseSlug;
    let suffix = 2;
    while (true) {
      const exists = await deps.storage.first<{ id: string }>("SELECT id FROM public_posts WHERE slug = ?", [slug]);
      if (!exists) return slug;
      slug = `${baseSlug}-${suffix++}`;
    }
  }

  // ============================================================
  // HUMAN-ONLY WRITE ROUTES (under /api/v1)
  // ============================================================

  // POST /api/v1/public-posts/publish — publish a note as a public blog post
  app.post(`${prefix}/public-posts/publish`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;

    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const auth = c.get("auth");
    const body = ((await readJsonBody(c, 128 * 1024)).value ?? {}) as Record<string, any>;

    if (!body?.memo_id || typeof body.memo_id !== "string") {
      return c.text(errText("bad_request", 400).body, 400);
    }

    // Fetch the source note (private data — only humans can reach here)
    const memo = await deps.storage.first<{
      id: string;
      title: string;
      content: string;
      updated_at: string;
      created_at: string;
    }>("SELECT id, title, content, updated_at, created_at FROM memos WHERE id = ? AND status != 'trashed'", [body.memo_id]);

    if (!memo) {
      return c.text(errText("page_not_found", 404).body, 404);
    }

    // PII scan on title, excerpt, and full content
    const pii = scanPublicPii([memo.title, body.excerpt_md ?? "", memo.content].join("\n"));
    if (!pii.ok) {
      return c.json({ ok: false, error: "ERR|pii_detected", count: pii.matches.length }, 400);
    }

    // Extract OG media
    const ogMedia = extractOgMedia(memo.content);

    // Generate/validate slug (disallow shr_ prefix reserved for private share links)
    const baseSlug = body.slug?.trim() ? body.slug.trim() : generateSlug(memo.title);
    if (!SLUG_RE.test(baseSlug) || baseSlug.startsWith("shr_")) {
      return c.json({ ok: false, error: "ERR|invalid_slug" }, 400);
    }
    const slug = await ensureUniqueSlug(baseSlug);

    // Check if already published
    const existing = await deps.storage.first<{ id: string }>("SELECT id FROM public_posts WHERE memo_id = ?", [memo.id]);
    if (existing) {
      return c.json({ ok: false, error: "ERR|already_published", post_id: existing.id }, 409);
    }

    const now = new Date().toISOString();
    const postId = crypto.randomUUID();
    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);

    const encodedSlug = encodeURIComponent(slug);
    const canonicalUrl = `${baseUrl}/p/${encodedSlug}`;
    const hreflangEnUrl = body.hreflang_en_slug?.trim()
      ? `${baseUrl}/en/p/${encodeURIComponent(body.hreflang_en_slug.trim())}`
      : `${baseUrl}/en/p/${encodedSlug}`;

    // Insert public post snapshot
    await deps.storage.execute(
      `INSERT INTO public_posts (id, memo_id, slug, title, content_md, excerpt_md, og_video_url, og_image_url, series_id, series_part, series_total, status, published_at, published_by, last_synced_at, canonical_url, hreflang_en_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'normal', ?, ?, ?, ?, ?)`,
      [
        postId,
        memo.id,
        slug,
        memo.title,
        memo.content,
        body.excerpt_md?.trim() ?? null,
        ogMedia.videoUrl,
        ogMedia.imageUrl,
        body.series_id?.trim() ?? null,
        body.series_part ?? null,
        body.series_total ?? null,
        now,
        auth.agentId,
        now,
        canonicalUrl,
        hreflangEnUrl,
      ],
    );

    // Emit change event
    await (emitChange as any)(c, "public_post.published", { id: memo.id, version: null }, auth.agentId, { post_id: postId, slug });

    // Ping IndexNow
    await pingIndexNow(settings, [canonicalUrl, hreflangEnUrl], baseUrl);

    return c.json({ ok: true, id: postId, slug, url: canonicalUrl, en_url: hreflangEnUrl }, 201);
  });

  // POST /api/v1/public-posts/unpublish — remove a public blog post
  app.post(`${prefix}/public-posts/unpublish`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;

    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const auth = c.get("auth");
    const body = ((await readJsonBody(c, 128 * 1024)).value ?? {}) as Record<string, any>;

    if (!body?.memo_id && !body?.post_id && !body?.slug) {
      return c.text(errText("bad_request", 400).body, 400);
    }

    let where = "";
    const params: string[] = [];
    if (body.memo_id) { where = "memo_id = ?"; params.push(body.memo_id); }
    else if (body.post_id) { where = "id = ?"; params.push(body.post_id); }
    else { where = "slug = ?"; params.push(body.slug!); }

    const res = await deps.storage.execute(`DELETE FROM public_posts WHERE ${where}`, params);

    if (batchChanges(res) === 0) {
      return c.text(errText("page_not_found", 404).body, 404);
    }

    await (emitChange as any)(c, "public_post.unpublished", { id: body.memo_id ?? "", version: null }, auth.agentId, { post_id: body.post_id, slug: body.slug });

    return c.json({ ok: true, unpublished: true });
  });

  // GET /api/v1/public-posts/by-memo/:memoId — check public blog status for a memo (human-only)
  app.get(`${prefix}/public-posts/by-memo/:memoId`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;

    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const memoId = c.req.param("memoId");
    const post = await deps.storage.first<{ id: string; slug: string; status: string; published_at: string; canonical_url: string | null }>(
      "SELECT id, slug, status, published_at, canonical_url FROM public_posts WHERE memo_id = ?",
      [memoId],
    );

    if (!post || post.status !== "normal") {
      return c.json({ ok: true, published: false, post: null });
    }
    return c.json({ ok: true, published: true, post });
  });

  // GET /api/v1/blog/settings — get blog configuration
  app.get(`${prefix}/blog/settings`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;

    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    return c.json({ ok: true, settings });
  });

  // PUT /api/v1/blog/settings — update blog configuration
  app.put(`${prefix}/blog/settings`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;

    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const auth = c.get("auth");
    const body = ((await readJsonBody(c, 128 * 1024)).value ?? {}) as Record<string, any>;

    if (!body || Object.keys(body).length === 0) {
      return c.text(errText("bad_request", 400).body, 400);
    }

    // Validate skin
    if (body.skin && !["magazine", "docs", "minimal"].includes(body.skin)) {
      return c.json({ ok: false, error: "ERR|invalid_skin" }, 400);
    }

    // Validate boolean fields
    if (body.adsense_auto_ads !== undefined && ![0, 1].includes(Number(body.adsense_auto_ads))) {
      return c.json({ ok: false, error: "ERR|invalid_adsense_auto_ads" }, 400);
    }
    if (body.newsletter_enabled !== undefined && ![0, 1].includes(Number(body.newsletter_enabled))) {
      return c.json({ ok: false, error: "ERR|invalid_newsletter_enabled" }, 400);
    }

    const now = new Date().toISOString();
    const fields: string[] = [];
    const params: (string | number | null)[] = [];

    for (const [rawKey, rawValue] of Object.entries(body)) {
      if (rawValue === undefined) continue;
      const column = SETTINGS_FIELD_MAP[rawKey];
      if (!column) {
        return c.json({ ok: false, error: "ERR|invalid_setting_key" }, 400);
      }
      let value = rawValue as string | number | null;
      if (column === "custom_domain" && typeof value === "string") {
        const trimmed = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
        if (trimmed && !DOMAIN_RE.test(trimmed)) {
          return c.json({ ok: false, error: "ERR|invalid_domain" }, 400);
        }
        value = trimmed || null;
      }
      if (column === "adsense_auto_ads" || column === "newsletter_enabled") {
        value = value ? 1 : 0;
      }
      fields.push(`${column} = ?`);
      params.push(value);
    }
    if (fields.length === 0) {
      return c.text(errText("bad_request", 400).body, 400);
    }
    fields.push("updated_at = ?");
    params.push(now);

    await deps.storage.execute(`UPDATE blog_settings SET ${fields.join(", ")} WHERE id = 1`, params);

    await (emitChange as any)(c, "blog.settings_updated", { id: "1", version: null }, auth.agentId, {});

    const settings = await getBlogSettings();
    return c.json({ ok: true, settings });
  });

  // POST /api/v1/blog/split-series — split a long note into series drafts for human review
  app.post(`${prefix}/blog/split-series`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;

    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const auth = c.get("auth");
    const body = ((await readJsonBody(c, 128 * 1024)).value ?? {}) as Record<string, any>;

    if (!body?.memo_id || typeof body.memo_id !== "string") {
      return c.text(errText("bad_request", 400).body, 400);
    }
    const parts = Math.max(2, Math.min(10, Math.floor(Number(body.parts) || 2)));

    const memo = await deps.storage.first<{ id: string; title: string; content: string }>(
      "SELECT id, title, content FROM memos WHERE id = ? AND status != 'trashed'",
      [body.memo_id],
    );

    if (!memo) {
      return c.text(errText("page_not_found", 404).body, 404);
    }

    // PII scan
    const pii = scanPublicPii(`${memo.title}\n${memo.content}`);
    if (!pii.ok) {
      return c.json({ ok: false, error: "ERR|pii_detected", count: pii.matches.length }, 400);
    }

    // Simple split by headings (H2) or equal paragraph chunks; merge trailing sections into last part
    const content = memo.content;
    const headingSplits = content.split(/\n(?=##\s+)/).filter((s) => s.trim());
    let chunks: string[];

    if (headingSplits.length >= parts) {
      chunks = headingSplits.slice(0, parts - 1);
      chunks.push(headingSplits.slice(parts - 1).join("\n"));
    } else {
      // Equal character split at paragraph boundaries
      const paragraphs = content.split(/\n\n+/);
      const perPart = Math.ceil(paragraphs.length / parts);
      chunks = [];
      for (let i = 0; i < parts; i++) {
        const part = paragraphs.slice(i * perPart, (i + 1) * perPart).join("\n\n");
        if (part.trim()) chunks.push(part);
      }
      while (chunks.length < parts) chunks.push("");
    }

    const seriesId = `series_${randomHex(8)}`;
    const now = new Date().toISOString();
    const createdDrafts: Array<{ id: string; part: number; title: string }> = [];

    for (let i = 0; i < chunks.length; i++) {
      const partNumber = i + 1;
      const partTitle = body.part_titles?.[i]?.trim() || `${memo.title} (Part ${partNumber})`;
      const partContent = chunks[i].trim();
      if (!partContent) continue;

      const partOgMedia = extractOgMedia(partContent);
      const excerptMd = partOgMedia.imageUrl ? "" : extractSummaryL0(partContent, 160);
      const draftId = crypto.randomUUID();

      await deps.storage.execute(
        `INSERT INTO blog_series_drafts (id, series_id, part_number, title, content_md, excerpt_md, og_video_url, og_image_url, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
        [
          draftId,
          seriesId,
          partNumber,
          partTitle,
          partContent,
          excerptMd,
          partOgMedia.videoUrl,
          partOgMedia.imageUrl,
          now,
          now,
        ],
      );

      createdDrafts.push({ id: draftId, part: partNumber, title: partTitle });
    }

    await (emitChange as any)(c, "blog.series_split", { id: memo.id, version: null }, auth.agentId, { series_id: seriesId, parts: createdDrafts.length });

    return c.json({ ok: true, series_id: seriesId, drafts: createdDrafts });
  });

  // ============================================================
  // PUBLIC READ ROUTES (no auth, never query private `notes`)
  // ============================================================

  // GET /blog — blog index (Korean)
  app.get("/blog", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);

    const page = Math.max(1, parseInt(c.req.query("page") ?? "1", 10));
    const limit = 10;
    const offset = (page - 1) * limit;

    const [posts, totalResult] = await Promise.all([
      deps.storage.query<PublicPostRow>(
        `SELECT * FROM public_posts WHERE status = 'normal' ORDER BY published_at DESC LIMIT ? OFFSET ?`,
        [limit, offset],
      ),
      deps.storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM public_posts WHERE status = 'normal'"),
    ]);

    const totalPosts = totalResult?.c ?? 0;
    const totalPages = Math.ceil(totalPosts / limit);

    const html = renderBlogIndexHtml(posts, settings, baseUrl, { lang: "ko", page, totalPages, totalPosts });
    return c.html(html, 200, { "Cache-Control": "public, max-age=60" });
  });

  // GET /en/blog — blog index (English)
  app.get("/en/blog", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);

    const page = Math.max(1, parseInt(c.req.query("page") ?? "1", 10));
    const limit = 10;
    const offset = (page - 1) * limit;

    const [posts, totalResult] = await Promise.all([
      deps.storage.query<PublicPostRow>(
        `SELECT * FROM public_posts WHERE status = 'normal' ORDER BY published_at DESC LIMIT ? OFFSET ?`,
        [limit, offset],
      ),
      deps.storage.first<{ c: number }>("SELECT COUNT(*) AS c FROM public_posts WHERE status = 'normal'"),
    ]);

    const totalPosts = totalResult?.c ?? 0;
    const totalPages = Math.ceil(totalPosts / limit);

    const html = renderBlogIndexHtml(posts, settings, baseUrl, { lang: "en", page, totalPages, totalPosts });
    return c.html(html, 200, { "Cache-Control": "public, max-age=60" });
  });

  // GET /p/:slug — single post (Korean)
  app.get("/p/:slug", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const slug = decodeURIComponent(c.req.param("slug"));
    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);

    const post = await deps.storage.first<PublicPostRow>(
      "SELECT * FROM public_posts WHERE slug = ? AND status = 'normal'",
      [slug],
    );

    if (!post) {
      return c.text("Not Found", 404);
    }

    // Increment view counter (fire-and-forget)
    const today = new Date().toISOString().slice(0, 10);
    deps.storage.execute(
      `INSERT INTO blog_views (post_id, date, count) VALUES (?, ?, 1)
       ON CONFLICT(post_id, date) DO UPDATE SET count = count + 1`,
      [post.id, today],
    ).catch(() => {});

    const [seriesPosts, recentPosts] = await Promise.all([
      post.series_id
        ? deps.storage.query<{ part: number; slug: string; title: string }>(
            `SELECT series_part AS part, slug, title FROM public_posts WHERE series_id = ? AND status = 'normal' ORDER BY series_part`,
            [post.series_id],
          )
        : Promise.resolve([]),
      deps.storage.query<{ slug: string; title: string }>(
        `SELECT slug, title FROM public_posts WHERE status = 'normal' AND slug != ? ORDER BY published_at DESC LIMIT 5`,
        [slug],
      ),
    ]);

    const html = renderBlogPostHtml(post, settings, baseUrl, { lang: "ko", seriesPosts, recentPosts });
    return c.html(html, 200, { "Cache-Control": "public, max-age=60" });
  });

  // GET /en/p/:slug — single post (English)
  app.get("/en/p/:slug", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const slug = decodeURIComponent(c.req.param("slug"));
    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);

    const post = await deps.storage.first<PublicPostRow>(
      "SELECT * FROM public_posts WHERE slug = ? AND status = 'normal'",
      [slug],
    );

    if (!post) {
      return c.text("Not Found", 404);
    }

    const today = new Date().toISOString().slice(0, 10);
    deps.storage.execute(
      `INSERT INTO blog_views (post_id, date, count) VALUES (?, ?, 1)
       ON CONFLICT(post_id, date) DO UPDATE SET count = count + 1`,
      [post.id, today],
    ).catch(() => {});

    const [seriesPosts, recentPosts] = await Promise.all([
      post.series_id
        ? deps.storage.query<{ part: number; slug: string; title: string }>(
            `SELECT series_part AS part, slug, title FROM public_posts WHERE series_id = ? AND status = 'normal' ORDER BY series_part`,
            [post.series_id],
          )
        : Promise.resolve([]),
      deps.storage.query<{ slug: string; title: string }>(
        `SELECT slug, title FROM public_posts WHERE status = 'normal' AND slug != ? ORDER BY published_at DESC LIMIT 5`,
        [slug],
      ),
    ]);

    const html = renderBlogPostHtml(post, settings, baseUrl, { lang: "en", seriesPosts, recentPosts });
    return c.html(html, 200, { "Cache-Control": "public, max-age=60" });
  });

  // GET /sitemap.xml
  app.get("/sitemap.xml", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);

    const posts = await deps.storage.query<PublicPostRow>(
      "SELECT * FROM public_posts WHERE status = 'normal' ORDER BY published_at DESC",
    );

    const xml = generateSitemapXml(posts, settings, baseUrl);
    return c.text(xml, 200, { "Content-Type": "application/xml; charset=utf-8" });
  });

  // GET /robots.txt
  app.get("/robots.txt", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);

    const txt = generateRobotsTxt(baseUrl, settings);
    return c.text(txt, 200, { "Content-Type": "text/plain; charset=utf-8" });
  });

  // GET /rss.xml (Korean)
  app.get("/rss.xml", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);

    const posts = await deps.storage.query<PublicPostRow>(
      "SELECT * FROM public_posts WHERE status = 'normal' ORDER BY published_at DESC LIMIT 50",
    );

    const xml = generateRssXml(posts, settings, baseUrl, { lang: "ko" });
    return c.text(xml, 200, { "Content-Type": "application/xml; charset=utf-8" });
  });

  // GET /en/rss.xml (English)
  app.get("/en/rss.xml", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);

    const posts = await deps.storage.query<PublicPostRow>(
      "SELECT * FROM public_posts WHERE status = 'normal' ORDER BY published_at DESC LIMIT 50",
    );

    const xml = generateRssXml(posts, settings, baseUrl, { lang: "en" });
    return c.text(xml, 200, { "Content-Type": "application/xml; charset=utf-8" });
  });

  // GET /ads.txt
  app.get("/ads.txt", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    const txt = generateAdsTxt(settings);
    return c.text(txt, 200, { "Content-Type": "text/plain; charset=utf-8" });
  });

  // POST /api/v1/blog/subscribe — newsletter subscription (public, supports JSON & HTML form-urlencoded)
  app.post(`${prefix}/blog/subscribe`, async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const contentType = c.req.header("content-type") ?? "";
    let rawEmail = "";
    let rawSource = "";
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const formText = await c.req.text();
      const params = new URLSearchParams(formText);
      rawEmail = (params.get("email") ?? "").trim().toLowerCase();
      rawSource = (params.get("source_url") ?? "").trim();
    } else {
      const body = ((await readJsonBody(c, 128 * 1024)).value ?? {}) as Record<string, any>;
      rawEmail = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
      rawSource = typeof body?.source_url === "string" ? body.source_url.trim() : "";
    }

    if (!rawEmail || !EMAIL_RE.test(rawEmail)) {
      return c.json({ ok: false, error: "ERR|invalid_email" }, 400);
    }

    const existing = await deps.storage.first<{ email: string; confirmed: number }>(
      "SELECT email, confirmed FROM blog_subscribers WHERE email = ?",
      [rawEmail],
    );

    if (existing) {
      if (!existing.confirmed) {
        const confirmToken = `sub_${randomHex(16)}`;
        await deps.storage.execute(
          "UPDATE blog_subscribers SET confirm_token = ? WHERE email = ?",
          [confirmToken, rawEmail],
        );
      }
      return c.json({ ok: true, subscribed: true });
    }

    const confirmToken = `sub_${randomHex(16)}`;
    const now = new Date().toISOString();
    await deps.storage.execute(
      "INSERT INTO blog_subscribers (email, confirmed, confirm_token, created_at, source_url) VALUES (?, 0, ?, ?, ?)",
      [rawEmail, confirmToken, now, rawSource || null],
    );

    return c.json({ ok: true, subscribed: true }, 201);
  });

  // GET /api/v1/blog/og?url=... — Open Graph metadata for a public URL (used by social previews)
  app.get(`${prefix}/blog/og`, async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const url = c.req.query("url");
    if (!url) {
      return c.json({ ok: false, error: "ERR|missing_url" }, 400);
    }

    // Parse slug from URL
    let slug: string | null = null;
    const koMatch = url.match(/\/p\/([^/?#]+)/);
    const enMatch = url.match(/\/en\/p\/([^/?#]+)/);
    if (koMatch) slug = koMatch[1];
    else if (enMatch) slug = enMatch[1];
    else {
      return c.json({ ok: false, error: "ERR|invalid_url" }, 400);
    }

    const post = await deps.storage.first<PublicPostRow>(
      "SELECT * FROM public_posts WHERE slug = ? AND status = 'normal'",
      [slug],
    );

    if (!post) {
      return c.json({ ok: false, error: "ERR|not_found" }, 404);
    }

    const ogMedia = extractOgMedia(post.content_md);
    const excerpt = post.excerpt_md ?? "";

    return c.json({
      ok: true,
      title: post.title,
      description: excerpt,
      image: ogMedia.imageUrl ?? ogMedia.videoPosterUrl ?? null,
      video: ogMedia.videoUrl ?? null,
      type: ogMedia.videoUrl ? "video" : "article",
      url,
    });
  });

  // GET /api/v1/blog/analytics — view stats (human-only)
  app.get(`${prefix}/blog/analytics`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;

    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const days = Math.min(90, Math.max(1, parseInt(c.req.query("days") ?? "30", 10)));
    const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

    const posts = await deps.storage.query<PublicPostRow>(
      "SELECT id, slug, title FROM public_posts WHERE status = 'normal' ORDER BY published_at DESC LIMIT 100",
    );

    const views = await deps.storage.query<{ post_id: string; date: string; count: number }>(
      "SELECT post_id, date, count FROM blog_views WHERE date >= ? ORDER BY date DESC",
      [since],
    );

    // Aggregate by post
    const viewsByPost = new Map<string, { total: number; byDate: Record<string, number> }>();
    for (const v of views) {
      let entry = viewsByPost.get(v.post_id);
      if (!entry) {
        entry = { total: 0, byDate: {} };
        viewsByPost.set(v.post_id, entry);
      }
      entry.total += v.count;
      entry.byDate[v.date] = (entry.byDate[v.date] ?? 0) + v.count;
    }

    const items = posts.map(p => ({
      post_id: p.id,
      slug: p.slug,
      title: p.title,
      views: viewsByPost.get(p.id)?.total ?? 0,
      by_date: viewsByPost.get(p.id)?.byDate ?? {},
    }));

    return c.json({ ok: true, days, items });
  });
}