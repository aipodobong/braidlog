/**
 * Public Blog Mode — backend utilities.
 *
 * This module contains no route handlers; it provides pure functions and SQL DDL
 * that the route layer composes. Keeping it separate makes the logic testable
 * without a Hono app and keeps the route file focused on wiring.
 */
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { extractTitle, extractSummaryL0, stripFrontmatter } from "./note-utils.js";
import { autolinkHtmlText } from "./autolink.js";
import { MINROCK_CSS, QUIRE_CSS, SOTD_CSS, isPreviewBlogSkin, resolveBlogSkin, type BlogSkin } from "./blog-skins/index.js";
import type { StorageAdapter } from "../storage/adapter.js";
import { BLOG_DDL, BLOG_SQL, ensurePublicBlogSchema as ensurePublicBlogSchemaStorage } from "../storage/schema.js";

/** Re-export schema constants for route layer. */
export { BLOG_DDL, BLOG_SQL, ensurePublicBlogSchemaStorage as ensurePublicBlogSchema };
export { extractSummaryL0 } from "./note-utils.js";

/** ============================================================
 *  1. PII SCANNER
 *  ============================================================ */

/** Result of a PII scan. */
export interface PiiScanResult {
  ok: boolean;
  matches: string[];
}

/**
 * Scan text for personally identifiable information that must not appear
 * on a public blog post.
 *
 * Patterns covered:
 * - Korean phone numbers: 010-XXXX-XXXX
 * - Korean resident registration numbers: YYMMDD-[1-4]XXXXXX
 * - Credit card numbers (Luhn-validated, 13-19 digits)
 * - Bank account patterns (Korean: 3-12 digits with separators)
 * - API keys/tokens: sk-, ghp_, AIza, xai-, Bearer <token>
 * - AWS keys: AKIA..., ASIA...
 * - Generic secrets: 32+ char base64/hex strings with common prefixes
 */
export function scanPublicPii(text: string): PiiScanResult {
  const matches: string[] = [];
  // Normalize zero-width characters, full-width digits/symbols, and en/em-dashes before scanning.
  const normalized = text
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[–—−]/g, "-");

  // Email addresses
  const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  for (const m of normalized.matchAll(emailRe)) matches.push(m[0]);

  // Korean phone: 010/011/016/017/018/019 or +82 (with hyphens, dots, or spaces)
  const phoneRe = /(?:\+82[-.\s]?0?1[016789]|01[016789])[-.\s]?\d{3,4}[-.\s]?\d{4}/g;
  for (const m of normalized.matchAll(phoneRe)) matches.push(m[0]);

  // Korean resident registration number: YYMMDD-[1-4]XXXXXX (hyphen, space, or unhyphenated)
  const rrnRe = /\b\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[- ]?[1-4]\d{6}\b/g;
  for (const m of normalized.matchAll(rrnRe)) matches.push(m[0]);

  // Credit card numbers (13-19 digits, spaces/hyphens allowed) — Luhn check + a real card
  // network prefix. A Luhn-only check flags 1 in 10 random long ids (e.g. the AliExpress
  // product id 1005005029620590 in a URL), so the digits must also fall in a card network's
  // IIN/BIN range and must not sit inside a URL or path token.
  const ccRe = /\b\d(?:[ -]?\d){12,18}\b/g;
  for (const m of normalized.matchAll(ccRe)) {
    const digits = m[0].replace(/[ -]/g, "");
    if (!isCardNumberShape(digits)) continue;
    if (isCommerceIdContext(normalized, m.index ?? 0, m[0].length)) continue;
    if (luhnCheck(digits)) {
      matches.push(m[0]);
    }
  }

  // Korean bank account: 3-12 digits with hyphens. A UUID inside a path
  // (`…/post/a5b3474b-0291-4410-8619-42c1f1def78a/image.png`) carries a hyphenated digit run of
  // this shape; the whole hex-hyphen token is an identifier, not an account number.
  const bankRe = /\b\d{2,6}[- ]\d{2,6}[- ]\d{4,12}\b/g;
  for (const m of normalized.matchAll(bankRe)) {
    if (!isUuidContext(normalized, m.index ?? 0, m[0].length)) matches.push(m[0]);
  }

  // API keys, tokens, and PEM private keys
  const apiPatterns = [
    // OpenAI / Anthropic: sk-..., sk-proj-..., sk-ant-...
    /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/g,
    // Braidlog tokens: bl_...
    /\bbl_[A-Za-z0-9_-]{12,}\b/g,
    /shr_[A-Za-z0-9]{12,}/g,
    // GitHub: ghp_..., github_pat_...
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    // Google AI: AIza...
    /\bAIza[A-Za-z0-9_-]{35,}\b/g,
    // xAI: xai-...
    /\bxai-[A-Za-z0-9]{16,}\b/g,
    // Bearer tokens (generic, 20+ chars)
    /\bBearer\s+[A-Za-z0-9._-]{20,}\b/gi,
    // AWS access keys: AKIA... or ASIA...
    /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
    // PEM private keys
    /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----/g,
    // Generic secret: 20+ char base64/hex with common prefixes
    /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token)["'\s:=]+[A-Za-z0-9._-]{20,}\b/gi,
    // JWT tokens
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  ];

  for (const re of apiPatterns) {
    for (const m of normalized.matchAll(re)) matches.push(m[0]);
  }

  const uniqueMatches = [...new Set(matches)];
  return { ok: uniqueMatches.length === 0, matches: uniqueMatches };
}

/** The match sits inside a `8-4-4-4-12` hex UUID (e.g. an image path), not a bank account. */
const UUID_TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuidContext(text: string, start: number, length: number): boolean {
  let left = start;
  while (left > 0 && /[0-9a-fA-F-]/.test(text[left - 1])) left -= 1;
  let right = start + length;
  while (right < text.length && /[0-9a-fA-F-]/.test(text[right])) right += 1;
  return UUID_TOKEN_RE.test(text.slice(left, right));
}

/**
 * Card network IIN/BIN prefix + length ranges (Visa, Mastercard, Amex, Diners, Discover,
 * UnionPay, JCB, Maestro, Mir). Product and order ids can pass Luhn by chance; requiring a
 * real network prefix keeps card numbers while letting ids such as 1005005029620590 through.
 */
function isCardNumberShape(digits: string): boolean {
  const len = digits.length;
  const p1 = digits[0];
  const p2 = Number(digits.slice(0, 2));
  const p4 = Number(digits.slice(0, 4));
  // Visa: 4 — 13, 16 or 19 digits
  if (p1 === "4" && (len === 13 || len === 16 || len === 19)) return true;
  // Mastercard: 51–55, 2221–2720 — 16 digits
  if (len === 16 && ((p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720))) return true;
  // American Express: 34, 37 — 15 digits
  if (len === 15 && (p2 === 34 || p2 === 37)) return true;
  // Diners Club: 300–305, 36, 38, 39 — 14–19 digits
  if (len >= 14 && len <= 19 && ((p4 >= 3000 && p4 <= 3059) || p2 === 36 || p2 === 38 || p2 === 39)) return true;
  // UnionPay: 62 — 16–19 digits
  if (len >= 16 && len <= 19 && p2 === 62) return true;
  // Discover: 6011, 644–649, 65 — 16–19 digits
  if (len >= 16 && len <= 19 && (p4 === 6011 || (p4 >= 6440 && p4 <= 6499) || p2 === 65)) return true;
  // JCB: 3528–3589 — 16–19 digits
  if (len >= 16 && len <= 19 && p4 >= 3528 && p4 <= 3589) return true;
  // Maestro: 50, 56–69 — 12–19 digits
  if (len >= 12 && len <= 19 && (p2 === 50 || (p2 >= 56 && p2 <= 69))) return true;
  // Mir: 2200–2204 — 16 digits
  if (len === 16 && p4 >= 2200 && p4 <= 2204) return true;
  return false;
}

/**
 * True when the digits sit in a marketplace product/order URL or query (`/item/…`, `/products/…`,
 * `?id=…`, `?sku=…`). Those are catalogue ids, not payment data; a card placed in a normal URL
 * path or page text is still reported.
 */
