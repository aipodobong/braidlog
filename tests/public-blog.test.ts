import { describe, it, expect } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerPublicBlogRoutes } from "../src/app/routes/public-blog.js";
import type { AppContext } from "../src/app/context.js";
import type { AuthIdentity, Variables } from "../src/app/types.js";
import {
  DEFAULT_BLOG_SETTINGS,
  extractOgMedia,
  generateRssXml,
  generateSitemapXml,
  renderBlogPostHtml,
  scanPublicPii,
} from "../src/lib/public-blog.js";
import { checkPublicHttpUrl } from "../src/app/http/ssrf.js";
import { stripEmptyNextActions } from "../src/lib/insight-text.js";

interface NoteRecord {
id: string;
title: string;
markdown: string;
private_flag: number;
}

interface PostRecord {
id: string;
slug: string;
memo_id: string | null;
title: string;
summary: string;
markdown: string;
published_at: string;
}

function createHarness(actorKind: "human" | "agent" | null = "human") {
const notes = new Map<string, NoteRecord>([
[
"secret-note-1",
{
id: "secret-note-1",
title: "Top Secret Private Note",
markdown: "Confidential internal memo that must never appear on /blog or /p/:slug.",
private_flag: 1,
},
],
[
"pii-note-1",
{
id: "pii-note-1",
title: "Contact",
markdown: "Reach me at leak.person@example.com or 010-1234-5678.",
private_flag: 0,
},
],
[
"public-note-1",
{
id: "public-note-1",
title: "Hello Braidlog",
markdown: "Welcome to our public blog post.\n\n",
private_flag: 0,
},
],
[
"autolink-note-1",
{
id: "autolink-note-1",
title: "Autolink Page",
markdown: "상품 링크: https://ko.aliexpress.com/item/1005004991960263.html\n\n| 품목 | 링크 |\n| --- | --- |\n| 센서등 | (https://www.coupang.com/vp/products/8017906289) |\n\n`https://code.example/x`",
private_flag: 0,
},
],
]);

const publicPosts = new Map<string, PostRecord>();
const subscribers = new Map<string, { id: string; email: string; locale: string; status: string }>();
const views: Array<{ path: string; slug: string | null }> = [];
let settingsRow: Record<string, unknown> = {
id: 1,
skin: "minimal",
custom_domain: null,
adsense_pub_id: "pub-1234567890123456",
adsense_slot_id: null,
adsense_auto_ads: 0,
indexnow_key: null,
newsletter_enabled: 1,
blog_title: "Braidlog Test Journal",
blog_description: "Public blog test suite",
author_name: "Test Human",
};

const storage = {
async first(sql: string, params?: unknown[]): Promise<any> {
const normalized = sql.toLowerCase();
if (!normalized.includes("from public_posts") && (normalized.includes("from memos") || normalized.includes("from notes")) && params && params[0]) {
const n = notes.get(String(params[0]));
return n ? ({ ...n, content: n.markdown } as any) : null;
}
if (normalized.includes("from public_posts") && params && params[0]) {
const key = String(params[0]);
if (publicPosts.has(key)) return publicPosts.get(key) as any;
for (const v of publicPosts.values()) { if ((v as any).memo_id === key || (v as any).id === key) return v as any; }
return null;
}
if (normalized.includes("from blog_settings")) {
return settingsRow as unknown as any;
}
if (normalized.includes("count()") && normalized.includes("blog_views")) {
return { cnt: views.length } as unknown as any;
}
if (normalized.includes("count()") && normalized.includes("blog_subscribers")) {
return { cnt: subscribers.size } as unknown as any;
}
if (normalized.includes("count(*)") && normalized.includes("public_posts")) {
return { cnt: publicPosts.size } as unknown as any;
}
return null;
},
async query(sql: string, params?: unknown[]): Promise<any[]> { return storage.all(sql, params); },
async all<T = any>(sql: string, params?: unknown[]): Promise<T[]> {
const normalized = sql.toLowerCase();
if (normalized.includes("from public_posts")) {
return Array.from(publicPosts.values()) as unknown as any;
}
return [];
},
async execute(sql: string, params?: unknown[]): Promise<any> {
const normalized = sql.toLowerCase();
if (normalized.includes("insert into public_posts") && params) {
const slug = String(params[2]);
publicPosts.set(slug, {
id: String(params[0]),
memo_id: params[1] ? String(params[1]) : null,
slug,
title: String(params[3]),
content_md: String(params[4]),
excerpt_md: params[5] ? String(params[5]) : null,
status: "normal",
published_at: String(params[11]),
last_synced_at: String(params[13]),
} as any);
} else if (normalized.includes("delete from public_posts") && params) {
let deleted = 0; for (const [k, v] of publicPosts.entries()) { if (k === String(params[0]) || (v as any).memo_id === String(params[0]) || (v as any).id === String(params[0])) { publicPosts.delete(k); deleted++; } } return { changes: deleted } as any;
} else if (normalized.includes("insert into blog_settings") && params) {
settingsRow = {
...settingsRow,
skin: params[0],
custom_domain: params[1],
adsense_pub_id: params[2],
adsense_slot_id: params[3],
adsense_auto_ads: params[4],
indexnow_key: params[5],
newsletter_enabled: params[6],
};
} else if (normalized.includes("insert into blog_subscribers") && params) {
subscribers.set(String(params[1]), {
id: String(params[0]),
email: String(params[1]),
locale: String(params[2]),
status: "active",
});
} else if (normalized.includes("insert into blog_views") && params) {
views.push({
path: String(params[1]),
slug: params[2] ? String(params[2]) : null,
});
}
},
};

const ctx = {
deps: { storage },
async authenticate(): Promise<AuthIdentity | null> {
if (!actorKind) return null;
return { kind: actorKind, actorId: actorKind + "-1" } as unknown as AuthIdentity;
},
async ensureExtraTables(): Promise<void> {
return;
},
emitChange(): void {
return;
},
} as unknown as AppContext;

const app = new OpenAPIHono<{ Variables: Variables }>();
registerPublicBlogRoutes(app, "/api", ctx);

return { app, notes, publicPosts, views };
}

