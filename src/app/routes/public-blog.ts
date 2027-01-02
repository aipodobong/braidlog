import { canPublishBlog } from "../auth-policy.js";
import { LIVE_POST_SQL } from "../notes/visibility.js";
import { readPublicShare } from "../../lib/public-share.js";
import { scanPublicHtml } from "../../lib/public-html.js";
// Public Blog Mode — route handlers.
// Human-only write routes (403 for agent tokens), public read routes (no auth, never query private `notes`).
import { MAX_INGEST_BYTES } from "../constants.js";
import { errText, batchChanges } from "../errors.js";
import { readJsonBody } from "../http/body.js";
import { randomHex } from "../http/keys.js";
import { intParam, safeDecode } from "../../lib/params.js";
import {
  scanPublicPii,
  extractOgMedia,
  ensurePublicBlogSchema,
  DEFAULT_BLOG_SETTINGS,
  isBlogSkin,
  isPreviewBlogSkin,
  resolveBlogSkin,
  type BlogSettingsRow,
  type PublicPostRow,
  type BlogIndexPost,
  type RssPost,
  renderBlogPostHtml,
  renderBlogIndexHtml,
  generateSitemapXml,
  generateRobotsTxt,
  generateRssXml,
  generateAdsTxt,
  pingIndexNow,
  extractSummaryL0,
  mediaUrl,
  SHARE_SHELL_HTML,
  isSharePath,
  markdownToHtml,
  buildPublishPrompt,
  resolvePublishPrompt,
  promptHasPlaceholders,
  DEFAULT_PUBLISH_PROMPT,
  isPostLive,
  scheduleState,
} from "../../lib/public-blog.js";
import { extractArticleHtml, sanitizeAuthorHtml } from "../../lib/html-sanitize.js";
import { flipDuePosts } from "../../lib/publish-schedule.js";
import { ensureBlogColumns } from "../../storage/schema.js";
import { BLOG_DDL, BLOG_SQL } from "../../storage/schema.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, AuthIdentity } from "../types.js";

/**
 * What an anonymous reader may see: a live post, not one scheduled for a later minute.
 *
 * `scheduled_at` is what a cron flip waits for; applying the same rule to every read means a
 * scheduled post cannot leak through a sitemap, an RSS feed or a cached index one tick early.
 */
const LIVE_SQL =
  `${LIVE_POST_SQL}
   AND EXISTS (SELECT 1 FROM memos m WHERE m.id = public_posts.memo_id AND m.status = 'normal')`;

const SLUG_RE = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
/** A setting that holds one identifier, not free text: no newline, no protocol. */
const IDENT_RE = /^[A-Za-z0-9_-]{0,80}$/;
/** Query strings and path segments that arrive already percent-encoded twice must not throw. */
function decodeSlug(raw: string): string | null {
  const once = safeDecode(raw);
  if (once === null) return null;
  // `%2520` decodes to `%20`; a second pass is what a double-encoded link needs, and a value
  // that still holds a stray `%` after it is refused instead of thrown.
  return once.includes("%") ? safeDecode(once) : once;
}