function isCommerceIdContext(text: string, start: number, length: number): boolean {
  let left = start;
  while (left > 0 && !/\s/.test(text[left - 1])) left -= 1;
  let right = start + length;
  while (right < text.length && !/[\s<>"'()[\]{}]/.test(text[right])) right += 1;
  const token = text.slice(left, right);
  if (!token.includes("://") && !/^www\./i.test(token)) return false;
  return (
    /\/(?:item|items|product|products|goods|dp|order|orders|sku)\//i.test(token) ||
    /[?&](?:id|pid|sku|product_?id|item_?id|goods_?id|order_?id)=/i.test(token)
  );
}

/** Luhn algorithm for credit card validation. */
function luhnCheck(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** ============================================================
 *  2. OG MEDIA EXTRACTION
 *  ============================================================ */

export interface OgMedia {
  /** og:video URL (YouTube, direct .mp4/.webm, etc.) — highest priority */
  videoUrl: string | null;
  /** Poster/thumbnail for the video (og:image) */
  videoPosterUrl: string | null;
  /** og:image URL — used when no video */
  imageUrl: string | null;
}

/**
 * Extract Open Graph media from markdown content.
 * Priority: video (og:video + poster, YouTube URLs, <video> tags, .mp4/.webm links) > image (og:image).
 */
export function extractOgMedia(markdown: string): OgMedia {
  const clean = stripFrontmatter(markdown);

  // 1. og:video meta tag
  const ogVideoMatch = clean.match(/<meta\s+property=["']og:video["']\s+content=["']([^"']+)["']/i);
  const ogVideoUrl = mediaUrl(ogVideoMatch?.[1]);

  // 2. og:image meta tag (used as video poster or standalone image)
  const ogImageMatch = clean.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i);
  const ogImageUrl = mediaUrl(ogImageMatch?.[1]);

  // 2b. The first image the post itself shows — `![alt](src)` in markdown or an <img> tag.
  // It used to be ignored: a post with one picture rendered that picture in the body while
  // og:image, the JSON-LD `image` and the RSS enclosure all stayed empty (AF1/AF6).
  const mdImage = clean.match(/!\[[^\]\n]*\]\(\s*<?([^)\s>]+)/);
  const htmlImage = clean.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
  const bodyImageUrl = mediaUrl(mdImage?.[1]) ?? mediaUrl(htmlImage?.[1]);

  // 3. YouTube URLs (youtube.com/watch, youtu.be, youtube.com/embed, youtube.com/shorts)
  const ytRe = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/g;
  const ytMatches = [...clean.matchAll(ytRe)];
  const youtubeUrl = ytMatches[0]?.[0] ?? null;

  // 4. Direct video file links (.mp4, .webm, .mov)
  const videoFileRe = /https?:\/\/[^\s)"']+\.(?:mp4|webm|mov)(?:\?[^\s)"']*)?/gi;
  const videoFileMatches = [...clean.matchAll(videoFileRe)];
  const directVideoUrl = videoFileMatches[0]?.[0] ?? null;

  // 5. HTML <video> tag with src or source children
  let htmlVideoUrl: string | null = null;
  let htmlVideoPoster: string | null = null;
  const videoTagRe = /<video\b[^>]*>/gi;
  for (const tagMatch of clean.matchAll(videoTagRe)) {
    const tag = tagMatch[0];
    const srcMatch = tag.match(/\bsrc=["']([^"']+)["']/i);
    const posterMatch = tag.match(/\bposter=["']([^"']+)["']/i);
    if (srcMatch) {
      htmlVideoUrl = mediaUrl(srcMatch[1]);
      htmlVideoPoster = mediaUrl(posterMatch?.[1]);
      break;
    }
    // Check for <source> children (simplified: look ahead a bit)
    const afterTag = clean.slice(tagMatch.index! + tag.length, tagMatch.index! + tag.length + 500);
    const sourceMatch = afterTag.match(/<source\b[^>]*\bsrc=["']([^"']+)["']/i);
    if (sourceMatch) {
      htmlVideoUrl = mediaUrl(sourceMatch[1]);
      htmlVideoPoster = mediaUrl(posterMatch?.[1]);
      break;
    }
  }

  // Determine final video URL with priority
  let videoUrl: string | null = null;
  let videoPosterUrl: string | null = null;

  if (ogVideoUrl) {
    videoUrl = ogVideoUrl;
    videoPosterUrl = ogImageUrl; // og:image serves as poster
  } else if (youtubeUrl) {
    const ytId = extractYtId(youtubeUrl);
    videoUrl = ytId ? `https://www.youtube.com/watch?v=${ytId}` : youtubeUrl;
    videoPosterUrl = ogImageUrl ?? (ytId ? `https://img.youtube.com/vi/${ytId}/maxresdefault.jpg` : null);
  } else if (directVideoUrl) {
    videoUrl = directVideoUrl;
    videoPosterUrl = ogImageUrl;
  } else if (htmlVideoUrl) {
    videoUrl = htmlVideoUrl;
    videoPosterUrl = htmlVideoPoster ?? ogImageUrl;
  }

  // Final image URL (only used if no video): the explicit og:image wins, otherwise the first
  // picture in the post stands in for it.
  const imageUrl = videoUrl ? null : (ogImageUrl ?? bodyImageUrl);

  return { videoUrl, videoPosterUrl: videoPosterUrl ?? bodyImageUrl, imageUrl };
}

/**
 * A URL that may be emitted into a meta tag or a JSON-LD field.
 *
 * `javascript:` and `data:` are refused here, at the extraction point, so every consumer —
 * og:video, og:image, twitter:player, the JSON-LD image and the RSS enclosure — inherits the
 * same answer. A media value that came from a post body used to reach `<meta content="...">`
 * unfiltered; http(s) and a root-relative path are the only shapes that survive.
 */
export function mediaUrl(raw: string | null | undefined): string | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  if (/^(?:https?:\/\/|\/(?!\/))/i.test(text)) return text;
  return null;
}

function extractYtId(url: string): string | null {
  const m = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return m?.[1] ?? null;
}

/** ============================================================
 *  3. DATABASE SCHEMA (DDL)
 *  ============================================================ */

export { BLOG_SKINS, isBlogSkin, isPreviewBlogSkin, resolveBlogSkin, type BlogSkin } from "./blog-skins/index.js";

export interface BlogSettingsRow {
  id: number;
  skin: BlogSkin;
  custom_domain: string | null;
  adsense_pub_id: string | null;
  adsense_slot_id: string | null;
  adsense_auto_ads: number;
  indexnow_key: string | null;
  newsletter_enabled: number;
  site_title: string;
  site_description: string;
  author_name: string | null;
  author_bio: string | null;
  author_avatar_url: string | null;
  social_twitter: string | null;
  social_github: string | null;
  social_linkedin: string | null;
  updated_at: string;
  /** Phase 4: the editable bake prompt. Absent on a database that has not run the additive path. */
  publish_prompt?: string | null;
}

export interface PublicPostRow {
  id: string;
  memo_id: string;
  slug: string;
  title: string;
  content_md: string;
  excerpt_md: string | null;
  og_video_url: string | null;
  og_image_url: string | null;
  series_id: string | null;
  series_part: number | null;
  series_total: number | null;
  status: "normal" | "archived" | "deleted";
  published_at: string;
  published_by: string;
  last_synced_at: string;
  canonical_url: string | null;
  hreflang_en_url: string | null;
  // Phase 4 (9-B): the baked article HTML a scheduled publish flips into place, and when it is due.
  // All absent on a database that has not run the additive path — the reader then renders GFM.
  draft_html?: string | null;
  draft_html_at?: string | null;
  draft_html_by?: string | null;
  published_html?: string | null;
  html_baked_at?: string | null;
  scheduled_at?: string | null;
  schedule_status?: string | null;
}

const BLOG_FONTS = `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Serif+KR:wght@500;700;900&amp;display=swap">`;

function themeColors(skin: BlogSkin): string {
  const light = skin === "sotd" ? "#FAFAF5" : skin === "minrock" ? "#f7f4ea" : "#ffffff";
  const dark = skin === "sotd" ? "#0B0B0C" : skin === "quire" ? "#0a0a0a" : "#0f172a";
  return `<meta name="theme-color" content="${light}" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="${dark}" media="(prefers-color-scheme: dark)">`;
}

function renderBlogHeader(settings: BlogSettingsRow, baseUrl: string, isEn: boolean, skin: BlogSkin, path: string, preview: string): string {
  const koPath = isEn ? path.slice(3) : path;
  const index = koPath.startsWith("/blog");
  const switchUrl = escapeHtml(path + (path.includes("?") ? "&skin=" : "?skin="));
  const mark = skin === "quire"
    ? `<svg aria-hidden="true" viewBox="0 0 30 32" width="30" height="32"><rect width="30" height="32" rx="8" fill="currentColor"/><path fill="none" stroke="var(--bg)" stroke-width="2.6" d="M9 24V8h8a4 4 0 0 1 0 8h-4m0 0h5a4 4 0 0 1 0 8h-5"/></svg>`
    : skin === "minrock"
      ? `<svg aria-hidden="true" viewBox="0 0 28 28" width="28" height="28" stroke="var(--accent)" stroke-width="1.7" stroke-linejoin="round" fill="none"><path d="M14 8Q10 5 2 6v15q7-1 12 2 5-3 12-2V6q-8-1-12 2v15M20 4v11l-2-2-2 2V5" /></svg>`
      : skin === "sotd"
        ? `<svg aria-hidden="true" width="30" height="30" viewBox="0 0 32 32" fill="none" stroke-width="1.8"><path stroke="currentColor" d="M16 1v30M1 16h30M5 5l22 22M5 27 27 5"/><path stroke="var(--accent)" stroke-width="3" d="M16 1v15L27 5"/></svg>`
        : "";
  return `<header class="braidlog-header">
    <div class="braidlog-header-inner">
      <a class="braidlog-brand" href="${escapeHtml(baseUrl)}/">${mark}<span>${escapeHtml(settings.site_title?.trim() || "Braidlog")}</span></a>
      <nav class="braidlog-nav" aria-label="${isEn ? "Blog navigation" : "블로그 내비게이션"}">
        <a href="${escapeHtml(baseUrl)}/">${isEn ? "Home" : "홈"}</a>
        <a href="${escapeHtml(baseUrl)}/${isEn ? "en/blog" : "blog"}${preview}"${index ? ' class="active"' : ""}>${isEn ? "Blog" : "블로그"}</a>
        ${settings.social_github ? `<a href="https://github.com/${escapeHtml(settings.social_github)}" target="_blank" rel="noopener">GitHub</a>` : ""}
        ${settings.social_twitter ? `<a href="https://twitter.com/${escapeHtml(settings.social_twitter)}" target="_blank" rel="noopener">Twitter</a>` : ""}
      </nav>
      <nav class="braidlog-skin-switch" aria-label="${isEn ? "Blog style" : "블로그 스타일"}">
        <a href="${switchUrl}quire"${skin === "quire" ? ' aria-current="true"' : ""}>${isEn ? "Magazine" : "매거진"}</a>
        <a href="${switchUrl}minrock"${skin === "minrock" ? ' aria-current="true"' : ""}>${isEn ? "Paper" : "종이"}</a>
        <a href="${switchUrl}sotd"${skin === "sotd" ? ' aria-current="true"' : ""}>${isEn ? "Award" : "어워드"}</a>
      </nav>
      <div class="braidlog-lang-switch">
        <a href="${escapeHtml(baseUrl + koPath)}" class="${!isEn ? "active" : ""}" hreflang="ko">한국어</a>
        <a href="${escapeHtml(baseUrl + "/en" + koPath)}" class="${isEn ? "active" : ""}" hreflang="en">English</a>
      </div>
    </div>
  </header>`;
}

/** Default settings for a new blog. */
export const DEFAULT_BLOG_SETTINGS: Omit<BlogSettingsRow, "id" | "updated_at"> = {
  skin: "quire",
  custom_domain: null,
  adsense_pub_id: null,
  adsense_slot_id: null,
  adsense_auto_ads: 0,
  indexnow_key: null,
  newsletter_enabled: 1,
  site_title: "Braidlog Blog",
  site_description: "",
  author_name: null,
  author_bio: null,
  author_avatar_url: null,
  social_twitter: null,
  social_github: null,
  social_linkedin: null,
};

/**
 * Render a single blog post as HTML (Workers SSR).
 * Includes: JSON-LD Article schema, canonical, hreflang, AdSense, affiliate CTA, newsletter form,
 * sandboxed HTML embed support, skin-specific layout.
 */
export function renderBlogPostHtml(
  post: PublicPostRow,
  settings: BlogSettingsRow,
  baseUrl: string,
  opts: {
    lang?: "ko" | "en";
    skin?: BlogSkin;
    seriesPosts?: Array<{ part: number; slug: string; title: string }>;
    recentPosts?: Array<{ slug: string; title: string }>;
    /** A sanitised article body baked ahead of time; empty means "render the Markdown" (GFM). */
    articleHtml?: string | null;
  } = {}
): string {
  const { lang = "ko", seriesPosts = [], recentPosts = [], articleHtml = null } = opts;
  const isEn = lang === "en";

  const encodedSlug = encodeURIComponent(post.slug);
  const skin = resolveBlogSkin(settings.skin, opts.skin);
  const preview = skin === resolveBlogSkin(settings.skin) ? "" : `?skin=${skin}`;
  const path = `/${isEn ? "en/p/" : "p/"}${encodedSlug}`;
  const canonicalUrl = baseUrl + path;
  const hreflangKo = `${baseUrl}/p/${encodedSlug}`;
  const hreflangEn = `${baseUrl}/en/p/${encodedSlug}`;

  const publishedDate = new Date(post.published_at).toISOString();
  const updatedDate = new Date(post.last_synced_at).toISOString();

  const excerpt = post.excerpt_md ?? extractSummaryL0(post.content_md, 160);
  const ogMedia = extractOgMedia(post.content_md);

  // Build JSON-LD Article schema
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: excerpt,
    image: ogMedia.imageUrl ?? ogMedia.videoPosterUrl ?? undefined,
    datePublished: publishedDate,
    dateModified: updatedDate,
    author: settings.author_name ? { "@type": "Person", name: settings.author_name } : undefined,
    publisher: {
      "@type": "Organization",
      name: settings.site_title,
      logo: settings.author_avatar_url ? { "@type": "ImageObject", url: settings.author_avatar_url } : undefined,
    },
    mainEntityOfPage: { "@type": "WebPage", "@id": canonicalUrl },
  };

  // A baked body (Phase 4) is already sanitised HTML; without one the Markdown is rendered here,
  // which is the GFM fallback a post keeps if its bake never happened or was refused.
  const heroSrc = !ogMedia.videoUrl && ogMedia.imageUrl ? blogImageSrc(ogMedia.imageUrl) : null;
  const baked = articleHtml?.trim() ? articleHtml : null;
  let contentHtml = baked ?? markdownToHtml(post.content_md, post.title);
  if (heroSrc) contentHtml = removeHeroImages(contentHtml, heroSrc, baked !== null);

  // AdSense head script (only on public blog pages)
  const adsenseHead = settings.adsense_pub_id
    ? `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${escapeHtml(settings.adsense_pub_id)}" crossorigin="anonymous"></script>`
    : "";

  // AdSense slot (CLS-safe reserved height)
  const adsenseSlot = settings.adsense_pub_id && settings.adsense_slot_id
    ? `<ins class="adsbygoogle braidlog-ad-slot" style="display:block;min-height:250px" data-ad-client="${escapeHtml(settings.adsense_pub_id)}" data-ad-slot="${escapeHtml(settings.adsense_slot_id)}" data-ad-format="auto" data-full-width-responsive="true"></ins><script>(adsbygoogle=window.adsbygoogle||[]).push({})</script>`
    : "";

  // Affiliate CTA card (rel="sponsored nofollow")
  const affiliateCta = `
    <aside class="braidlog-affiliate-cta" aria-label="Sponsored">
      <p>${isEn ? "Found this helpful?" : "이 글이 도움이 되셨나요?"} <a href="https://braidlog.example/partner" rel="sponsored nofollow" target="_blank" referrerpolicy="no-referrer">${isEn ? "View partner perks" : "파트너 혜택 보기"}</a></p>
    </aside>
  `.trim();

  // Newsletter subscribe form (1-line)
  const newsletterForm = settings.newsletter_enabled
    ? `
      <form class="braidlog-newsletter" action="${escapeHtml(baseUrl)}/api/v1/blog/subscribe" method="POST" aria-label="${isEn ? "Newsletter subscription" : "뉴스레터 구독"}">
        <label for="newsletter-email" class="visually-hidden">${isEn ? "Email address" : "이메일 주소"}</label>
        <input type="email" id="newsletter-email" name="email" placeholder="${isEn ? "Get new posts by email" : "이메일로 새 글 받아보기"}" required autocomplete="email">
        <button type="submit">${isEn ? "Subscribe" : "구독"}</button>
        <input type="hidden" name="source_url" value="${escapeHtml(canonicalUrl)}">
      </form>
    `.trim()
    : "";

  // Series navigation
  const seriesNav = seriesPosts.length > 0
    ? renderSeriesNav(seriesPosts, post.series_part ?? 0, baseUrl, isEn, preview)
    : "";

  // Skin-specific layout
  const skinClass = `skin-${skin}`;
  const bodyClass = `braidlog-post ${skinClass} ${isEn ? "lang-en" : "lang-ko"}`;

  return `<!DOCTYPE html>
<html lang="${isEn ? "en" : "ko"}" class="${bodyClass}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${themeColors(skin)}
  ${BLOG_FONTS}
  <title>${escapeHtml(post.title)} · ${escapeHtml(settings.site_title)}</title>
  <meta name="description" content="${escapeHtml(excerpt)}">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <link rel="alternate" type="text/markdown" href="${escapeHtml(canonicalUrl)}.md">
  <link rel="alternate" hreflang="ko" href="${escapeHtml(hreflangKo)}">
  <link rel="alternate" hreflang="en" href="${escapeHtml(hreflangEn)}">
  <link rel="alternate" hreflang="x-default" href="${escapeHtml(hreflangKo)}">
  <meta property="og:type" content="article">
  <meta property="og:title" content="${escapeHtml(post.title)}">
  <meta property="og:description" content="${escapeHtml(excerpt)}">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
  ${ogMedia.videoUrl ? `<meta property="og:video" content="${escapeHtml(ogMedia.videoUrl)}">` : ""}
  ${ogMedia.videoPosterUrl ? `<meta property="og:image" content="${escapeHtml(ogMedia.videoPosterUrl)}">` : (ogMedia.imageUrl ? `<meta property="og:image" content="${escapeHtml(ogMedia.imageUrl)}">` : "")}
  <meta name="twitter:card" content="${ogMedia.videoUrl ? "player" : "summary_large_image"}">
  <meta name="twitter:title" content="${escapeHtml(post.title)}">
  <meta name="twitter:description" content="${escapeHtml(excerpt)}">
  ${ogMedia.videoUrl ? `<meta name="twitter:player" content="${escapeHtml(ogMedia.videoUrl)}">` : ""}
  ${ogMedia.videoPosterUrl ? `<meta name="twitter:image" content="${escapeHtml(ogMedia.videoPosterUrl)}">` : (ogMedia.imageUrl ? `<meta name="twitter:image" content="${escapeHtml(ogMedia.imageUrl)}">` : "")}
  <script type="application/ld+json">${safeJsonLd(jsonLd)}</script>
  ${adsenseHead}
  <style>${getSkinCss(skin)}</style>
</head>
<body>
  ${renderBlogHeader(settings, baseUrl, isEn, skin, path, preview)}

  <main class="braidlog-main" id="main-content">
    <article class="braidlog-article">
      <header class="braidlog-article-header">
        ${post.series_id ? `<span class="braidlog-series-badge">${isEn ? "Series" : "시리즈"}${post.series_part ? ` ${post.series_part}/${post.series_total}` : ""}</span>` : ""}
        <h1 class="braidlog-article-title">${escapeHtml(post.title)}</h1>
        <div class="braidlog-article-meta">
          <time datetime="${publishedDate}" class="braidlog-published-date">
            ${formatDate(post.published_at, isEn, skin)}
          </time>
          ${settings.author_name ? `<span class="braidlog-author">by ${escapeHtml(settings.author_name)}</span>` : ""}
        </div>
      </header>

      ${ogMedia.videoUrl ? renderVideoEmbed(ogMedia.videoUrl, ogMedia.videoPosterUrl) : (heroSrc ? `<figure class="braidlog-hero-image"><img src="${escapeHtml(heroSrc)}" alt="" loading="eager"></figure>` : "")}

      <div class="braidlog-article-content">${contentHtml}</div>

      ${adsenseSlot}

      ${affiliateCta}

      <footer class="braidlog-article-footer">
        ${seriesNav}
        <div class="braidlog-share">
          <span>${isEn ? "Share" : "공유"}</span>
          <a href="https://twitter.com/intent/tweet?text=${encodeURIComponent(post.title)}&url=${encodeURIComponent(canonicalUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Twitter">Twitter</a>
          <a href="https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(canonicalUrl)}" target="_blank" rel="noopener noreferrer" aria-label="LinkedIn">LinkedIn</a>
          <a href="mailto:?subject=${encodeURIComponent(post.title)}&body=${encodeURIComponent(canonicalUrl)}" aria-label="Email">Email</a>
        </div>
      </footer>
    </article>

    <aside class="braidlog-sidebar">
      ${newsletterForm}
      ${settings.author_name ? renderAuthorCard(settings, isEn) : ""}
      <nav class="braidlog-recent" aria-label="${isEn ? "Recent posts" : "최근 글"}">
        <h3>${isEn ? "Recent Posts" : "최근 글"}</h3>
        <ul id="braidlog-recent-list">${recentPosts.map((rp) => `<li><a href="${escapeHtml(baseUrl)}/${isEn ? "en/p/" : "p/"}${encodeURIComponent(rp.slug)}${preview}">${escapeHtml(rp.title)}</a></li>`).join("")}</ul>
      </nav>
    </aside>
  </main>

  <footer class="braidlog-footer">
    <p>&copy; ${new Date().getFullYear()} ${escapeHtml(settings.site_title)}. ${isEn ? "All rights reserved." : "모든 권리 보유."}</p>
  </footer>
</body>
</html>`;
}

export type BlogIndexPost = Pick<PublicPostRow,
  "slug" | "title" | "content_md" | "excerpt_md" | "series_id" | "series_part" | "series_total" | "published_at">;

/** Render the blog index page (list of posts). */
export function renderBlogIndexHtml(
  posts: BlogIndexPost[],
  settings: BlogSettingsRow,
  baseUrl: string,
  opts: { lang?: "ko" | "en"; page?: number; totalPages?: number; totalPosts?: number; skin?: BlogSkin } = {}
): string {
  const { lang = "ko", page = 1, totalPages = 1, totalPosts = posts.length } = opts;
  const isEn = lang === "en";

  const skin = resolveBlogSkin(settings.skin, opts.skin);
  const preview = skin === resolveBlogSkin(settings.skin) ? "" : `?skin=${skin}`;
  const path = `/${isEn ? "en/blog" : "blog"}${page > 1 ? `?page=${page}` : ""}`;
  const canonicalUrl = baseUrl + path;
  const hreflangKo = `${baseUrl}/blog${page > 1 ? `?page=${page}` : ""}`;
  const hreflangEn = `${baseUrl}/en/blog${page > 1 ? `?page=${page}` : ""}`;

  const adsenseHead = settings.adsense_pub_id
    ? `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${escapeHtml(settings.adsense_pub_id)}" crossorigin="anonymous"></script>`
    : "";

  const skinClass = `skin-${skin}`;
  const bodyClass = `braidlog-index ${skinClass} ${isEn ? "lang-en" : "lang-ko"}`;

  // Read each post's media once: the card and the page's og:image both need it, and a long note
  // was scanned twice for the same first picture on every index render.
  const ogMediaOf = posts.map((post) => extractOgMedia(post.content_md));

  const modern = isPreviewBlogSkin(skin);
  const rss = `<a class="braidlog-rss" href="${isEn ? "/en" : ""}/rss.xml" type="application/rss+xml">
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="3" cy="13" r="1" fill="currentColor"/><path d="M2 7a7 7 0 0 1 7 7M2 2a12 12 0 0 1 12 12"/></svg>RSS</a>`;
  const postsHtml = posts.map((post, index) => {
    const excerpt = post.excerpt_md ?? extractSummaryL0(post.content_md, 200);
    const ogMedia = ogMediaOf[index];
    const postUrl = `${baseUrl}/${isEn ? "en/p/" : "p/"}${encodeURIComponent(post.slug)}${preview}`;
    const publishedDate = formatDate(post.published_at, isEn, skin);
    const featured = skin === "quire" && index === 0;
    const minutes = Math.max(1, Math.ceil(post.content_md.length / (isEn ? 1100 : 500)));

    return `
      <article class="braidlog-post-card">
        ${ogMedia.videoUrl || ogMedia.imageUrl ? `
          <a class="braidlog-card-media" href="${escapeHtml(postUrl)}" aria-label="${escapeHtml(post.title)}">
            ${ogMedia.videoUrl ? renderVideoEmbed(ogMedia.videoUrl, ogMedia.videoPosterUrl, true) : `<img src="${escapeHtml(blogImageSrc(ogMedia.imageUrl!))}" alt="" loading="${modern && !index ? "eager" : "lazy"}">`}
          </a>
        ` : ""}
        <div class="braidlog-card-body">
          ${post.series_id ? `<span class="braidlog-series-badge">${isEn ? "Series" : "시리즈"}${post.series_part ? ` ${post.series_part}/${post.series_total}` : ""}</span>` : ""}
          <h2 class="braidlog-card-title"><a href="${escapeHtml(postUrl)}">${escapeHtml(post.title)}</a></h2>
          <p class="braidlog-card-excerpt">${escapeHtml(excerpt)}</p>
          <div class="braidlog-card-meta">
            ${featured && settings.author_name && settings.author_avatar_url ? `<img src="${escapeHtml(blogImageSrc(settings.author_avatar_url))}" alt="" width="32" height="32" loading="lazy">` : ""}
            <time datetime="${new Date(post.published_at).toISOString()}">${publishedDate}</time>
            ${settings.author_name ? `<span>by ${escapeHtml(settings.author_name)}</span>` : ""}
            ${featured || skin === "sotd" ? `<span>${isEn ? `${minutes} min read` : `약 ${minutes}분`}</span>` : ""}
          </div>
        </div>
      </article>
    `.trim();
  }).join("\n");

  const pagination = totalPages > 1 ? renderPagination(page, totalPages, baseUrl, isEn, preview) : "";

  // The index page had no og:image at all, so a shared link rendered as a bare text card. The
  // newest post's first picture is the honest stand-in for the blog's own cover.
  const indexImage = ogMediaOf
    .map((media) => media.imageUrl ?? media.videoPosterUrl)
    .find((url): url is string => Boolean(url)) ?? null;

  return `<!DOCTYPE html>
<html lang="${isEn ? "en" : "ko"}" class="${bodyClass}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${themeColors(skin)}
  ${BLOG_FONTS}
  <title>${escapeHtml(settings.site_title)} ${isEn ? "· Blog" : "· 블로그"}</title>
  <meta name="description" content="${escapeHtml(settings.site_description)}">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <link rel="alternate" hreflang="ko" href="${escapeHtml(hreflangKo)}">
  <link rel="alternate" hreflang="en" href="${escapeHtml(hreflangEn)}">
  <link rel="alternate" hreflang="x-default" href="${escapeHtml(hreflangKo)}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${escapeHtml(settings.site_title)}">
  <meta property="og:description" content="${escapeHtml(settings.site_description)}">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
  ${indexImage ? `<meta property="og:image" content="${escapeHtml(indexImage)}">` : ""}
  <meta name="twitter:card" content="${indexImage ? "summary_large_image" : "summary"}">
  <meta name="twitter:title" content="${escapeHtml(settings.site_title)}">
  <meta name="twitter:description" content="${escapeHtml(settings.site_description)}">
  ${indexImage ? `<meta name="twitter:image" content="${escapeHtml(indexImage)}">` : ""}
  ${adsenseHead}
  <style>${getSkinCss(skin)}</style>
</head>
<body>
  ${renderBlogHeader(settings, baseUrl, isEn, skin, path, preview)}

  <main class="braidlog-main braidlog-main-index">
    <div class="braidlog-index-header">
      <h1>${modern && settings.site_title?.trim() ? escapeHtml(settings.site_title) : isEn ? "Blog" : "블로그"}</h1>
      <p class="braidlog-index-description">${escapeHtml(settings.site_description?.trim())}</p>
      ${skin === "minrock" && posts.length ? `<div class="braidlog-actions"><a href="#posts">${isEn ? "Read articles" : "글 읽기"} →</a>${rss}</div>` : ""}
    </div>

    ${modern && posts.length ? `<div class="braidlog-latest" id="posts">
      <h2>${skin === "quire" ? `<small>${isEn ? "Journal" : "Latest"}</small>` : ""}${isEn ? "Latest articles" : "최근 글"}</h2>
      <span>${isEn ? `${totalPosts} ${totalPosts === 1 ? "post" : "posts"}` : `전체 ${totalPosts}편`}</span>
      ${skin === "quire" || skin === "sotd" ? rss : ""}
    </div>` : ""}
    ${posts.length ? `<div class="braidlog-posts-grid">${postsHtml}</div>` : `
      <section class="braidlog-post-card">
        <div class="braidlog-card-body">
          ${modern ? `<svg class="braidlog-empty-art" aria-hidden="true" width="120" height="84" viewBox="0 0 120 84" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7">
            <path opacity=".35" d="M8 73h104M18 67h8m65 0h11M19 32v8m-4-4h8"/>
            <path fill="var(--subtle)" d="m29 18 44-7 8 54-44 7z"/>
            <g transform="rotate(8 65 44)"><rect x="43" y="17" width="44" height="54" rx="3" fill="var(--surface)"/>
              <path d="M53 31h12m-12 9h23m-23 7h23m-23 7h15"/><path fill="currentColor" d="M72 17v14l4-3 4 3V17z"/></g>
            <path fill="currentColor" d="M98 8q0 9 8 9-8 0-8 9 0-9-8-9 8 0 8-9Z"/>
          </svg>` : ""}
          <h2 class="braidlog-card-title">${isEn ? "No posts published yet." : "아직 공개된 글이 없습니다."}</h2>
          <p class="braidlog-card-excerpt">${isEn ? "New posts will appear here." : "새 글이 발행되면 이곳에 표시됩니다."}</p>
          ${modern ? rss : ""}
        </div>
      </section>`}

    ${pagination}
  </main>

  <footer class="braidlog-footer">
    <p>&copy; ${new Date().getFullYear()} ${escapeHtml(settings.site_title)}. ${isEn ? "All rights reserved." : "모든 권리 보유."}</p>
  </footer>
</body>
</html>`;
}

/**
 * A share link (`/p/shr_<token>`) is opened by the SPA, not rendered by the public-blog routes.
 *
 * Those routes used to answer the browser with plain `404 Not Found` for every `shr_` slug,
 * because the slug is not a public post: a reader who followed a share link saw text instead of
 * the app. The Worker serves `dist-web/index.html` for that path; this document is the same
 * answer when the route layer is reached without the asset binding (tests, a bare API host).
 */
export const SHARE_SHELL_HTML = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Braidlog — 공유 링크</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;display:grid;min-height:100vh;place-items:center;background:#fff;color:#1e293b}.card{max-width:28rem;padding:2rem;text-align:center}a{color:#2563eb}</style>
</head>
<body>
<div class="card">
<h1>Braidlog</h1>
<p>공유된 노트를 여는 중입니다.</p>
<p><a href="/">Braidlog 열기</a></p>
</div>
<script>var m=location.pathname.match(/shr_[A-Za-z0-9]+/);window.location.replace(m?"/p/"+m[0]:"/");</script>
</body>
</html>`;

/** `/p/shr_<token>` or `/en/p/shr_<token>`, with or without a trailing slash. */
export function isSharePath(pathname: string): boolean {
  return /^\/(?:en\/)?p\/shr_[A-Za-z0-9]+\/?$/.test(pathname);
}

/** ============================================================
 *  5. SEO / FEED GENERATORS
 *  ============================================================ */

/** Generate sitemap.xml */
export function generateSitemapXml(
  posts: Array<Pick<PublicPostRow, "status" | "slug" | "last_synced_at">>,
  settings: BlogSettingsRow,
  baseUrl: string
): string {
  void settings;
  const urls: Array<{ url: string; ko: string; en: string; lastmod?: string; changefreq?: string; priority?: number }> = [
    { url: baseUrl, ko: baseUrl, en: `${baseUrl}/en/blog`, changefreq: "daily", priority: 1.0 },
    { url: `${baseUrl}/blog`, ko: `${baseUrl}/blog`, en: `${baseUrl}/en/blog`, changefreq: "daily", priority: 0.9 },
    { url: `${baseUrl}/en/blog`, ko: `${baseUrl}/blog`, en: `${baseUrl}/en/blog`, changefreq: "daily", priority: 0.9 },
  ];

  for (const post of posts) {
    if (post.status !== "normal") continue;
    const ko = `${baseUrl}/p/${encodeURIComponent(post.slug)}`;
    const en = `${baseUrl}/en/p/${encodeURIComponent(post.slug)}`;
    urls.push(
      { url: ko, ko, en, lastmod: post.last_synced_at, changefreq: "weekly", priority: 0.8 },
      { url: en, ko, en, lastmod: post.last_synced_at, changefreq: "weekly", priority: 0.8 }
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls.map(u => `  <url>
    <loc>${escapeXml(u.url)}</loc>
    ${u.lastmod ? `<lastmod>${u.lastmod.split("T")[0]}</lastmod>` : ""}
    ${u.changefreq ? `<changefreq>${u.changefreq}</changefreq>` : ""}
    ${u.priority ? `<priority>${u.priority}</priority>` : ""}
    <xhtml:link rel="alternate" hreflang="ko" href="${escapeXml(u.ko)}"/>
    <xhtml:link rel="alternate" hreflang="en" href="${escapeXml(u.en)}"/>
    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(u.ko)}"/>
  </url>`).join("\n")}
</urlset>`;
}