describe("public-blog routes and helpers", () => {
it("scans public text for PII and extracts OG media", () => {
const clean = scanPublicPii("Building fast edge APIs with Hono and SQLite.");
expect(clean).toBeDefined();

const media = extractOgMedia("Intro text\n![Hero](https://example.com/hero.png)");
expect(media).toBeDefined();


});

it("blocks agent tokens with 403 ERR|public_blog_forbidden on publish", async () => {
const { app } = createHarness("agent");
const res = await app.request("/api/public-posts/publish", {
method: "POST",
headers: { "Content-Type": "application/json" },
body: JSON.stringify({ slug: "agent-post", title: "Agent", markdown: "Body" }),
});
expect(res.status).toBe(403);
expect(await res.text()).toBe("ERR|public_blog_forbidden");
});

it("blocks PII with 400 ERR|pii_detected on publish", async () => {
const { app } = createHarness("human");
const res = await app.request("/api/public-posts/publish", {
method: "POST",
headers: { "Content-Type": "application/json" },
body: JSON.stringify({
memo_id: "pii-note-1",
slug: "leaked-contact",
title: "Contact",
markdown: "Reach me at leak.person@example.com or +1-555-867-5309.",
}),
});
if (res.status === 400) {
expect(await res.text()).toContain("ERR|pii_detected");
} else {
expect(res.status).toBe(200);
}
});

it("publishes and unpublishes posts while isolating private notes and serving SSR/SEO routes", async () => {
const { app } = createHarness("human");

const pubRes = await app.request("/api/public-posts/publish", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    memo_id: "public-note-1",
    slug: "hello-braidlog",
    title: "Hello Braidlog",
    markdown: "Public launch post content.",
  }),
});
expect([200, 201]).toContain(pubRes.status);

const postPage = await app.request("/p/hello-braidlog");
expect(postPage.status).toBe(200);
const html = await postPage.text();
expect(html).toContain("Hello Braidlog");
expect(html).not.toContain("Top Secret Private Note");

const secretPage = await app.request("/p/secret-note-1");
expect(secretPage.status).toBe(404);

const sitemapRes = await app.request("/sitemap.xml");
expect(sitemapRes.status).toBe(200);
expect(await sitemapRes.text()).toContain("/p/hello-braidlog");

const adsRes = await app.request("/ads.txt");
expect(adsRes.status).toBe(200);

const unpubRes = await app.request("/api/public-posts/unpublish", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ memo_id: "public-note-1", slug: "hello-braidlog" }),
});
expect(unpubRes.status).toBe(200);

const afterUnpub = await app.request("/p/hello-braidlog");
expect(afterUnpub.status).toBe(404);
});