/** `series_part` / `series_total`: a plain integer in 1..10000, null when absent, "invalid". */
function seriesNumber(raw: unknown): number | null | "invalid" {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(n) || n < 1 || n > 10000) return "invalid";
  return n;
}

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
  const { deps, authenticate, ensureExtraTables, actorSet, emitChange, writeBudget } = ctx;

  // ============================================================
  // HELPERS
  // ============================================================

  // The blog columns added after 0011 (draft_html, published_html, scheduled_at, publish_prompt)
  // are added once per app instance: `warmAt` is raised after the first successful pass.
  let blogColumnsWarm = false;
  async function ensureBlogColumnsOnce(): Promise<void> {
    if (blogColumnsWarm) return;
    await ensureBlogColumns(deps.storage);
    blogColumnsWarm = true;
  }

  /** Ensure blog tables exist (idempotent). */
  async function ensureBlogTables(): Promise<Response | null> {
    try {
      if (typeof deps.ensureBlogSchema === "function") {
        // The Worker hands in one module-level memoised promise that covers both the tables and
        // the extra columns. Calling the per-app `ensureBlogColumnsOnce` here put two
        // `PRAGMA table_info` round trips on every request, because the route is registered per
        // request and that flag started cold each time.
        await deps.ensureBlogSchema();
        return null;
      }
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
      await ensureBlogColumnsOnce();
      return null;
    } catch {
      return new Response("ERR|blog_unavailable", { status: 503 });
    }
  }

  /** Get blog settings (singleton row, create defaults if missing). */
  async function getBlogSettings(createIfMissing = true): Promise<BlogSettingsRow> {
    let row = await deps.storage.first<BlogSettingsRow>("SELECT * FROM blog_settings WHERE id = 1");
    if (!row && createIfMissing) {
      const now = new Date().toISOString();
      // Two first visitors at once (a cold start, `/blog` and `/en/blog` together) both saw no row
      // and both inserted id = 1: the loser got a UNIQUE error and answered 500 (QA muse P2).
      // `DO NOTHING` makes the second a no-op, and the re-read returns the winner's row.
      await deps.storage.execute(
        `INSERT INTO blog_settings (id, skin, custom_domain, adsense_pub_id, adsense_slot_id, adsense_auto_ads, indexnow_key, newsletter_enabled, site_title, site_description, author_name, author_bio, author_avatar_url, social_twitter, social_github, social_linkedin, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
        [
          "magazine", // The DB CHECK still uses the legacy key for the default skin.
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
    // Even a storage that lost both writes answers with the defaults instead of throwing at the
    // first `settings.skin` read.
    return row ?? { id: 1, ...DEFAULT_BLOG_SETTINGS, updated_at: new Date().toISOString() };
  }

  /**
   * The index page's data in one D1 round trip: the settings row, the live page and the count.
   * `/blog` used to read the settings first and only then ask for the posts and the count, so a
   * reader waited for two database round trips before the first byte. On D1 (`batch`) the three
   * SELECTs travel together; a storage without `batch` (unit doubles) falls back to parallel reads.
   */
  async function readBlogIndex(
    page: number,
    limit: number,
  ): Promise<{ settings: BlogSettingsRow; posts: BlogIndexPost[]; totalPosts: number }> {
    const nowIso = new Date().toISOString();
    const offset = (page - 1) * limit;
    const postsSql = `SELECT slug, title, content_md, excerpt_md, series_id, series_part, series_total, published_at
      FROM public_posts WHERE ${LIVE_SQL} ORDER BY published_at DESC LIMIT ? OFFSET ?`;
    const postsParams = [nowIso, nowIso, limit, offset];
    const countSql = `SELECT COUNT(*) AS c FROM public_posts WHERE ${LIVE_SQL}`;
    const countParams = [nowIso, nowIso];
    if (typeof deps.storage.batch === "function") {
      const [settingsRows, posts, countRows] = (await deps.storage.batch([
        { sql: "SELECT * FROM blog_settings WHERE id = 1", params: [] },
        { sql: postsSql, params: postsParams },
        { sql: countSql, params: countParams },
      ])) as [BlogSettingsRow[], BlogIndexPost[], Array<{ c?: number }>];
      // No row yet: the normal creator inserts the default settings (and reads it back).
      const settings = settingsRows?.[0] ?? (await getBlogSettings());
      return { settings, posts: posts ?? [], totalPosts: Number(countRows?.[0]?.c ?? 0) };
    }
    const [settings, posts, totalResult] = await Promise.all([
      getBlogSettings(),
      deps.storage.query<BlogIndexPost>(postsSql, postsParams),
      deps.storage.first<{ c: number }>(countSql, countParams),
    ]);
    return { settings, posts, totalPosts: Number(totalResult?.c ?? 0) };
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
    if (!canPublishBlog(auth)) {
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
  async function ensureUniqueSlug(baseSlug: string, ignoreId?: string): Promise<string> {
    let slug = baseSlug;
    let suffix = 2;
    while (true) {
      const exists = await deps.storage.first<{ id: string }>("SELECT id FROM public_posts WHERE slug = ?", [slug]);
      // Reviving a `deleted` post keeps its own slug: the row that holds it is the one being
      // written, so its own address is not taken.
      if (!exists || (ignoreId !== undefined && exists.id === ignoreId)) return slug;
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
      version: number;
    }>("SELECT id, title, content, updated_at, created_at, version FROM memos WHERE id = ? AND status = 'normal'", [body.memo_id]);

    if (!memo) {
      return c.text(errText("page_not_found", 404).body, 404);
    }

    // Body shapes are checked before any of them reaches SQL: `excerpt_md: {}` used to be bound
    // as "[object Object]", and `series_part: "x"` reached an INTEGER column as text.
    if (body.excerpt_md !== undefined && body.excerpt_md !== null && typeof body.excerpt_md !== "string") {
      return c.json({ ok: false, error: "ERR|invalid_excerpt" }, 400);
    }
    if (body.slug !== undefined && body.slug !== null && typeof body.slug !== "string") {
      return c.json({ ok: false, error: "ERR|invalid_slug" }, 400);
    }
    if (body.series_id !== undefined && body.series_id !== null && typeof body.series_id !== "string") {
      return c.json({ ok: false, error: "ERR|invalid_series" }, 400);
    }
    const seriesPart = seriesNumber(body.series_part);
    const seriesTotal = seriesNumber(body.series_total);
    if (seriesPart === "invalid" || seriesTotal === "invalid") {
      return c.json({ ok: false, error: "ERR|invalid_series_number", range: "1..10000" }, 400);
    }
    if (seriesPart !== null && seriesTotal !== null && seriesPart > seriesTotal) {
      return c.json({ ok: false, error: "ERR|invalid_series_number", detail: "series_part > series_total" }, 400);
    }

    // PII scan on title, excerpt, and full content
    const pii = scanPublicPii([memo.title, body.excerpt_md ?? "", memo.content].join("\n"));
    if (!pii.ok) {
      return c.json({ ok: false, error: "ERR|pii_detected", count: pii.matches.length }, 400);
    }

    const rawBake = typeof body.html === "string" ? body.html : typeof body.draft_html === "string" ? body.draft_html : "";
    const sanitized = rawBake.trim() ? sanitizeAuthorHtml(extractArticleHtml(unfence(rawBake))) : null;
    if (sanitized) {
      const scan = scanPublicHtml(sanitized.html);
      if (!scan.ok) return c.json({ ok: false, error: "ERR|pii_detected", count: scan.matches.length }, 400);
    }

    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    // Extract OG media
    const ogMedia = extractOgMedia(memo.content);

    // Generate/validate slug (disallow shr_ prefix reserved for private share links)
    const baseSlug = body.slug?.trim() ? body.slug.trim() : generateSlug(memo.title);
    if (!SLUG_RE.test(baseSlug) || baseSlug.startsWith("shr_")) {
      return c.json({ ok: false, error: "ERR|invalid_slug" }, 400);
    }
    // Check if already published
    // A post that went through the trash is `deleted`, not gone: restoring the note brings it
    // back (`POST /pages/:id/restore`), and publishing it again revives the same row here. Only an
    // actually live post answers 409 (QA muse P2: restore then republish used to be a dead end).
    const existing = await deps.storage.first<{ id: string; status: string }>(
      "SELECT id, status FROM public_posts WHERE memo_id = ?",
      [memo.id],
    );
    if (existing && existing.status !== "deleted") {
      return c.json({ ok: false, error: "ERR|already_published", post_id: existing.id }, 409);
    }

    const now = new Date().toISOString();
    let postId = existing ? existing.id : crypto.randomUUID();
    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);
    const nowIso = new Date().toISOString();

    // An alternate-language slug is a slug, not a path: `../../admin` used to become a
    // canonical link pointing anywhere on the deployment.
    const altSlug = typeof body.hreflang_en_slug === "string" ? body.hreflang_en_slug.trim() : "";
    if (altSlug && (!SLUG_RE.test(altSlug) || altSlug.startsWith("shr_"))) {
      return c.json({ ok: false, error: "ERR|invalid_slug", field: "hreflang_en_slug" }, 400);
    }

    // Insert public post snapshot. The read above answered 409 for an already published note;
    // two publish calls landing together both passed that read and the second INSERT hit the
    // UNIQUE(memo_id) index — a 500 for a race the caller did not cause. `DO NOTHING` turns the
    // loser into a 409, and a slug the other request took gets one fresh suffix.
    const urlsFor = (value: string) => {
      const encoded = encodeURIComponent(value);
      return {
        canonicalUrl: `${baseUrl}/p/${encoded}`,
        hreflangEnUrl: `${baseUrl}/en/p/${encodeURIComponent(altSlug || value)}`,
      };
    };
    let slug = await ensureUniqueSlug(baseSlug, existing?.id);
    let { canonicalUrl, hreflangEnUrl } = urlsFor(slug);
    let inserted = { changes: 0 };
    const excerpt = typeof body.excerpt_md === "string" && body.excerpt_md.trim() ? body.excerpt_md.trim() : null;
    // Commit the approved HTML with the snapshot so a failed write cannot leave a partial post.
    const bake = sanitized?.html.trim() ? sanitized.html : null;
    const bakeParams = [bake, bake ? now : null, bake ? auth.agentId : null, bake, bake ? now : null];
    const seriesId = typeof body.series_id === "string" && body.series_id.trim() ? body.series_id.trim() : null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        inserted = existing
          ? // The row a trip through the trash left behind: revive it in place, with the text the
            // note has now, so the link and the post id stay the same.
            await deps.storage.execute(
              `UPDATE public_posts
                  SET slug = ?, title = ?, content_md = ?, excerpt_md = ?, og_video_url = ?, og_image_url = ?,
                      series_id = ?, series_part = ?, series_total = ?, status = 'normal',
                      schedule_status = NULL, scheduled_at = NULL,
                      draft_html = ?, draft_html_at = ?, draft_html_by = ?, published_html = ?, html_baked_at = ?,
                      published_by = ?, last_synced_at = ?, published_version = ?, canonical_url = ?, hreflang_en_url = ?
                WHERE id = ? AND status = 'deleted'`,
              [
                slug,
                memo.title,
                memo.content,
                excerpt,
                ogMedia.videoUrl,
                ogMedia.imageUrl,
                seriesId,
                seriesPart,
                seriesTotal,
                ...bakeParams,
                auth.agentId,
                now,
                memo.version,
                canonicalUrl,
                hreflangEnUrl,
                existing.id,
              ],
            )
          : await deps.storage.execute(
              `INSERT INTO public_posts (id, memo_id, slug, title, content_md, excerpt_md, og_video_url, og_image_url, series_id, series_part, series_total, status, published_at, published_by, last_synced_at, published_version, canonical_url, hreflang_en_url, draft_html, draft_html_at, draft_html_by, published_html, html_baked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'normal', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(memo_id) DO NOTHING`,
              [
                postId,
                memo.id,
                slug,
                memo.title,
                memo.content,
                excerpt,
                ogMedia.videoUrl,
                ogMedia.imageUrl,
                seriesId,
                seriesPart,
                seriesTotal,
                now,
                auth.agentId,
                now,
                memo.version,
                canonicalUrl,
                hreflangEnUrl,
                ...bakeParams,
              ],
            );
        break;
      } catch (err) {
        // Another request took this slug between `ensureUniqueSlug` and the write.
        const detail = err instanceof Error ? err.message : String(err);
        if (attempt < 2 && /unique/i.test(detail) && /slug/i.test(detail)) {
          slug = `${baseSlug}-${randomHex(4)}`;
          ({ canonicalUrl, hreflangEnUrl } = urlsFor(slug));
          continue;
        }
        throw err;
      }
    }
    // Only a write that reports zero rows means the other request won. An adapter that reports
    // no count at all (`undefined`) is not evidence of a conflict. A revive that matched nothing
    // (another request already revived it) is the same answer: it is published.
    const insertedChanges = (inserted as { changes?: unknown } | undefined)?.changes;
    if (!existing && typeof insertedChanges === "number" && insertedChanges === 0) {
      return c.json({ ok: false, error: "ERR|already_published" }, 409);
    }

    const bakedRemoved = bake ? sanitized!.removed : null;

    // Emit change event
    await (emitChange as any)(c, "public_post.published", { id: memo.id, version: null }, auth.agentId, { post_id: postId, slug });

    // Ping IndexNow
    await pingIndexNow(settings, [canonicalUrl, hreflangEnUrl], baseUrl);

    return c.json(
      { ok: true, id: postId, slug, url: canonicalUrl, en_url: hreflangEnUrl, baked_removed: bakedRemoved },
      201,
    );
  });

  // POST /api/v1/public-posts/unpublish — remove a public blog post
  app.post(`${prefix}/public-posts/unpublish`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;

    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const auth = c.get("auth");
    const body = ((await readJsonBody(c, 128 * 1024)).value ?? {}) as Record<string, any>;

    // Every selector is a string or it is not a request. A boolean reached the SQL binder and
    // answered 500 `ERR|internal_error` (`{"memo_id": true}`), and `{}`/`1.5` fell through to 404;
    // a bad body is a 400 for all of them (QA hark F2).
    const pick = (value: unknown): string | null =>
      typeof value === "string" && value.trim() ? value.trim() : null;
    const badField = (["memo_id", "post_id", "slug"] as const).some((key) => {
      const raw = body?.[key];
      return raw !== undefined && raw !== null && pick(raw) === null;
    });
    if (badField) {
      return c.json({ ok: false, error: "ERR|invalid_body" }, 400);
    }
    const memoId = pick(body?.memo_id);
    const postId = pick(body?.post_id);
    const slugTarget = pick(body?.slug);

    if (!memoId && !postId && !slugTarget) {
      return c.text(errText("bad_request", 400).body, 400);
    }

    let where = "";
    const params: string[] = [];
    if (memoId) { where = "memo_id = ?"; params.push(memoId); }
    else if (postId) { where = "id = ?"; params.push(postId); }
    else { where = "slug = ?"; params.push(slugTarget!); }

    const res = await deps.storage.execute(`DELETE FROM public_posts WHERE ${where}`, params);

    if (batchChanges(res) === 0) {
      return c.text(errText("page_not_found", 404).body, 404);
    }

    await (emitChange as any)(c, "public_post.unpublished", { id: memoId ?? "", version: null }, auth.agentId, { post_id: postId, slug: slugTarget });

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

    if (body.skin !== undefined && !isBlogSkin(body.skin)) {
      return c.json({ ok: false, error: "ERR|invalid_skin" }, 400);
    }
    // These skins are render-only until the blog_settings CHECK supports them.
    const preview = isPreviewBlogSkin(body.skin)
      ? { preview_url: `/blog?skin=${body.skin}` } : null;

    // Validate boolean fields
    if (body.adsense_auto_ads !== undefined && ![0, 1].includes(Number(body.adsense_auto_ads))) {
      return c.json({ ok: false, error: "ERR|invalid_adsense_auto_ads" }, 400);
    }
    if (body.newsletter_enabled !== undefined && ![0, 1].includes(Number(body.newsletter_enabled))) {
      return c.json({ ok: false, error: "ERR|invalid_newsletter_enabled" }, 400);
    }

    // Link/identifier settings are validated here: `author_avatar_url: "javascript:alert(1)"`
    // and `adsense_pub_id: "ca-pub-1\nads"` used to be stored verbatim and emitted into the
    // public page (and into ads.txt, where a newline is a new record).
    const URL_SETTING_COLUMNS = new Set([
      "author_avatar_url",
      "social_twitter",
      "social_github",
      "social_linkedin",
    ]);
    for (const [rawKey, rawValue] of Object.entries(body)) {
      const column = SETTINGS_FIELD_MAP[rawKey];
      if (!column || rawValue === undefined || rawValue === null) continue;
      if (column === "adsense_auto_ads" || column === "newsletter_enabled") continue;
      if (typeof rawValue !== "string") {
        return c.json({ ok: false, error: "ERR|invalid_setting_value", field: column }, 400);
      }
      if (URL_SETTING_COLUMNS.has(column) && rawValue.trim() !== "") {
        if (!mediaUrl(rawValue.trim())) {
          return c.json({ ok: false, error: "ERR|invalid_setting_url", field: column }, 400);
        }
      }
      if ((column === "adsense_pub_id" || column === "adsense_slot_id" || column === "indexnow_key") && !IDENT_RE.test(rawValue.trim())) {
        return c.json({ ok: false, error: "ERR|invalid_setting_value", field: column }, 400);
      }
      if ((column === "site_title" || column === "site_description" || column === "author_name" || column === "author_bio") && rawValue.length > 4000) {
        return c.json({ ok: false, error: "ERR|invalid_setting_value", field: column }, 400);
      }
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
      if (column === "skin" && preview) continue;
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
      if (preview) return c.json({ ok: true, settings: await getBlogSettings(false), ...preview });
      return c.text(errText("bad_request", 400).body, 400);
    }
    fields.push("updated_at = ?");
    params.push(now);

    await deps.storage.execute(`UPDATE blog_settings SET ${fields.join(", ")} WHERE id = 1`, params);

    await (emitChange as any)(c, "blog.settings_updated", { id: "1", version: null }, auth.agentId, {});

    const settings = await getBlogSettings();
    return c.json({ ok: true, settings, ...preview });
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
  // DIRECT PUBLISHING (Phase 4 · 9-B): the prompt, the bake, the schedule and the flip
  // ============================================================

  // Save the draft and any immediate public replacement in one statement.
  async function saveBake(id: string, html: string, actor: string, now: string, live: boolean) {
    await deps.storage.execute(
      `UPDATE public_posts SET draft_html = ?, draft_html_at = ?, draft_html_by = ?, last_synced_at = ?
        ${live ? ", published_html = ?, html_baked_at = ?" : ""} WHERE id = ?`,
      [html, now, actor, now, ...(live ? [html, now] : []), id],
    );
  }

  /** A post by id (the human routes speak in post ids, not slugs). */
  async function postById(id: string): Promise<PublicPostRow | null> {
    return deps.storage.first<PublicPostRow>("SELECT * FROM public_posts WHERE id = ?", [id]);
  }

  /** Strip a fence an agent wrapped around its HTML (` ```html … ``` `). */
  function unfence(raw: string): string {
    const text = String(raw ?? "").trim();
    const fenced = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n```\s*$/.exec(text);
    return fenced ? fenced[1].trim() : text;
  }

  /** GET /api/v1/blog/publish-prompt — the prompt the bake starts from. */
  app.get(`${prefix}/blog/publish-prompt`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;
    const settings = (await getBlogSettings()) as BlogSettingsRow & { publish_prompt?: string | null };
    const resolved = resolvePublishPrompt(settings.publish_prompt ?? null);
    return c.json({
      ok: true,
      prompt: resolved.prompt,
      is_default: resolved.isDefault,
      placeholders: promptHasPlaceholders(resolved.prompt),
      default_prompt: DEFAULT_PUBLISH_PROMPT,
    });
  });

  /** PUT /api/v1/blog/publish-prompt — save an edited prompt. */
  app.put(`${prefix}/blog/publish-prompt`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;
    const body = ((await readJsonBody(c, 64 * 1024)).value ?? {}) as { prompt?: unknown };
    if (typeof body?.prompt !== "string") return c.json({ ok: false, error: "ERR|invalid_prompt" }, 400);
    const prompt = body.prompt.trim();
    if (prompt.length < 20) return c.json({ ok: false, error: "ERR|prompt_too_short" }, 400);
    if (prompt.length > 20_000) return c.json({ ok: false, error: "ERR|prompt_too_long" }, 400);
    const placeholders = promptHasPlaceholders(prompt);
    // A prompt without both placeholders bakes the same page for every note: refuse it, with
    // the reason, instead of silently producing identical posts.
    if (!placeholders.title || !placeholders.body) {
      return c.json({ ok: false, error: "ERR|prompt_missing_placeholder", placeholders }, 400);
    }
    // `getBlogSettings` creates the singleton row when it is missing: an UPDATE alone would
    // match nothing on a blog that has never been configured.
    await getBlogSettings();
    await deps.storage.execute("UPDATE blog_settings SET publish_prompt = ?, updated_at = ? WHERE id = 1", [
      prompt,
      new Date().toISOString(),
    ]);
    return c.json({ ok: true, prompt, is_default: prompt === DEFAULT_PUBLISH_PROMPT, placeholders });
  });

  /** POST /api/v1/blog/publish-prompt/reset — back to the default. */
  app.post(`${prefix}/blog/publish-prompt/reset`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;
    await getBlogSettings();
    await deps.storage.execute("UPDATE blog_settings SET publish_prompt = NULL, updated_at = ? WHERE id = 1", [
      new Date().toISOString(),
    ]);
    return c.json({ ok: true, prompt: DEFAULT_PUBLISH_PROMPT, is_default: true, placeholders: { title: true, body: true } });
  });

  /**
   * PUT /api/v1/public-posts/:id/draft-html — store a bake.
   *
   * The author's HTML is sanitised here, not at render time, so what is stored is what will be
   * served; `removed` tells the caller how much the allowlist took out.
   */
  app.put(`${prefix}/public-posts/:id/draft-html`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;
    const post = await postById(c.req.param("id"));
    if (!post) return c.text(errText("page_not_found", 404).body, 404);
    const body = ((await readJsonBody(c, 2 * 1024 * 1024)).value ?? {}) as { html?: unknown };
    if (typeof body?.html !== "string") return c.json({ ok: false, error: "ERR|invalid_html" }, 400);
    const article = extractArticleHtml(unfence(body.html));
    if (!article.trim()) return c.json({ ok: false, error: "ERR|empty_html" }, 400);
    const sanitized = sanitizeAuthorHtml(article);
    const scan = scanPublicHtml(sanitized.html);
    if (!scan.ok) return c.json({ ok: false, error: "ERR|pii_detected", count: scan.matches.length }, 400);
    if (!sanitized.html.trim()) return c.json({ ok: false, error: "ERR|empty_html" }, 400);
    const now = new Date().toISOString();
    const live = isPostLive(post);
    await saveBake(post.id, sanitized.html, c.get("auth").agentId, now, live);
    return c.json({
      ok: true,
      id: post.id,
      baked_at: now,
      removed: sanitized.removed,
      bytes: new TextEncoder().encode(sanitized.html).byteLength,
      live,
      scheduled_at: post.scheduled_at ?? null,
    });
  });

  /**
   * POST /api/v1/public-posts/:id/bake — write a bake for this post.
   *
   * With `use_ai: true` and an AI adapter the editable publish prompt is sent to the model (the
   * response is sanitised like any author HTML); otherwise the post's own Markdown is rendered to
   * HTML, which is a deterministic bake that needs no model and is what the GFM fallback serves.
   */
  app.post(`${prefix}/public-posts/:id/bake`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;
    const post = await postById(c.req.param("id"));
    if (!post) return c.text(errText("page_not_found", 404).body, 404);
    const body = ((await readJsonBody(c, 8 * 1024)).value ?? {}) as { use_ai?: unknown };
    const wantsAi = body?.use_ai === true;
    let article: string;
    let source: "ai" | "gfm" = "gfm";
    let model: string | null = null;
    if (wantsAi && deps.ai) {
      const settings = (await getBlogSettings()) as BlogSettingsRow & { publish_prompt?: string | null };
      const prompt = resolvePublishPrompt(settings.publish_prompt ?? null).prompt;
      const verbatim = "아래 노트 원문:\n\n" + post.content_md.slice(0, 12_000);
      const answer = await deps.ai.summarize(post.content_md, buildPublishPrompt(prompt, { title: post.title, body: verbatim }));
      article = unfence(String(answer.summary ?? ""));
      model = answer.model;
      source = "ai";
      if (!article.trim()) {
        // An empty model answer must not become a blank page: fall through to the Markdown bake.
        article = markdownToHtml(post.content_md, post.title);
        source = "gfm";
      }
    } else {
      article = markdownToHtml(post.content_md, post.title);
    }
    const sanitized = sanitizeAuthorHtml(article);
    const scan = scanPublicHtml(sanitized.html);
    if (!scan.ok) return c.json({ ok: false, error: "ERR|pii_detected", count: scan.matches.length }, 400);
    const now = new Date().toISOString();
    const live = isPostLive(post);
    await saveBake(post.id, sanitized.html, c.get("auth").agentId, now, live);
    return c.json({
      ok: true,
      id: post.id,
      source,
      model,
      removed: sanitized.removed,
      baked_at: now,
      bytes: new TextEncoder().encode(sanitized.html).byteLength,
    });
  });

  /** GET /api/v1/public-posts/:id/preview — the page as it would be served right now. */
  app.get(`${prefix}/public-posts/:id/preview`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;
    const post = await postById(c.req.param("id"));
    if (!post) return c.text(errText("page_not_found", 404).body, 404);
    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);
    const articleHtml = (post.published_html ?? post.draft_html ?? null) || null;
    const html = renderBlogPostHtml(post, settings, baseUrl, { lang: "ko", articleHtml });
    // A preview is private: never cached by a proxy, never indexed.
    return c.html(html, 200, { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
  });

  /**
   * POST /api/v1/public-posts/:id/schedule — publish at a minute in the future.
   *
   * `at` must be an ISO timestamp at least a minute ahead: a schedule in the past is a publish,
   * and saying so is clearer than flipping it in the same request.
   */
  app.post(`${prefix}/public-posts/:id/schedule`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;
    const post = await postById(c.req.param("id"));
    if (!post) return c.text(errText("page_not_found", 404).body, 404);
    const body = ((await readJsonBody(c, 8 * 1024)).value ?? {}) as { at?: unknown };
    const at = typeof body?.at === "string" ? body.at.trim() : "";
    const when = Date.parse(at);
    if (!at || Number.isNaN(when)) return c.json({ ok: false, error: "ERR|invalid_schedule" }, 400);
    if (when <= Date.now() + 30_000) return c.json({ ok: false, error: "ERR|schedule_in_past" }, 400);
    const now = new Date().toISOString();
    await deps.storage.execute(
      "UPDATE public_posts SET scheduled_at = ?, schedule_status = 'pending', last_synced_at = ? WHERE id = ?",
      [new Date(when).toISOString(), now, post.id],
    );
    return c.json({
      ok: true,
      id: post.id,
      scheduled_at: new Date(when).toISOString(),
      state: scheduleState({ scheduled_at: new Date(when).toISOString(), schedule_status: "pending" }),
      has_bake: Boolean(post.draft_html),
    });
  });

  /** DELETE /api/v1/public-posts/:id/schedule — cancel a scheduled publish. */
  app.delete(`${prefix}/public-posts/:id/schedule`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;
    const post = await postById(c.req.param("id"));
    if (!post) return c.text(errText("page_not_found", 404).body, 404);
    await deps.storage.execute(
      "UPDATE public_posts SET schedule_status = 'canceled', last_synced_at = ? WHERE id = ?",
      [new Date().toISOString(), post.id],
    );
    return c.json({ ok: true, id: post.id, canceled: true });
  });

  /**
   * POST /api/v1/public-posts/run-due — make every due post live now.
   *
   * The cron handler calls the same function; this route exists so a person can prove the flip
   * without waiting for the minute, and so a deployment without cron triggers still publishes.
   */
  app.post(`${prefix}/public-posts/run-due`, async (c) => {
    const humanErr = await requireHuman(c);
    if (humanErr) return humanErr;
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;
    const result = await flipDuePosts(deps.storage);
    return c.json({ ok: true, ...result, now: new Date().toISOString() });
  });

  // ============================================================
  // PUBLIC READ ROUTES (no auth, never query private `notes`)
  // ============================================================

  // Share links: `/p/shr_<token>` (and its English, trailing-slash forms) belong to the SPA. They
  // are registered before `/p/:slug` so the SPA shell wins for every share path a browser sends.
  // Markdown twin: any public post or share link answers its raw Markdown at `<url>.md` with
  // `Content-Type: text/markdown; charset=utf-8`, an ETag and 304 on If-None-Match.
  const mdEtag = (body: string): string => {
    let h = 0x811c9dc5;
    for (let i = 0; i < body.length; i += 1) {
      h ^= body.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return `W/"md-${body.length.toString(16)}-${(h >>> 0).toString(16).padStart(8, "0")}"`;
  };
  const sendMarkdown = (
    c: { req: { header: (name: string) => string | undefined }; body: (data: string | null, status: number, headers: Record<string, string>) => Response },
    body: string,
    cacheControl = "public, max-age=60",
  ): Response => {
    const etag = mdEtag(body);
    const inm = (c.req.header("if-none-match") ?? "").trim();
    const bare = (value: string) => value.trim().replace(/^W\//i, "");
    if (inm && inm.split(",").some((part) => part.trim() === "*" || bare(part) === bare(etag))) {
      return c.body(null, 304, { ETag: etag, "Cache-Control": cacheControl });
    }
    return c.body(body, 200, {
      "Content-Type": "text/markdown; charset=utf-8",
      ETag: etag,
      "Cache-Control": cacheControl,
    });
  };
  const shareMarkdown = async (token: string): Promise<string | null> =>
    (await readPublicShare(deps.storage, token))?.content ?? null;
  const altTag = (pathname: string): string => {
    const href = `${pathname.replace(/\/$/, "")}.md`.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
    return `<link rel="alternate" type="text/markdown" href="${href}">`;
  };
  const shareShell = async (c: {
    req: { path: string; header: (name: string) => string | undefined };
    html: (body: string, status: 200, headers: Record<string, string>) => Response | Promise<Response>;
    body: (data: string | null, status: number, headers: Record<string, string>) => Response;
    text: (body: string, status: 404) => Response;
  }) => {
    const pathname = c.req.path;
    if (pathname.endsWith(".md")) {
      const match = pathname.match(/\/p\/(shr_[A-Za-z0-9]+)\.md$/);
      if (!match) return c.text("Not Found", 404);
      const content = await shareMarkdown(match[1]);
      if (content === null) return c.text("Not Found", 404);
      return sendMarkdown(c, content, "no-store");
    }
    const html = SHARE_SHELL_HTML.replace("</head>", `${altTag(pathname)}\n</head>`);
    return c.html(html, 200, { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
  };
  app.get("/p/shr_:token", shareShell);
  app.get("/p/shr_:token/", shareShell);
  app.get("/en/p/shr_:token", shareShell);
  app.get("/en/p/shr_:token/", shareShell);

  // GET /blog — blog index (Korean)
  app.get("/blog", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const page = intParam(c.req.query("page"), 1, 1, 100000);
    const limit = 10;
    const { settings, posts, totalPosts } = await readBlogIndex(page, limit);
    const baseUrl = getBaseUrl(c, settings);
    const totalPages = Math.ceil(totalPosts / limit);

    const skin = resolveBlogSkin(settings.skin, c.req.query("skin"));
    const html = renderBlogIndexHtml(posts, settings, baseUrl, { lang: "ko", page, totalPages, totalPosts, skin });
    return c.html(html, 200, { "Cache-Control": "public, max-age=60" });
  });

  // GET /en/blog — blog index (English)
  app.get("/en/blog", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const page = intParam(c.req.query("page"), 1, 1, 100000);
    const limit = 10;
    const { settings, posts, totalPosts } = await readBlogIndex(page, limit);
    const baseUrl = getBaseUrl(c, settings);
    const totalPages = Math.ceil(totalPosts / limit);

    const skin = resolveBlogSkin(settings.skin, c.req.query("skin"));
    const html = renderBlogIndexHtml(posts, settings, baseUrl, { lang: "en", page, totalPages, totalPosts, skin });
    return c.html(html, 200, { "Cache-Control": "public, max-age=60" });
  });

  // GET /blog/:slug — `.md` is the Markdown twin of `/p/:slug` (`/blog/<slug>.md`).
  app.get("/blog/:slug", async (c) => {
    const decoded = decodeSlug(c.req.param("slug"));
    if (decoded === null || !decoded.endsWith(".md")) return c.text("Not Found", 404);
    const slug = decoded.slice(0, -3);
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;
    const nowIso = new Date().toISOString();
    const post = await deps.storage.first<PublicPostRow>(
      `SELECT * FROM public_posts WHERE slug = ? AND ${LIVE_SQL}`,
      [slug, nowIso, nowIso],
    );
    if (!post) return c.text("Not Found", 404);
    return sendMarkdown(c, post.content_md);
  });
  app.get("/en/blog/:slug", async (c) => {
    const decoded = decodeSlug(c.req.param("slug"));
    if (decoded === null || !decoded.endsWith(".md")) return c.text("Not Found", 404);
    const slug = decoded.slice(0, -3);
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;
    const nowIso = new Date().toISOString();
    const post = await deps.storage.first<PublicPostRow>(
      `SELECT * FROM public_posts WHERE slug = ? AND ${LIVE_SQL}`,
      [slug, nowIso, nowIso],
    );
    if (!post) return c.text("Not Found", 404);
    return sendMarkdown(c, post.content_md);
  });

  // GET /p/:slug — single post (Korean); `:slug.md` answers the raw Markdown.
  app.get("/p/:slug", async (c) => {
    const slug = decodeSlug(c.req.param("slug"));
    // A malformed percent escape is a bad link, not a server fault: it used to throw URIError
    // out of `decodeURIComponent` and answer 500.
    if (slug === null) return c.text("Not Found", 404);
    // `/p/shr_<token>` belongs to the SPA (share view). The route answered plain 404 text here,
    // so a reader who followed a share link never reached the app.
    if (slug.startsWith("shr_")) {
      if (slug.endsWith(".md")) {
        const content = await shareMarkdown(slug.slice(0, -3));
        return content !== null ? sendMarkdown(c, content, "no-store") : c.text("Not Found", 404);
      }
      const shell = SHARE_SHELL_HTML.replace("</head>", `${altTag(c.req.path)}\n</head>`);
      return c.html(shell, 200, {
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex",
      });
    }

    const isMarkdown = slug.endsWith(".md");
    const postSlug = isMarkdown ? slug.slice(0, -3) : slug;
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);
    const nowIso = new Date().toISOString();

    const post = await deps.storage.first<PublicPostRow>(
      `SELECT * FROM public_posts WHERE slug = ? AND ${LIVE_SQL}`,
      [postSlug, nowIso, nowIso],
    );

    if (!post) {
      return c.text("Not Found", 404);
    }
    if (isMarkdown) return sendMarkdown(c, post.content_md);

    // Increment view counter (fire-and-forget). Phase 3: a view is bookkeeping, so at 85% of the
    // day's write budget it is the first thing to stop — the page still renders.
    const today = new Date().toISOString().slice(0, 10);
    if (writeBudget?.allowsNonEssential() ?? true) {
      deps.storage.execute(
        `INSERT INTO blog_views (post_id, date, count) VALUES (?, ?, 1)
       ON CONFLICT(post_id, date) DO UPDATE SET count = count + 1`,
        [post.id, today],
      ).catch(() => {});
    }

    const [seriesPosts, recentPosts] = await Promise.all([
      post.series_id
        ? deps.storage.query<{ part: number; slug: string; title: string }>(
            `SELECT series_part AS part, slug, title FROM public_posts WHERE series_id = ? AND ${LIVE_SQL} ORDER BY series_part`,
            [post.series_id, nowIso, nowIso],
          )
        : Promise.resolve([]),
      deps.storage.query<{ slug: string; title: string }>(
        `SELECT slug, title FROM public_posts WHERE ${LIVE_SQL} AND slug != ? ORDER BY published_at DESC LIMIT 5`,
        [nowIso, nowIso, slug],
      ),
    ]);

    const html = renderBlogPostHtml(post, settings, baseUrl, {
      lang: "ko",
      skin: resolveBlogSkin(settings.skin, c.req.query("skin")),
      seriesPosts,
      recentPosts,
      articleHtml: post.published_html ?? null,
    });
    return c.html(html, 200, { "Cache-Control": "public, max-age=60" });
  });

  // GET /en/p/:slug — single post (English); `:slug.md` answers the raw Markdown.
  app.get("/en/p/:slug", async (c) => {
    const slug = decodeSlug(c.req.param("slug"));
    if (slug === null) return c.text("Not Found", 404);
    if (slug.startsWith("shr_")) {
      if (slug.endsWith(".md")) {
        const content = await shareMarkdown(slug.slice(0, -3));
        return content !== null ? sendMarkdown(c, content, "no-store") : c.text("Not Found", 404);
      }
      const shell = SHARE_SHELL_HTML.replace("</head>", `${altTag(c.req.path)}\n</head>`);
      return c.html(shell, 200, {
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex",
      });
    }

    const isMarkdown = slug.endsWith(".md");
    const postSlug = isMarkdown ? slug.slice(0, -3) : slug;
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);
    const nowIso = new Date().toISOString();

    const post = await deps.storage.first<PublicPostRow>(
      `SELECT * FROM public_posts WHERE slug = ? AND ${LIVE_SQL}`,
      [postSlug, nowIso, nowIso],
    );

    if (!post) {
      return c.text("Not Found", 404);
    }
    if (isMarkdown) return sendMarkdown(c, post.content_md);

    const today = new Date().toISOString().slice(0, 10);
    // Bookkeeping write: skipped at 85% of the day's budget (Phase 3), the page still renders.
    if (writeBudget?.allowsNonEssential() ?? true) {
      deps.storage.execute(
        `INSERT INTO blog_views (post_id, date, count) VALUES (?, ?, 1)
       ON CONFLICT(post_id, date) DO UPDATE SET count = count + 1`,
        [post.id, today],
      ).catch(() => {});
    }

    const [seriesPosts, recentPosts] = await Promise.all([
      post.series_id
        ? deps.storage.query<{ part: number; slug: string; title: string }>(
            `SELECT series_part AS part, slug, title FROM public_posts WHERE series_id = ? AND ${LIVE_SQL} ORDER BY series_part`,
            [post.series_id, nowIso, nowIso],
          )
        : Promise.resolve([]),
      deps.storage.query<{ slug: string; title: string }>(
        `SELECT slug, title FROM public_posts WHERE ${LIVE_SQL} AND slug != ? ORDER BY published_at DESC LIMIT 5`,
        [nowIso, nowIso, slug],
      ),
    ]);

    const html = renderBlogPostHtml(post, settings, baseUrl, {
      lang: "en",
      skin: resolveBlogSkin(settings.skin, c.req.query("skin")),
      seriesPosts,
      recentPosts,
      articleHtml: post.published_html ?? null,
    });
    return c.html(html, 200, { "Cache-Control": "public, max-age=60" });
  });

  // GET /sitemap.xml
  app.get("/sitemap.xml", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);
    const nowIso = new Date().toISOString();

    // Only the three columns the sitemap reads: `SELECT *` pulled every post body (tens of KB
    // each) out of D1 just to print a <loc> and a <lastmod>.
    const posts = await deps.storage.query<Pick<PublicPostRow, "status" | "slug" | "last_synced_at">>(
      `SELECT status, slug, last_synced_at FROM public_posts WHERE ${LIVE_SQL} ORDER BY published_at DESC`,
      [nowIso, nowIso],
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
    const nowIso = new Date().toISOString();

    const txt = generateRobotsTxt(baseUrl, settings);
    return c.text(txt, 200, { "Content-Type": "text/plain; charset=utf-8" });
  });

  // GET /rss.xml (Korean)
  app.get("/rss.xml", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);
    const nowIso = new Date().toISOString();

    const posts = await deps.storage.query<RssPost>(
      `SELECT status, slug, title, content_md, excerpt_md, published_at
       FROM public_posts WHERE ${LIVE_SQL} ORDER BY published_at DESC LIMIT 50`,
      [nowIso, nowIso],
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
    const nowIso = new Date().toISOString();

    const posts = await deps.storage.query<RssPost>(
      `SELECT status, slug, title, content_md, excerpt_md, published_at
       FROM public_posts WHERE ${LIVE_SQL} ORDER BY published_at DESC LIMIT 50`,
      [nowIso, nowIso],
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
    // Two presses of the same form at once both saw no row and both inserted the email, which is
    // the PRIMARY KEY: the loser answered 500 `ERR|internal_error` (QA muse P3). `DO NOTHING`
    // turns the loser into the same `subscribed: true` answer as the winner.
    const created = await deps.storage.execute(
      "INSERT INTO blog_subscribers (email, confirmed, confirm_token, created_at, source_url) VALUES (?, 0, ?, ?, ?) ON CONFLICT(email) DO NOTHING",
      [rawEmail, confirmToken, now, rawSource || null],
    );
    if (batchChanges(created) === 0) {
      const raced = await deps.storage.first<{ confirmed: number }>(
        "SELECT confirmed FROM blog_subscribers WHERE email = ?",
        [rawEmail],
      );
      if (raced && !raced.confirmed) {
        await deps.storage.execute(
          "UPDATE blog_subscribers SET confirm_token = ? WHERE email = ?",
          [confirmToken, rawEmail],
        );
      }
      return c.json({ ok: true, subscribed: true });
    }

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

    const nowIso = new Date().toISOString();
    const post = await deps.storage.first<PublicPostRow>(
      `SELECT * FROM public_posts WHERE slug = ? AND ${LIVE_SQL}`,
      [slug, nowIso, nowIso],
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

    const days = intParam(c.req.query("days"), 30, 1, 90);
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