/** Generate robots.txt */
export function generateRobotsTxt(baseUrl: string, settings: BlogSettingsRow): string {
  const lines = [
    "User-agent: *",
    "Allow: /",
    `Sitemap: ${baseUrl}/sitemap.xml`,
  ];
  if (settings.custom_domain) {
    lines.push(`Host: ${settings.custom_domain}`);
  }
  return lines.join("\n") + "\n";
}

export type RssPost = Pick<PublicPostRow,
  "status" | "slug" | "title" | "content_md" | "excerpt_md" | "published_at">;

/** Generate rss.xml */
export function generateRssXml(
  posts: RssPost[],
  settings: BlogSettingsRow,
  baseUrl: string,
  opts: { lang?: "ko" | "en" } = {}
): string {
  const { lang = "ko" } = opts;
  const isEn = lang === "en";
  const items = posts
    .filter(p => p.status === "normal")
    .slice(0, 50)
    .map(post => {
      const postUrl = `${baseUrl}/${isEn ? "en/p/" : "p/"}${encodeURIComponent(post.slug)}`;
      const excerpt = post.excerpt_md ?? extractSummaryL0(post.content_md, 300);
      const contentHtml = markdownToHtml(post.content_md);
      const ogMedia = extractOgMedia(post.content_md);
      const pubDate = new Date(post.published_at).toUTCString();

      return `
    <item>
      <title><![CDATA[${safeCdata(plainFeedText(post.title))}]]></title>
      <link>${escapeXml(postUrl)}</link>
      <guid isPermaLink="true">${escapeXml(postUrl)}</guid>
      <description><![CDATA[${safeCdata(plainFeedText(excerpt))}]]></description>
      <content:encoded><![CDATA[${safeCdata(contentHtml)}]]></content:encoded>
      ${ogMedia.imageUrl ? `<media:content url="${escapeXml(ogMedia.imageUrl)}" medium="image" />` : ""}
      ${ogMedia.videoUrl ? `<media:content url="${escapeXml(ogMedia.videoUrl)}" medium="video" />` : ""}
      <pubDate>${pubDate}</pubDate>
      <dc:creator><![CDATA[${safeCdata(settings.author_name ?? "Braidlog")}]]></dc:creator>
    </item>`;
    }).join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
     xmlns:content="http://purl.org/rss/1.0/modules/content/"
     xmlns:media="http://search.yahoo.com/mrss/"
     xmlns:dc="http://purl.org/dc/elements/1.1/"
     xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title><![CDATA[${safeCdata(settings.site_title)} ${isEn ? "· Blog" : "· 블로그"}]]></title>
    <link>${escapeXml(baseUrl)}/${isEn ? "en/blog" : "blog"}</link>
    <description><![CDATA[${safeCdata(settings.site_description)}]]></description>
    <language>${isEn ? "en" : "ko"}</language>
    <atom:link href="${baseUrl}/${isEn ? "en/" : ""}rss.xml" rel="self" type="application/rss+xml" />
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    ${items}
  </channel>
</rss>`;
}

/** Generate ads.txt (for AdSense) */
export function generateAdsTxt(settings: BlogSettingsRow): string {
  if (!settings.adsense_pub_id) return "# No AdSense publisher ID configured\n";
  return `google.com, ${settings.adsense_pub_id}, DIRECT, f08c47fec0942fa0\n`;
}

/** Ping IndexNow (fire-and-forget) */
export async function pingIndexNow(
  settings: BlogSettingsRow,
  urls: string[],
  baseUrl: string
): Promise<void> {
  if (!settings.indexnow_key) return;
  const key = settings.indexnow_key;
  const endpoint = `https://api.indexnow.org/indexnow?url=${encodeURIComponent(urls[0])}&key=${encodeURIComponent(key)}`;
  try {
    // Fire and forget — best effort
    await fetch(endpoint, { method: "POST", body: JSON.stringify({ host: new URL(baseUrl).host, key, urlList: urls }) });
  } catch {
    // Ignore network errors
  }
}

