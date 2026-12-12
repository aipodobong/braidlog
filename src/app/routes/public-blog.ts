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
  mediaUrl,
  SHARE_SHELL_HTML,
  isSharePath,
} from "../../lib/public-blog.js";
import { BLOG_DDL, BLOG_SQL } from "../../storage/schema.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, AuthIdentity } from "../types.js";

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
  const { deps, authenticate, ensureExtraTables, actorSet, emitChange } = ctx;

  // ============================================================
  // HELPERS
  // ============================================================

  /** Ensure blog tables exist (idempotent). */
  async function ensureBlogTables(): Promise<Response | null> {
    try {
      if (typeof deps.ensureBlogSchema === "function") {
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
      // Two first visitors at once (a cold start, `/blog` and `/en/blog` together) both saw no row
      // and both inserted id = 1: the loser got a UNIQUE error and answered 500 (QA muse P2).
      // `DO NOTHING` makes the second a no-op, and the re-read returns the winner's row.
      await deps.storage.execute(
        `INSERT INTO blog_settings (id, skin, custom_domain, adsense_pub_id, adsense_slot_id, adsense_auto_ads, indexnow_key, newsletter_enabled, site_title, site_description, author_name, author_bio, author_avatar_url, social_twitter, social_github, social_linkedin, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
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
    // Even a storage that lost both writes answers with the defaults instead of throwing at the
    // first `settings.skin` read.
    return row ?? { id: 1, ...DEFAULT_BLOG_SETTINGS, updated_at: new Date().toISOString() };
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
                      published_by = ?, last_synced_at = ?, canonical_url = ?, hreflang_en_url = ?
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
                auth.agentId,
                now,
                canonicalUrl,
                hreflangEnUrl,
                existing.id,
              ],
            )
          : await deps.storage.execute(
              `INSERT INTO public_posts (id, memo_id, slug, title, content_md, excerpt_md, og_video_url, og_image_url, series_id, series_part, series_total, status, published_at, published_by, last_synced_at, canonical_url, hreflang_en_url)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'normal', ?, ?, ?, ?, ?)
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
                canonicalUrl,
                hreflangEnUrl,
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
      if (column === "skin" && rawValue !== "" && !["magazine", "docs", "minimal"].includes(rawValue)) {
        return c.json({ ok: false, error: "ERR|invalid_skin" }, 400);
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

  // Share links: `/p/shr_<token>` (and its English, trailing-slash forms) belong to the SPA. They
  // are registered before `/p/:slug` so the SPA shell wins for every share path a browser sends.
  const shareShell = (c: { html: (body: string, status: 200, headers: Record<string, string>) => Response | Promise<Response> }) =>
    c.html(SHARE_SHELL_HTML, 200, { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
  app.get("/p/shr_:token", shareShell);
  app.get("/p/shr_:token/", shareShell);
  app.get("/en/p/shr_:token", shareShell);
  app.get("/en/p/shr_:token/", shareShell);

  // GET /blog — blog index (Korean)
  app.get("/blog", async (c) => {
    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

    const settings = await getBlogSettings();
    const baseUrl = getBaseUrl(c, settings);

    const page = intParam(c.req.query("page"), 1, 1, 100000);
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

    const page = intParam(c.req.query("page"), 1, 1, 100000);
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
    const slug = decodeSlug(c.req.param("slug"));
    // A malformed percent escape is a bad link, not a server fault: it used to throw URIError
    // out of `decodeURIComponent` and answer 500.
    if (slug === null) return c.text("Not Found", 404);
    // `/p/shr_<token>` belongs to the SPA (share view). The route answered plain 404 text here,
    // so a reader who followed a share link never reached the app.
    if (slug.startsWith("shr_")) {
      return c.html(SHARE_SHELL_HTML, 200, {
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex",
      });
    }

    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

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
    const slug = decodeSlug(c.req.param("slug"));
    if (slug === null) return c.text("Not Found", 404);
    if (slug.startsWith("shr_")) {
      return c.html(SHARE_SHELL_HTML, 200, {
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex",
      });
    }

    const readyErr = await ensureBlogTables();
    if (readyErr) return readyErr;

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