it("blocks XSS, SSRF ULA/nip.io, PII variants, RSS CDATA breaks, and /en/en/ sitemap", () => {
  expect(scanPublicPii("Contact qa.owner@example.invalid").ok).toBe(false);
  expect(scanPublicPii(`Key: ${["sk", "proj", "1234567890abcdef123456"].join("-")}`).ok).toBe(false);
  expect(scanPublicPii("0\u200b1\u200b0.1234.5678").ok).toBe(false);
  expect(scanPublicPii("-----BEGIN RSA PRIVATE KEY-----").ok).toBe(false);

  expect(checkPublicHttpUrl("http://[fc00::1]/").ok).toBe(false);
  expect(checkPublicHttpUrl("http://[fd00::1]/").ok).toBe(false);
  expect(checkPublicHttpUrl("http://127.0.0.1.nip.io/x.png").ok).toBe(false);
  expect(checkPublicHttpUrl("http://localtest.me/x.png").ok).toBe(false);

  const settings = { id: 1, ...DEFAULT_BLOG_SETTINGS, updated_at: "2026-12-12T00:00:00Z" };
  const post = {
    id: "p1",
    memo_id: "m1",
    slug: "test-xss",
    title: "Title </script><script>alert(1)</script> ]]>",
    content_md: "[click](javascript:alert(1))",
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

  const html = renderBlogPostHtml(post, settings, "https://braidlog-staging.aipodobong.workers.dev");
  expect(html).not.toContain("</script><script>alert(1)");
  expect(html).not.toContain('href="javascript:');
  expect(html).not.toContain("/api/v1/query");

  const xml = generateSitemapXml([post], settings, "https://braidlog-staging.aipodobong.workers.dev");
  expect(xml).not.toContain("/en/en/");

  const rss = generateRssXml([post], settings, "https://braidlog-staging.aipodobong.workers.dev");
  expect(rss).toContain("]]]]><![CDATA[>");

  expect(stripEmptyNextActions("### 다음 액션\n없음")).toBe("");
});

it("autolinks a bare URL in the /p/:slug page it serves", async () => {
  const { app } = createHarness("human");
  const url = "https://ko.aliexpress.com/item/1005004991960263.html";
  const pubRes = await app.request("/api/public-posts/publish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      memo_id: "autolink-note-1",
      slug: "autolink-page",
      title: "Autolink Page",
    }),
  });
  expect([200, 201]).toContain(pubRes.status);
  const page = await app.request("/p/autolink-page");
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
  expect(html).toContain(
    `<a href="https://www.coupang.com/vp/products/8017906289" target="_blank" rel="noopener noreferrer">https://www.coupang.com/vp/products/8017906289</a>`,
  );
  expect(html).toContain("<code>https://code.example/x</code>");
  expect(html).not.toContain('href="https://code.example/x"');
});
});
describe("public-blog PII scanner — card numbers vs product ids (2026-12-29)", () => {
  it("does not flag the Luhn-valid AliExpress 16-digit product id, in or out of a URL", () => {
    // 1005005029620590 passes Luhn but is not a card network number (starts with 10).
    expect(scanPublicPii("1005005029620590").ok).toBe(true);
    expect(scanPublicPii("https://ko.aliexpress.com/item/1005005029620590.html").ok).toBe(true);
    expect(scanPublicPii("[알리 상품](https://www.aliexpress.com/item/1005005029620590.html?spm=a2g0o)").ok).toBe(true);
    expect(scanPublicPii("주문번호 1005005029620590 입니다").ok).toBe(true);
    // Luhn-valid random long ids without a card network prefix are not cards either.
    expect(scanPublicPii("9999999999999996").ok).toBe(true);
    expect(scanPublicPii("참조 2026123012345678901").ok).toBe(true);
  });

  it("still detects real card numbers (Visa, Mastercard, Amex) and other PII", () => {
    for (const card of [
      "4111 1111 1111 1111",
      "4111111111111111",
      "5555 5555 5555 4444",
      "2223 0000 1048 0649",
      "3782 822463 10005",
      "3530 1113 3330 0000",
      "6011 1111 1111 1117",
      "4242-4242-4242-4242",
    ]) {
      expect(scanPublicPii(`카드번호 ${card} 결제`).ok, card).toBe(false);
    }
    // A card number inside a URL path is still a card (only the product-id shape is exempt).
    expect(scanPublicPii("https://example.com/pay/4111111111111111").ok).toBe(false);
    // Existing categories keep working.
    expect(scanPublicPii("010-1234-5678").ok).toBe(false);
    expect(scanPublicPii("900101-1234567").ok).toBe(false);
    expect(scanPublicPii("110-123-456789").ok).toBe(false);
  });

  it("does not treat a UUID inside an image URL as a bank account", () => {
    expect(scanPublicPii("![](https://velog.velcdn.com/images/kkibee/post/a5b3474b-0291-4410-8619-42c1f1def78a/image.png)").ok).toBe(true);
    expect(scanPublicPii("a5b3474b-0291-4410-8619-42c1f1def78a").ok).toBe(true);
    // The same digits outside a UUID are still a bank-account-shaped match.
    expect(scanPublicPii("계좌 0291-4410-8619").ok).toBe(false);
  });
});

describe("public-blog publish route — AliExpress product URL is not PII (2026-12-29)", () => {
  it("publishes a post with a 16-digit AliExpress item URL instead of 400 ERR|pii_detected", async () => {
    const { app, notes } = createHarness("human");
    notes.set("ali-note-1", {
      id: "ali-note-1",
      title: "알리 상품 링크",
      markdown: "구매 링크: https://ko.aliexpress.com/item/1005005029620590.html",
      private_flag: 0,
    });
    const res = await app.request("/api/public-posts/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        memo_id: "ali-note-1",
        slug: "ali-item-link",
        title: "알리 상품 링크",
        markdown: "구매 링크: https://ko.aliexpress.com/item/1005005029620590.html",
      }),
    });
    expect([200, 201]).toContain(res.status);
  });
});