/** ============================================================
 *  6. HELPERS
 *  ============================================================ */

/** Minimal markdown-to-HTML (for SSR; production should use a proper parser). */
export function markdownToHtml(md: string, title?: string): string {
  const clean = title ? stripDuplicateTitle(stripFrontmatter(md), title) : stripFrontmatter(md);
  const lines = clean.split(/\r?\n/);
  const blocks: string[] = [];
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    const open = /^ {0,3}(`{3,}|~{3,})\s*([\w.+#-]*)/.exec(lines[i]);
    if (!open) continue;
    if (start < i) blocks.push(renderProse(lines.slice(start, i).join("\n")));
    const [, fence, lang] = open;
    start = ++i;
    for (; i < lines.length; i++) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[i]);
      if (close?.[1].startsWith(fence)) break;
    }
    const code = lines.slice(start, i).join("\n");
    blocks.push(`<pre><code class="language-${lang}">${escapeHtml(code)}</code></pre>`);
    start = i + 1;
  }
  if (start < lines.length) blocks.push(renderProse(lines.slice(start).join("\n")));
  return blocks.join("");
}

function renderProse(text: string): string {
  let html = convertTablesAndQuotes(escapeHtml(text));
  html = html.replace(/^ {0,3}(?:-{3,}|\*{3,}|_{3,}) {0,3}$/gm, "<hr>");

  // Inline code
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");

  // Headings
  html = html.replace(/^### (.+)$/gm, "<h3>$1</h3>");
  html = html.replace(/^## (.+)$/gm, "<h2>$1</h2>");
  html = html.replace(/^# (.+)$/gm, "<h1>$1</h1>");

  // Bold/italic
  html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\*(.+?)\*/g, "<em>$1</em>");

  // Strip wikilinks to avoid leaking private memo titles/links
  html = html.replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_m, a: string, b?: string) => b || a);

  // Images (before links so ![alt](url) isn't matched as a link)
  html = html.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt: string, url: string) => {
    const safe = sanitizePublicUrl(url);
    return safe ? `<figure><img src="${escapeHtml(blogImageSrc(safe))}" alt="${alt}" loading="lazy" referrerpolicy="no-referrer"><figcaption>${alt}</figcaption></figure>` : alt;
  });

  // Links (only http/https/relative / allowed — blocks javascript:, data:, vbscript:)
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
    const safe = sanitizePublicUrl(url);
    return safe ? `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
  });

  // GFM autolink literals: a bare `http(s)://…` in prose is a link here too, the same as the
  // app's MarkdownView. Runs after the code and link passes so their contents are skipped.
  html = autolinkHtmlText(html);

  html = html.replace(/^- (.+)$/gm, "<li>$1</li>");
  html = html.replace(/(?:<li>.*<\/li>\n?)+/g, "<ul>$&</ul>");
  html = html.replace(/^(?:\d+\. .+(?:\n|$))+/gm, list =>
    "<ol>" + list.replace(/^\d+\. (.+)$/gm, "<li>$1</li>") + "</ol>"
  );

  // Close paragraphs at block boundaries even without a blank line.
  html = "<p>" + html.replace(/\n\n+/g, "</p><p>") + "</p>";
  html = html.replace(/<(?:h[1-6]|blockquote|ul|ol|figure|div|hr)\b/g, "</p>$&");
  html = html.replace(/<\/(?:h[1-6]|blockquote|ul|ol|figure|div)>|<hr>/g, "$&<p>");
  html = html.replace(/<p>\s*<\/p>/g, "");
  return html;
}

/**
 * The body's own H1, when it only repeats the post title.
 *
 * A note usually opens with `# 제목`, and the blog page already prints the title in its own header
 * (`<h1 class="braidlog-article-title">`), so the published page showed the same headline twice.
 * Only a leading H1 that matches the title (ignoring case, emphasis marks and spacing) is dropped;
 * a second heading further down is the author's structure and stays.
 */
function stripDuplicateTitle(md: string, title: string): string {
  const lines = md.split(/\r?\n/);
  const normalize = (s: string) => s.replace(/[*_`#\s]+/g, "").toLowerCase();
  const wanted = normalize(title);
  if (!wanted) return md;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const m = /^#\s+(.+?)\s*$/.exec(lines[i].trim());
    if (!m) return md;
    if (normalize(m[1]) !== wanted) return md;
    lines.splice(i, 1);
    return lines.join("\n");
  }
  return md;
}

// parse5 decodes attributes. Splice only matching source ranges to preserve baked markup.
function removeHeroImages(html: string, heroSrc: string, baked: boolean): string {
  const stack: DefaultTreeAdapterMap["childNode"][] = parseFragment(html, { sourceCodeLocationInfo: true }).childNodes;
  const ranges: { startOffset: number; endOffset: number }[] = [];
  while (stack.length) {
    const node = stack.pop()!;
    if (!("tagName" in node)) continue;
    if (node.tagName !== "img") {
      for (const child of node.childNodes) stack.push(child);
      continue;
    }
    if (!node.attrs.some(attr => attr.name === "src" && attr.value === heroSrc)) continue;
    const parent = node.parentNode;
    let location = node.sourceCodeLocation;
    if (!baked && parent && "tagName" in parent && parent.tagName === "figure") {
      const children = parent.childNodes;
      if (children[0] === node && (children.length === 1 ||
          (children.length === 2 && children[1].nodeName === "figcaption"))) {
        location = parent.sourceCodeLocation;
      }
    }
    if (location) ranges.push(location);
  }
  let result = "";
  let offset = 0;
  for (const range of ranges.sort((a, b) => a.startOffset - b.startOffset)) {
    result += html.slice(offset, range.startOffset);
    offset = range.endOffset;
  }
  return result + html.slice(offset);
}

/**
 * Where a published post's picture loads from.
 *
 * A host can answer 200 and still refuse the display: `Cross-Origin-Resource-Policy: same-origin`
 * (muse.ai sends it with every file) makes the browser drop the response, so the post showed a
 * broken image. The same-origin proxy re-serves it, and the third-party host never sees the
 * reader. A relative or same-origin path is left alone.
 */
function blogImageSrc(url: string): string {
  if (!/^https?:\/\//i.test(url)) return url;
  return `/api/v1/proxy/image?url=${encodeURIComponent(url)}`;
}

/**
 * The one raw tag a table cell may carry: `<br>` in its three spellings.
 *
 * The body is HTML-escaped before the passes run, so the writer's `<br>` arrives as
 * `&lt;br&gt;`; turning those three back into a real break is a fixed substitution, not an
 * opening for arbitrary HTML — anything else stays escaped and shows as text.
 */
function tableCellBreaks(text: string): string {
  return text.replace(/&lt;br\s*\/?&gt;/gi, "<br>");
}

/** A GFM table's delimiter row: `|---|:---:|---:|`, with or without the outer pipes. */
const TABLE_DELIMITER = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function splitTableRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").map((cell) => cell.trim());
}

function tableAlignment(cell: string): string {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return "";
}

/**
 * GFM tables, which the published page used to print as raw `| a | b |` lines.
 *
 * `renderBlogPostHtml` is SSR without a markdown dependency, and its paragraph pass turned a
 * table into one run-on paragraph of pipes and dashes (the report's "표가 마크다운 원문으로 노출").
 * A header line followed by a delimiter row is now a real `<table>`; every cell is already
 * HTML-escaped by the caller, and inline emphasis/links inside a cell still go through the passes
 * that follow.
 */
function convertTablesAndQuotes(html: string): string {
  const lines = html.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("&gt; ")) {
      out.push(`<blockquote>${line.slice(5)}</blockquote>`);
      continue;
    }
    const next = lines[i + 1];
    if (
      line.includes("|") &&
      next !== undefined &&
      next.includes("-") &&
      next.includes("|") &&
      TABLE_DELIMITER.test(next)
    ) {
      const head = splitTableRow(line);
      const align = splitTableRow(next);
      if (head.length === align.length && head.length > 0) {
        const aligns = align.map(tableAlignment);
        const cell = (tag: "th" | "td", text: string, k: number) => {
          const style = aligns[k] ? ` style="text-align:${aligns[k]}"` : "";
          return `<${tag}${style}>${tableCellBreaks(text)}</${tag}>`;
        };
        const headHtml = head.map((text, k) => cell("th", text, k)).join("");
        let j = i + 2;
        const bodyRows: string[] = [];
        while (j < lines.length && lines[j].trim() !== "" && lines[j].includes("|")) {
          const cells = splitTableRow(lines[j]);
          bodyRows.push(`<tr>${head.map((_, k) => cell("td", cells[k] ?? "", k)).join("")}</tr>`);
          j++;
        }
        out.push(
          `<div class="braidlog-table-wrap"><table class="braidlog-table"><thead><tr>${headHtml}</tr></thead><tbody>${bodyRows.join("")}</tbody></table></div>`
        );
        i = j - 1;
        continue;
      }
    }
    out.push(line);
  }
  return out.join("\n");
}

function renderVideoEmbed(videoUrl: string, posterUrl: string | null, thumbnail = false): string {
  // YouTube embed
  const ytId = extractYtId(videoUrl);
  if (ytId) {
    const embedUrl = `https://www.youtube.com/embed/${ytId}`;
    if (thumbnail) {
      return `<img src="${blogImageSrc(`https://img.youtube.com/vi/${ytId}/maxresdefault.jpg`)}" alt="YouTube video" loading="lazy">`;
    }
    return `<div class="braidlog-video-wrapper"><iframe src="${embedUrl}" title="YouTube video" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen loading="lazy"></iframe></div>`;
  }

  // Direct video file
  if (/\.(mp4|webm|mov)(\?|$)/i.test(videoUrl)) {
    if (thumbnail) {
      return `<video src="${escapeHtml(videoUrl)}" muted playsinline poster="${posterUrl ? escapeHtml(posterUrl) : ""}"></video>`;
    }
    return `<video src="${escapeHtml(videoUrl)}" controls poster="${posterUrl ? escapeHtml(posterUrl) : ""}" playsinline></video>`;
  }

  // Generic iframe fallback
  if (thumbnail) {
    return `<div class="braidlog-video-placeholder">Video</div>`;
  }
  return `<div class="braidlog-video-wrapper"><iframe src="${escapeHtml(videoUrl)}" allowfullscreen loading="lazy"></iframe></div>`;
}

function renderSeriesNav(
  seriesPosts: Array<{ part: number; slug: string; title: string }>,
  currentPart: number,
  baseUrl: string,
  isEn: boolean,
  preview: string
): string {
  const sorted = [...seriesPosts].sort((a, b) => a.part - b.part);
  const currentIdx = sorted.findIndex(p => p.part === currentPart);
  const prev = currentIdx > 0 ? sorted[currentIdx - 1] : null;
  const next = currentIdx < sorted.length - 1 ? sorted[currentIdx + 1] : null;

  return `
    <nav class="braidlog-series-nav" aria-label="${isEn ? "Series navigation" : "시리즈 내비게이션"}">
      ${prev ? `<a class="braidlog-series-prev" href="${baseUrl}/${isEn ? "en/p/" : "p/"}${encodeURIComponent(prev.slug)}${preview}" rel="prev">← ${isEn ? "Previous" : "이전"}: ${escapeHtml(prev.title)}</a>` : `<span class="braidlog-series-prev disabled">${isEn ? "Previous" : "이전"}</span>`}
      <span class="braidlog-series-current">${isEn ? "Part" : "파트"} ${currentPart} / ${sorted.length}</span>
      ${next ? `<a class="braidlog-series-next" href="${baseUrl}/${isEn ? "en/p/" : "p/"}${encodeURIComponent(next.slug)}${preview}" rel="next">${isEn ? "Next" : "다음"}: ${escapeHtml(next.title)} →</a>` : `<span class="braidlog-series-next disabled">${isEn ? "Next" : "다음"}</span>`}
    </nav>
  `.trim();
}

function renderAuthorCard(settings: BlogSettingsRow, isEn: boolean): string {
  return `
    <aside class="braidlog-author-card">
      ${settings.author_avatar_url ? `<img src="${escapeHtml(blogImageSrc(settings.author_avatar_url))}" alt="" class="braidlog-author-avatar">` : ""}
      <div class="braidlog-author-info">
        <h4>${escapeHtml(settings.author_name ?? "")}</h4>
        ${settings.author_bio ? `<p>${escapeHtml(settings.author_bio)}</p>` : ""}
      </div>
      <div class="braidlog-author-links">
        ${settings.social_twitter ? `<a href="https://twitter.com/${escapeHtml(settings.social_twitter)}" target="_blank" rel="noopener">Twitter</a>` : ""}
        ${settings.social_github ? `<a href="https://github.com/${escapeHtml(settings.social_github)}" target="_blank" rel="noopener">GitHub</a>` : ""}
        ${settings.social_linkedin ? `<a href="https://linkedin.com/in/${escapeHtml(settings.social_linkedin)}" target="_blank" rel="noopener">LinkedIn</a>` : ""}
      </div>
    </aside>
  `.trim();
}

function renderPagination(page: number, totalPages: number, baseUrl: string, isEn: boolean, preview: string): string {
  const href = (n: number) => {
    const query = n > 1 ? `?page=${n}${preview.replace("?", "&")}` : preview;
    return escapeHtml(`${baseUrl}/${isEn ? "en/blog" : "blog"}${query}`);
  };
  const links: string[] = [];
  if (page > 1) {
    links.push(`<a href="${href(page - 1)}" rel="prev">${isEn ? "← Previous" : "← 이전"}</a>`);
  }
  for (let i = Math.max(1, page - 2); i <= Math.min(totalPages, page + 2); i++) {
    if (i === page) {
      links.push(`<span class="current">${i}</span>`);
    } else {
      links.push(`<a href="${href(i)}">${i}</a>`);
    }
  }
  if (page < totalPages) {
    links.push(`<a href="${href(page + 1)}" rel="next">${isEn ? "Next →" : "다음 →"}</a>`);
  }
  return `<nav class="braidlog-pagination" aria-label="${isEn ? "Pagination" : "페이지네이션"}">${links.join("")}</nav>`;
}

function formatDate(iso: string, isEn: boolean, skin: BlogSkin): string {
  const date = new Date(iso);
  if (skin === "sotd") return date.toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
  if (isEn) {
    return date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Seoul" });
  }
  return date.toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Seoul" });
}

function safeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

/**
 * The words of a string, not its markup.
 *
 * A feed reader renders `<description>` as HTML when the feed says so, and a title is a line of
 * text everywhere. SSR escapes both (`&lt;script&gt;`), but these two fields went into CDATA with
 * their tags intact, so the same post read differently in a reader than on the page (QA muse P3).
 * Stripping the markup — not escaping it — is what keeps CDATA honest: `&amp;` inside CDATA would
 * reach the reader as those five characters.
 */
function plainFeedText(s: unknown): string {
  return String(s ?? "")
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function safeCdata(s: unknown): string {
  return String(s ?? "").replace(/\]\]>/g, "]]]]><![CDATA[>");
}

function sanitizePublicUrl(escapedUrl: string): string | null {
  const decoded = escapedUrl
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
  if (/^(?:https?:\/\/|\/(?!\/))/i.test(decoded)) {
    return decoded;
  }
  return null;
}

function escapeHtml(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Skin-specific CSS (inlined for SSR) */
function skinCssOnly(skin: BlogSkin): string {
  const base = `
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html { font-size: 16px; -webkit-text-size-adjust: 100%; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; line-height: 1.7; color: #1e293b; background: #ffffff; }
    a { color: #2563eb; text-decoration: none; }
    a:hover { text-decoration: underline; }
    .visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
    .braidlog-header { border-bottom: 1px solid #e2e8f0; position: sticky; top: 0; background: #fff; z-index: 100; }
    .braidlog-header-inner { max-width: 1120px; margin: 0 auto; padding: 1rem 1.5rem; display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap; }
    .braidlog-brand { font-weight: 700; font-size: 1.25rem; color: #0f172a; }
    .braidlog-nav { display: flex; gap: 1.5rem; align-items: center; }
    .braidlog-nav a { font-weight: 500; color: #475569; }
    .braidlog-nav a.active { color: #0f172a; }
    .braidlog-lang-switch { display: flex; gap: 0.5rem; }
    .braidlog-lang-switch a { padding: 0.25rem 0.75rem; border: 1px solid #e2e8f0; border-radius: 9999px; font-size: 0.875rem; color: #475569; }
    .braidlog-lang-switch a.active { background: #0f172a; color: #fff; border-color: #0f172a; }
    .braidlog-main { max-width: 1120px; margin: 0 auto; padding: 2rem 1.5rem; display: grid; grid-template-columns: 1fr 280px; gap: 2rem; }
    @media (max-width: 900px) { .braidlog-main { grid-template-columns: 1fr; } }
    .braidlog-article { background: #fff; min-width: 0; }
    .braidlog-article-header { margin-bottom: 1.5rem; }
    .braidlog-series-badge { display: inline-block; font-size: 0.75rem; font-weight: 600; color: #1d4ed8; background: #dbeafe; padding: 0.125rem 0.5rem; border-radius: 9999px; margin-bottom: 0.5rem; }
    .braidlog-article-title { font-size: 2.25rem; font-weight: 800; line-height: 1.2; color: #0f172a; margin-bottom: 0.75rem; overflow-wrap: anywhere; word-break: break-word; }
    .braidlog-article-meta { display: flex; gap: 1.5rem; color: #475569; font-size: 0.875rem; }
    .braidlog-hero-image { margin: 1.5rem 0; }
    .braidlog-hero-image img { width: 100%; height: auto; display: block; border-radius: 0.5rem; }
    .braidlog-video-wrapper { position: relative; width: 100%; aspect-ratio: 16/9; margin: 1.5rem 0; border-radius: 0.5rem; overflow: hidden; background: #000; }
    .braidlog-video-wrapper iframe, .braidlog-video-wrapper video { width: 100%; height: 100%; display: block; }
    .braidlog-article-content { font-size: 1.0625rem; overflow-wrap: anywhere; word-break: break-word; }
    .braidlog-article-content h1 { font-size: 2rem; margin: 2rem 0 1rem; }
    .braidlog-article-content h2 { font-size: 1.5rem; margin: 2rem 0 1rem; padding-bottom: 0.5rem; border-bottom: 1px solid #e2e8f0; }
    .braidlog-article-content h3 { font-size: 1.25rem; margin: 1.5rem 0 0.75rem; }
    .braidlog-article-content p { margin: 1rem 0; }
    .braidlog-article-content ul, .braidlog-article-content ol { margin: 1rem 0; padding-left: 1.5rem; }
    .braidlog-article-content li { margin: 0.5rem 0; }
    .braidlog-article-content blockquote { border-left: 4px solid #2563eb; padding: 0.75rem 1.5rem; margin: 1.5rem 0; background: #f8fafc; border-radius: 0 0.5rem 0.5rem 0; }
    .braidlog-article-content code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; background: #f1f5f9; padding: 0.125rem 0.375rem; border-radius: 0.25rem; }
    .braidlog-article-content pre { background: #0f172a; color: #e2e8f0; padding: 1.5rem; border-radius: 0.5rem; overflow-x: auto; margin: 1.5rem 0; }
    .braidlog-article-content pre code { background: transparent; padding: 0; font-size: 0.875rem; line-height: 1.6; }
    .braidlog-article-content img { max-width: 100%; height: auto; border-radius: 0.5rem; }
    /* Batch 9-D capped this wrapper at 70vh so a long table's header could stick inside it.
       2026-12-18: the cap made a second scrollbar inside the page — the reading column stopped
       if the pointer was over the table — so the cap is gone and the page scrolls the table.
       Sideways still gets its own box, because a wide table must not widen the page. */
    .braidlog-table-wrap { margin: 1.5rem 0; overflow-x: auto; }
    /* Sideways only, with a 4px thumb instead of the browser's full-width trough (2026-12-18). */
    .braidlog-table-wrap { overflow-y: hidden; overscroll-behavior-x: contain; }
    .braidlog-table-wrap::-webkit-scrollbar { height: 4px; width: 0; }
    .braidlog-table-wrap::-webkit-scrollbar-track { background: transparent; }
    .braidlog-table-wrap::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 999px; }
    /* Firefox only: Chromium would let scrollbar-width override the 4px ::-webkit-scrollbar. */
    @supports not selector(::-webkit-scrollbar) {
      .braidlog-table-wrap { scrollbar-width: thin; scrollbar-color: #cbd5e1 transparent; }
    }
    .braidlog-table { width: 100%; border-collapse: collapse; font-size: 0.9375rem; }
    /* keep-all keeps 네트워크 and 현관 감지 whole; break-word lets a lone URL wrap. */
    .braidlog-table th, .braidlog-table td { border: 1px solid #e2e8f0; padding: 0.5rem 0.75rem; text-align: left; vertical-align: top; word-break: keep-all; overflow-wrap: break-word; }
    /* No column has a floor of its own: every column, first or last, shrinks with its content. */
    .braidlog-table thead th { background: #f8fafc; font-weight: 600; color: #0f172a; white-space: nowrap; }
    .braidlog-article-content figure { margin: 1.5rem 0; }
    .braidlog-article-content figcaption { text-align: center; font-size: 0.875rem; color: #64748b; margin-top: 0.5rem; }
    .braidlog-ad-slot { margin: 2rem 0; border-radius: 0.5rem; overflow: hidden; }
    .braidlog-affiliate-cta { border: 1px solid #e2e8f0; border-radius: 0.5rem; padding: 1.5rem; margin: 2rem 0; background: #f8fafc; font-size: 0.9375rem; }
    .braidlog-affiliate-cta a { font-weight: 600; }
    .braidlog-article-footer { margin-top: 3rem; padding-top: 2rem; border-top: 1px solid #e2e8f0; }
    .braidlog-series-nav { display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap; margin-bottom: 1.5rem; }
    .braidlog-series-prev, .braidlog-series-next { font-weight: 500; }
    .braidlog-series-prev.disabled, .braidlog-series-next.disabled { color: #94a3b8; pointer-events: none; }
    .braidlog-series-current { color: #64748b; font-size: 0.875rem; }
    .braidlog-share { display: flex; gap: 0.75rem; align-items: center; flex-wrap: wrap; font-size: 0.875rem; color: #64748b; }
    .braidlog-share a { padding: 0.375rem 0.75rem; border: 1px solid #e2e8f0; border-radius: 0.375rem; color: #475569; }
    .braidlog-sidebar { display: flex; flex-direction: column; gap: 2rem; }
    .braidlog-newsletter { display: flex; gap: 0.5rem; }
    .braidlog-newsletter input { flex: 1; padding: 0.5rem 0.75rem; border: 1px solid #e2e8f0; border-radius: 0.375rem; font-size: 0.875rem; }
    .braidlog-newsletter button { padding: 0.5rem 1rem; background: #0f172a; color: #fff; border: none; border-radius: 0.375rem; font-weight: 600; cursor: pointer; }
    .braidlog-author-card { display: flex; gap: 1rem; align-items: flex-start; padding: 1.5rem; border: 1px solid #e2e8f0; border-radius: 0.5rem; background: #f8fafc; }
    .braidlog-author-avatar { width: 64px; height: 64px; border-radius: 50%; object-fit: cover; }
    .braidlog-author-info h4 { font-size: 1rem; margin-bottom: 0.25rem; }
    .braidlog-author-info p { font-size: 0.875rem; color: #64748b; margin: 0; }
    .braidlog-author-links { display: flex; gap: 0.75rem; margin-top: 0.75rem; }
    .braidlog-author-links a { font-size: 0.875rem; color: #475569; }
    .braidlog-recent h3 { font-size: 0.875rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; margin-bottom: 0.75rem; }
    .braidlog-recent ul { list-style: none; }
    .braidlog-recent li { margin-bottom: 0.5rem; }
    .braidlog-recent a { font-size: 0.875rem; color: #334155; }
    .braidlog-footer { border-top: 1px solid #e2e8f0; padding: 2rem 1.5rem; text-align: center; color: #64748b; font-size: 0.875rem; }
    .braidlog-index-header { text-align: center; margin-bottom: 3rem; }
    .braidlog-index-header h1 { font-size: 3rem; font-weight: 800; color: #0f172a; margin-bottom: 1rem; }
    .braidlog-index-description { color: #64748b; font-size: 1.125rem; max-width: 600px; margin: 0 auto; }
    .braidlog-posts-grid { display: grid; gap: 2rem; }
    .braidlog-post-card { border: 1px solid #e2e8f0; border-radius: 0.75rem; overflow: hidden; background: #fff; transition: box-shadow 0.2s, transform 0.2s; }
    .braidlog-post-card:hover { box-shadow: 0 10px 25px -5px rgba(0,0,0,0.1); transform: translateY(-2px); }
    .braidlog-card-media { display: block; aspect-ratio: 16/9; overflow: hidden; background: #f1f5f9; }
    .braidlog-card-media img, .braidlog-card-media video { width: 100%; height: 100%; object-fit: cover; }
    .braidlog-card-body { padding: 1.5rem; }
    .braidlog-card-title { font-size: 1.25rem; font-weight: 700; line-height: 1.3; margin-bottom: 0.75rem; overflow-wrap: anywhere; word-break: break-word; }
    .braidlog-card-title a { color: #0f172a; }
    .braidlog-card-excerpt { color: #475569; font-size: 0.9375rem; line-height: 1.6; margin-bottom: 1rem; overflow-wrap: anywhere; }
    .braidlog-card-meta { display: flex; gap: 1rem; font-size: 0.8125rem; color: #475569; }
    .braidlog-pagination { display: flex; justify-content: center; gap: 0.5rem; margin-top: 3rem; flex-wrap: wrap; }
    .braidlog-pagination a { padding: 0.5rem 1rem; border: 1px solid #e2e8f0; border-radius: 0.375rem; color: #475569; }
    .braidlog-pagination .current { padding: 0.5rem 1rem; background: #0f172a; color: #fff; border-radius: 0.375rem; }
    @media (prefers-color-scheme: dark) {
      body { color: #e2e8f0; background: #0f172a; }
      a { color: #60a5fa; }
      .braidlog-header { background: #0f172a; border-color: #1e293b; }
      .braidlog-brand, .braidlog-nav a.active, .braidlog-article-title, .braidlog-index-header h1, .braidlog-card-title a { color: #f8fafc; }
      .braidlog-nav a, .braidlog-article-meta, .braidlog-card-excerpt, .braidlog-card-meta, .braidlog-footer, .braidlog-recent a, .braidlog-share a { color: #cbd5e1; }
      .braidlog-article, .braidlog-post-card { background: #1e293b; border-color: #334155; }
      .braidlog-affiliate-cta, .braidlog-author-card, .braidlog-article-content blockquote { background: #1e293b; border-color: #334155; }
      .braidlog-article-content code { background: #334155; color: #f8fafc; }
      .braidlog-newsletter input { background: #0f172a; border-color: #334155; color: #f8fafc; }
      .braidlog-newsletter button { background: #3b82f6; }
      /* Small print that stayed #64748b on #1e293b (3.0:1) — under WCAG AA for body text. */
      .braidlog-article-content figcaption, .braidlog-series-current, .braidlog-author-info p,
      .braidlog-index-description, .braidlog-recent h3, .braidlog-share, .braidlog-series-prev.disabled,
      .braidlog-series-next.disabled, .braidlog-card-media { color: #cbd5e1; }
      .braidlog-card-media { background: #334155; }
      .braidlog-lang-switch a { border-color: #334155; color: #cbd5e1; }
      .braidlog-lang-switch a.active { background: #1e293b; color: #f8fafc; border-color: #334155; }
      .braidlog-pagination a { border-color: #334155; color: #cbd5e1; }
      .braidlog-pagination .current { background: #3b82f6; color: #fff; }
      .braidlog-article-content blockquote { color: #e2e8f0; }
      .braidlog-footer { border-color: #1e293b; }
    }
    /* A 320px phone: the grid children must be allowed to shrink, or the pre/table and the
       newsletter row push the page wider than the viewport. The table has its own sideways box
       now, so it keeps its table layout (display:block would lose the column widths). */
    .braidlog-main { min-width: 0; }
    .braidlog-main > *, .braidlog-article, .braidlog-posts-grid, .braidlog-sidebar { min-width: 0; }
    .braidlog-table-wrap { max-width: 100%; }
    .braidlog-article-content pre { max-width: 100%; }
    .braidlog-newsletter { flex-wrap: wrap; }
    .braidlog-newsletter input { min-width: 0; }
    .braidlog-author-card { flex-wrap: wrap; }
    @media (max-width: 420px) {
      .braidlog-main { padding: 1.25rem 1rem; }
      .braidlog-header-inner { padding: 0.75rem 1rem; }
      .braidlog-article-title { font-size: 1.75rem; }
      .braidlog-index-header h1 { font-size: 2.25rem; }
      .braidlog-card-body { padding: 1.125rem; }
    }
  `;

  if (skin === "docs") {
    return base + `
      .skin-docs .braidlog-main { grid-template-columns: 260px 1fr; }
      @media (max-width: 900px) { .skin-docs .braidlog-main { grid-template-columns: 1fr; } }
      .skin-docs .braidlog-sidebar { order: -1; border-right: 1px solid #e2e8f0; padding-right: 2rem; }
      .skin-docs .braidlog-article-content { max-width: 800px; }
      .skin-docs .braidlog-nav { flex-direction: column; align-items: flex-start; gap: 0.5rem; }
    `;
  }

  if (skin === "minimal") {
    return base + `
      .skin-minimal .braidlog-header { border: none; background: transparent; }
      .skin-minimal .braidlog-brand { font-size: 1rem; }
      .skin-minimal .braidlog-main { max-width: 720px; grid-template-columns: 1fr; padding: 3rem 1.5rem; }
      .skin-minimal .braidlog-article-title { font-size: 2rem; }
      .skin-minimal .braidlog-post-card { border: none; border-bottom: 1px solid #e2e8f0; border-radius: 0; background: transparent; }
      .skin-minimal .braidlog-post-card:hover { box-shadow: none; transform: none; }
      .skin-minimal .braidlog-card-media { display: none; }
      .skin-minimal .braidlog-index-header h1 { font-size: 2.5rem; }
    `;
  }

  return base; // magazine (default)
}

/**
 * The index page has no sidebar, but it shares `main.braidlog-main`, whose magazine layout is
 * `1fr 280px` (docs is `260px 1fr`). The header block, the posts grid and the pagination then
 * filled those two columns, so the post list itself was laid out in the 280px column (QA L1).
 * `braidlog-main-index` pins the index to one content column at every skin.
 */
const BLOG_INDEX_LAYOUT_CSS = `
  .braidlog-main.braidlog-main-index { grid-template-columns: minmax(0, 1fr); max-width: 880px; }
  .skin-docs .braidlog-main.braidlog-main-index { grid-template-columns: minmax(0, 1fr); }
  .braidlog-main-index .braidlog-index-header { grid-column: 1 / -1; }
`;

function getSkinCss(skin: BlogSkin): string {
  if (skin === "quire") return QUIRE_CSS;
  if (skin === "minrock") return MINROCK_CSS;
  if (skin === "sotd") return SOTD_CSS;
  return skinCssOnly(skin) + BLOG_INDEX_LAYOUT_CSS + `
    .braidlog-skin-switch { display: flex; font-size: .875rem; }
    .braidlog-skin-switch a { display: inline-flex; align-items: center; min-height: 40px; padding: 0 .7rem; color: inherit; }
  `;
}
// ---------------------------------------------------------------------------------------------
// Direct publishing (Phase 4 · 9-B)
//
// Two ideas, one route family:
//  · a **publish prompt** an agent (or the person) can edit, with `{{title}}` and `{{body}}`, so the
//    bake is reproducible and a bad edit can be undone with one press;
//  · a **baked article** (`draft_html`) that a scheduled publish flips into place at the minute,
//    with the Markdown render as the fallback when no bake exists.
// ---------------------------------------------------------------------------------------------

/**
 * The prompt the bake starts from.
 *
 * It is a *contract*, not marketing copy: the first line says the answer must be HTML, and the
 * placeholders are the only things substituted. `{{title}}` and `{{body}}` are required; a prompt
 * that drops both would bake the same page for every note, so the route refuses one that has
 * neither.
 */
export const DEFAULT_PUBLISH_PROMPT = [
  "너는 Braidlog 노트 한 건을 블로그 글로 발행하는 편집자다.",
  "아래 노트를 읽고, 발행할 글의 본문 HTML만 출력한다.",
  "",
  "규칙:",
  "- 출력은 본문 조각(article 내부) HTML이다. <html>, <head>, <body>, <script>, <style>, <iframe>은 쓰지 않는다.",
  "- 제목은 이미 페이지가 그리므로 본문에 넣지 않는다. 소제목은 <h2>/<h3>로 시작한다.",
  "- 노트에 없는 사실·수치·인용을 만들지 않는다. 노트의 문장을 근거로만 쓴다.",
  "- 코드블록은 <pre><code>로, 인라인 코드는 <code>로 옮기고 원문 표기는 바꾸지 않는다.",
  "- 링크는 노트에 있는 URL만 <a href>로 남긴다.",
  "- 마크다운 문법(**, ##, |)을 그대로 남기지 않는다. HTML로 옮긴다.",
  "",
  "제목: {{title}}",
  "",
  "노트:",
  "{{body}}",
].join("\n");

/** Substitute the two placeholders. A prompt without either is refused by the route. */
export function buildPublishPrompt(prompt: string, input: { title: string; body: string }): string {
  const template = prompt && prompt.trim() ? prompt : DEFAULT_PUBLISH_PROMPT;
  return template.replace(/\{\{\s*title\s*\}\}/g, input.title).replace(/\{\{\s*body\s*\}\}/g, input.body);
}

/** Does this prompt still carry both placeholders? */
export function promptHasPlaceholders(prompt: string): { title: boolean; body: boolean } {
  return {
    title: /\{\{\s*title\s*\}\}/.test(prompt),
    body: /\{\{\s*body\s*\}\}/.test(prompt),
  };
}

/** The row `blog_settings.publish_prompt` holds, or the default when it was never edited. */
export function resolvePublishPrompt(stored: string | null | undefined): { prompt: string; isDefault: boolean } {
  const prompt = typeof stored === "string" ? stored.trim() : "";
  if (!prompt) return { prompt: DEFAULT_PUBLISH_PROMPT, isDefault: true };
  return { prompt, isDefault: prompt === DEFAULT_PUBLISH_PROMPT };
}

/** A scheduled publish is a note that becomes public at a minute in the future. */
export function scheduleState(row: { scheduled_at?: string | null; schedule_status?: string | null }, now = Date.now()): "none" | "pending" | "due" | "done" | "canceled" {
  const at = row.scheduled_at ? Date.parse(row.scheduled_at) : NaN;
  if (!row.scheduled_at || Number.isNaN(at)) return "none";
  const status = row.schedule_status ?? "pending";
  if (status === "done") return "done";
  if (status === "canceled") return "canceled";
  return at <= now ? "due" : "pending";
}

/**
 * Is this post readable by an anonymous visitor?
 *
 * Scheduled posts stay private until the cron flip approves the draft, even past the due minute.
 */
export function isPostLive(
  row: { status?: string | null; published_at?: string | null; scheduled_at?: string | null; schedule_status?: string | null },
  now = Date.now(),
): boolean {
  if (row.status !== undefined && row.status !== "normal") return false;
  // A canceled schedule is not a publish: without this the post came back at its original
  // scheduled minute (the read rule only looked at the timestamps, not the cancel flag).
  if (row.schedule_status === "canceled" || (row.scheduled_at && row.schedule_status !== "done")) return false;
  const publishedAt = row.published_at ? Date.parse(row.published_at) : NaN;
  if (!Number.isNaN(publishedAt) && publishedAt > now) return false;
  const scheduledAt = row.scheduled_at ? Date.parse(row.scheduled_at) : NaN;
  if (!Number.isNaN(scheduledAt) && scheduledAt > now) return false;
  return true;
}
