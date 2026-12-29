/**
 * Phase 4 · batch 9-B — direct publishing, export/import parity, Web Push and the MCP expansion.
 *
 * The three parts that could silently be wrong are all asserted against behaviour rather than
 * shape: a scheduled post really goes live through the flip, a baked article really replaces the
 * Markdown on the served page, and a push payload really decrypts back to the JSON that was sent
 * (the receiver side of RFC 8291 is implemented here on purpose — a self-consistent encryptor
 * that no receiver can read would still pass every other test in this file).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createBraidlogApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { DEFAULT_PUBLISH_PROMPT, buildPublishPrompt, isPostLive, promptHasPlaceholders } from "../src/lib/public-blog.js";
import { extractArticleHtml, isSafeUrl, sanitizeAuthorHtml } from "../src/lib/html-sanitize.js";
import { flipDuePosts } from "../src/lib/publish-schedule.js";
import { b64urlToBytes, bytesToB64url, encryptPushPayload, vapidToken } from "../src/lib/web-push.js";
import { MAX_IMPORT_FILES, MAX_IMPORT_FILE_BYTES, attachmentKeysIn } from "../src/app/routes/transfer.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

// `@cloudflare/workers-types` narrows `exportKey` past what the runtime accepts; the tests are
// checked by the same program, so the two calls go through one small typed helper.
const exportRawKey = (key: CryptoKey) =>
  (crypto.subtle.exportKey as unknown as (format: string, key: CryptoKey) => Promise<ArrayBuffer>)("raw", key);
const exportJwkKey = (key: CryptoKey) =>
  (crypto.subtle.exportKey as unknown as (format: string, key: CryptoKey) => Promise<JsonWebKey>)("jwk", key);

const H_ADMIN = { Authorization: "Bearer tok-admin", "Content-Type": "application/json" };
const H_WRITE = { Authorization: "Bearer tok-write", "Content-Type": "application/json" };
const H_READ = { Authorization: "Bearer tok-read" };

function setup(options: { webPush?: boolean; aiHtml?: string } = {}) {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createBraidlogApp({
    storage,
    ai: options.aiHtml ? { expandQuery: async () => [], summarize: async () => ({ model: "test", summary: options.aiHtml! }) } : undefined,
    webPush: options.webPush
      ? { publicKey: "unused-in-this-suite", privateKey: "unused", subject: "mailto:test@example.com" }
      : undefined,
    bootstrapTokens: {
      "tok-admin": { agentId: "owner-admin", role: "admin" },
      "tok-write": { agentId: "rina-main", role: "write" },
      "tok-read": { agentId: "muse", role: "read" },
      "tok-human": { agentId: "podobong", role: "admin" },
    },
  });
  return { app, storage };
}

/** Sign in as a person: the blog write routes are human-only (`requireHuman`). */
async function signIn(app: ReturnType<typeof setup>["app"]) {
  const created = await app.request("/api/v1/auth/users", {
    method: "POST",
    headers: H_ADMIN,
    body: JSON.stringify({ username: "podobong", password: "correct-horse-battery", agent_id: "podobong" }),
  });
  expect([200, 201]).toContain(created.status);
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "podobong", password: "correct-horse-battery" }),
  });
  expect(login.status).toBe(200);
  const body = (await login.json()) as { token?: string };
  expect(body.token).toBeTruthy();
  return { Authorization: `Bearer ${body.token}`, "Content-Type": "application/json" };
}

async function seedNote(app: ReturnType<typeof setup>["app"], title: string, body = "본문") {
  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers: { Authorization: "Bearer tok-write", "Content-Type": "text/plain" },
    body: `# ${title}\n\n${body}`,
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string };
}

async function publish(app: ReturnType<typeof setup>["app"], human: Record<string, string>, memoId: string, extra: Record<string, unknown> = {}) {
  const res = await app.request("/api/v1/public-posts/publish", {
    method: "POST",
    headers: human,
    body: JSON.stringify({ memo_id: memoId, ...extra }),
  });
  return { status: res.status, body: (await res.json()) as { id: string; slug: string; error?: string; baked_removed?: number | null } };
}

describe("9-B · the editable publish prompt", () => {
  it("ships a default with both placeholders and refuses one without them", async () => {
    const prompt = DEFAULT_PUBLISH_PROMPT;
    expect(promptHasPlaceholders(prompt)).toEqual({ title: true, body: true });
    const filled = buildPublishPrompt(prompt, { title: "제목 A", body: "본문 B" });
    expect(filled).toContain("제목 A");
    expect(filled).toContain("본문 B");
    expect(filled).not.toContain("{{title}}");

    const { app } = setup();
    const human = await signIn(app);
    const res = await app.request("/api/v1/blog/publish-prompt", {
      method: "PUT",
      headers: human,
      body: JSON.stringify({ prompt: "이 프롬프트에는 자리표시자가 없습니다".repeat(3) }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("ERR|prompt_missing_placeholder");
  });

  it("saves, reads back and resets to the default", async () => {
    const { app } = setup();
    const human = await signIn(app);
    const saved = "{{title}} 를 블로그 글로:\n{{body}}".repeat(2);
    const put = await app.request("/api/v1/blog/publish-prompt", { method: "PUT", headers: human, body: JSON.stringify({ prompt: saved }) });
    expect(put.status).toBe(200);
    const read = (await (await app.request("/api/v1/blog/publish-prompt", { headers: human })).json()) as {
      prompt: string;
      is_default: boolean;
    };
    expect(read.prompt).toBe(saved);
    expect(read.is_default).toBe(false);
    const reset = (await (await app.request("/api/v1/blog/publish-prompt/reset", { method: "POST", headers: human })).json()) as {
      prompt: string;
      is_default: boolean;
    };
    expect(reset.is_default).toBe(true);
    expect(reset.prompt).toBe(DEFAULT_PUBLISH_PROMPT);
  });
});

describe("9-B · author HTML is sanitised, not trusted", () => {
  it("drops scripts, event handlers and javascript: URLs", () => {
    const dirty = [
      '<p onclick="steal()">hello</p>',
      "<script>alert(1)</script>",
      '<a href="javascript:alert(1)">x</a>',
      '<img src="https://ok.example/a.png" onerror="boom()">',
      "<style>body{display:none}</style>",
      '<iframe src="https://evil.example"></iframe>',
    ].join("");
    const clean = sanitizeAuthorHtml(dirty);
    expect(clean.html).not.toContain("<script");
    expect(clean.html).not.toContain("onclick");
    expect(clean.html).not.toContain("onerror");
    expect(clean.html).not.toContain("javascript:");
    expect(clean.html).not.toContain("<iframe");
    expect(clean.html).not.toContain("<style");
    expect(clean.html).toContain("hello");
    expect(clean.html).toContain('src="https://ok.example/a.png"');
    expect(clean.removed).toBeGreaterThan(3);
  });

  it("keeps the markup a post actually needs and forces rel on links", () => {
    const html = sanitizeAuthorHtml(
      '<h2>소제목</h2><p>본문 <strong>굵게</strong> <code>code</code></p><ul><li>하나</li></ul>' +
        '<table><tr><td>1</td></tr></table><a href="https://example.com" target="_self">링크</a>',
    ).html;
    for (const fragment of ["<h2>", "<strong>", "<code>", "<li>", "<td>", "<table>"]) expect(html).toContain(fragment);
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
  });

  it("recognises the URLs a post may link to", () => {
    expect(isSafeUrl("https://example.com")).toBe(true);
    expect(isSafeUrl("/relative/path")).toBe(true);
    expect(isSafeUrl("#section")).toBe(true);
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeUrl("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
    expect(isSafeUrl("data:image/png;base64,iVBORw0KGgo=", { allowData: true })).toBe(true);
  });

  it("takes the body out of a full document", () => {
    expect(extractArticleHtml("<html><body><p>본문</p></body></html>")).toBe("<p>본문</p>");
    expect(extractArticleHtml("<p>조각</p>")).toBe("<p>조각</p>");
  });
});

describe("9-B · bake, preview and the scheduled flip", () => {
  it("publishes with a bake that becomes the served page", async () => {
    const { app } = setup();
    const human = await signIn(app);
    const note = await seedNote(app, "베이크 글", "마크다운 본문입니다.");
    const published = await publish(app, human, note.id, { html: "<h2>구운 본문</h2><script>alert(1)</script>" });
    expect(published.status).toBe(201);
    expect(published.body.baked_removed).toBeGreaterThan(0);

    const page = await app.request(`/p/${published.body.slug}`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("구운 본문");
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("falls back to the Markdown (GFM) when no bake exists", async () => {
    const { app } = setup();
    const human = await signIn(app);
    const note = await seedNote(app, "폴백 글", "폴백 본문 **강조**입니다.");
    const published = await publish(app, human, note.id);
    expect(published.status).toBe(201);
    const html = await (await app.request(`/p/${published.body.slug}`)).text();
    expect(html).toContain("<strong>강조</strong>");
  });

  it("bakes a live post on demand and previews it before it is served", async () => {
    const { app } = setup();
    const human = await signIn(app);
    const note = await seedNote(app, "재생성 글", "원래 본문");
    const published = await publish(app, human, note.id);
    expect(published.status).toBe(201);

    const bake = await app.request(`/api/v1/public-posts/${published.body.id}/bake`, {
      method: "POST",
      headers: human,
      body: JSON.stringify({}),
    });
    expect(bake.status).toBe(200);
    const baked = (await bake.json()) as { source: string; removed: number };
    expect(baked.source).toBe("gfm");
    expect(baked.removed).toBe(0);

    const preview = await app.request(`/api/v1/public-posts/${published.body.id}/preview`, { headers: human });
    expect(preview.status).toBe(200);
    expect(preview.headers.get("cache-control")).toBe("no-store");
    expect(await preview.text()).toContain("원래 본문");
  });

  it("stores an author's bake, sanitised, and reports what it removed", async () => {
    const { app } = setup();
    const human = await signIn(app);
    const note = await seedNote(app, "저자 베이크", "본문");
    const published = await publish(app, human, note.id);
    const res = await app.request(`/api/v1/public-posts/${published.body.id}/draft-html`, {
      method: "PUT",
      headers: human,
      body: JSON.stringify({ html: "```html\n<h2>직접 쓴 HTML</h2><p onclick=\"x()\">본문</p>\n```" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { removed: number; live: boolean };
    expect(body.live).toBe(true);
    expect(body.removed).toBeGreaterThan(0);
    const html = await (await app.request(`/p/${published.body.slug}`)).text();
    expect(html).toContain("직접 쓴 HTML");
    expect(html).not.toContain("onclick");
  });

  it("keeps a scheduled post invisible until the minute, then flips it live", async () => {
    const { app, storage } = setup();
    const human = await signIn(app);
    const note = await seedNote(app, "예약 글", "예약 본문");
    const published = await publish(app, human, note.id, { html: "<h2>예약 베이크</h2>" });
    expect(published.status).toBe(201);

    // A schedule in the past is a publish, and is refused as a schedule.
    const tooSoon = await app.request(`/api/v1/public-posts/${published.body.id}/schedule`, {
      method: "POST",
      headers: human,
      body: JSON.stringify({ at: new Date(Date.now() - 60_000).toISOString() }),
    });
    expect(tooSoon.status).toBe(400);

    const at = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const scheduled = await app.request(`/api/v1/public-posts/${published.body.id}/schedule`, {
      method: "POST",
      headers: human,
      body: JSON.stringify({ at }),
    });
    expect(scheduled.status).toBe(200);
    expect(isPostLive({ status: "normal", published_at: new Date().toISOString(), scheduled_at: at })).toBe(false);
    // The public page is a 404 while the minute has not arrived.
    expect((await app.request(`/p/${published.body.slug}`)).status).toBe(404);

    // Move the clock: the row is due now, and the flip makes it live with its bake.
    await storage.execute("UPDATE public_posts SET scheduled_at = ? WHERE id = ?", [
      new Date(Date.now() - 1000).toISOString(),
      published.body.id,
    ]);
    const runDue = await app.request("/api/v1/public-posts/run-due", { method: "POST", headers: human });
    expect(runDue.status).toBe(200);
    const flipped = (await runDue.json()) as { flipped: number; fallback: number };
    expect(flipped.flipped).toBe(1);
    expect(flipped.fallback).toBe(0);

    const page = await app.request(`/p/${published.body.slug}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("예약 베이크");
    const row = await storage.first<{ schedule_status: string; published_html: string | null }>(
      "SELECT schedule_status, published_html FROM public_posts WHERE id = ?",
      [published.body.id],
    );
    expect(row?.schedule_status).toBe("done");
    expect(row?.published_html).toContain("예약 베이크");
  });

  it("flips a due post with no bake to the Markdown fallback instead of a blank page", async () => {
    const { app, storage } = setup();
    const human = await signIn(app);
    const note = await seedNote(app, "베이크 없음", "그대로 보이는 본문");
    const published = await publish(app, human, note.id);
    await storage.execute("UPDATE public_posts SET scheduled_at = ?, schedule_status = 'pending', draft_html = NULL WHERE id = ?", [
      new Date(Date.now() - 1000).toISOString(),
      published.body.id,
    ]);
    const result = await flipDuePosts(storage);
    expect(result.flipped).toBe(1);
    expect(result.fallback).toBe(1);
    const html = await (await app.request(`/p/${published.body.slug}`)).text();
    expect(html).toContain("그대로 보이는 본문");
  });

  it("cancels a schedule so it never goes live", async () => {
    const { app, storage } = setup();
    const human = await signIn(app);
    const note = await seedNote(app, "취소 글", "본문");
    const published = await publish(app, human, note.id);
    const at = new Date(Date.now() + 3600_000).toISOString();
    await app.request(`/api/v1/public-posts/${published.body.id}/schedule`, { method: "POST", headers: human, body: JSON.stringify({ at }) });
    const cancel = await app.request(`/api/v1/public-posts/${published.body.id}/schedule`, { method: "DELETE", headers: human });
    expect(cancel.status).toBe(200);
    await storage.execute("UPDATE public_posts SET scheduled_at = ? WHERE id = ?", [new Date(Date.now() - 1000).toISOString(), published.body.id]);
    const result = await flipDuePosts(storage);
    expect(result.flipped).toBe(0);
    // X-01 (2026-12-29): a canceled schedule must not become public after its minute passes.
    const row = await storage.first<{ schedule_status: string; published_at: string; scheduled_at: string }>(
      "SELECT schedule_status, published_at, scheduled_at FROM public_posts WHERE id = ?",
      [published.body.id],
    );
    expect(row?.schedule_status).toBe("canceled");
    expect(
      isPostLive({ status: "normal", published_at: row?.published_at, scheduled_at: row?.scheduled_at, schedule_status: "canceled" }),
    ).toBe(false);
    expect((await app.request(`/p/${published.body.slug}`)).status).toBe(404);
    expect((await app.request(`/p/${published.body.slug}.md`)).status).toBe(404);
    expect((await app.request("/sitemap.xml")).status).toBe(200);
    expect(await (await app.request("/sitemap.xml")).text()).not.toContain(`/p/${published.body.slug}`);
    // Scheduling again revives it: pending + a due minute flips it live for real.
    const again = await app.request(`/api/v1/public-posts/${published.body.id}/schedule`, {
      method: "POST",
      headers: human,
      body: JSON.stringify({ at: new Date(Date.now() + 3600_000).toISOString() }),
    });
    expect(again.status).toBe(200);
    await storage.execute("UPDATE public_posts SET scheduled_at = ? WHERE id = ?", [new Date(Date.now() - 1000).toISOString(), published.body.id]);
    const flipped = await flipDuePosts(storage);
    expect(flipped.flipped).toBe(1);
    expect((await app.request(`/p/${published.body.slug}`)).status).toBe(200);
  });
});

describe("9-B · export / import parity", () => {
  it("streams a complete JSON export with counts that match the workspace", async () => {
    const { app } = setup();
    const first = await seedNote(app, "내보내기 1", "본문 하나");
    await seedNote(app, "내보내기 2", "본문 둘");
    await app.request(`/api/v1/pages/${first.id}/comments`, {
      method: "POST",
      headers: H_WRITE,
      body: JSON.stringify({ content: "댓글 하나" }),
    });

    const res = await app.request("/api/v1/export", { headers: H_ADMIN });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = (await res.json()) as {
      format: string;
      version: number;
      notes: Array<{ id: string; content: string }>;
      comments: Array<{ content: string }>;
      edges: unknown[];
      counts: { notes: number; comments: number };
    };
    expect(body.format).toBe("braidlog");
    expect(body.version).toBe(2);
    expect(body.counts.notes).toBe(2);
    expect(body.notes.length).toBe(2);
    expect(body.counts.comments).toBe(body.comments.length);
    expect(body.comments.some((row) => row.content === "댓글 하나")).toBe(true);
  });

  it("verifies what a restore would depend on", async () => {
    const { app, storage } = setup();
    await seedNote(app, "검증 1", "본문");
    const verify = await app.request("/api/v1/export/verify", { method: "POST", headers: H_ADMIN });
    expect(verify.status).toBe(200);
    const body = (await verify.json()) as {
      ok: boolean;
      clean: boolean;
      warnings: Array<{ name: string }>;
      checks: Array<{ name: string; ok: boolean; blocking: boolean }>;
    };
    expect(body.ok).toBe(true);
    expect(body.clean).toBe(true);
    expect(body.warnings).toEqual([]);
    // Only `notes_present` and `export_shape` can block a restore; drift is reported, not fatal.
    expect(body.checks.filter((check) => check.blocking).map((check) => check.name).sort()).toEqual([
      "export_shape",
      "notes_present",
    ]);

    // A comment pointing at a note that is not there must be caught, not averaged away.
    await storage.execute(
      "INSERT INTO comments (id, memo_id, content, author, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["orphan-1", "missing-note", "고아 댓글", "muse", new Date().toISOString(), new Date().toISOString()],
    );
    const again = (await (await app.request("/api/v1/export/verify", { method: "POST", headers: H_ADMIN })).json()) as {
      ok: boolean;
      clean: boolean;
      warnings: Array<{ name: string; detail: string }>;
      checks: Array<{ name: string; ok: boolean }>;
    };
    // The orphan does not block a restore, but it must not be silent either.
    expect(again.ok).toBe(true);
    expect(again.clean).toBe(false);
    expect(again.warnings.some((warning) => warning.name === "comments_reference_notes")).toBe(true);
    expect(again.checks.find((check) => check.name === "comments_reference_notes")?.ok).toBe(false);
  });

  it("accepts more files than the old 200 ceiling, and gzip", async () => {
    const { app } = setup();
    expect(MAX_IMPORT_FILES).toBeGreaterThan(200);
    const files = Array.from({ length: 260 }, (_, index) => ({
      path: `bulk/note-${index}.md`,
      content: `# 벌크 ${index}\n\n본문 ${index}`,
    }));
    const payload = JSON.stringify({ files });
    const res = await app.request("/api/v1/import", {
      method: "POST",
      headers: { Authorization: "Bearer tok-admin", "Content-Type": "application/json" },
      body: payload,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { imported: number };
    expect(body.imported).toBe(260);

    // A single note larger than the old 512 KB per-file ceiling (a long research note) is also
    // accepted now: the old limit was the export's own note size, not the reader's.
    const big = await app.request("/api/v1/import", {
      method: "POST",
      headers: { Authorization: "Bearer tok-admin", "Content-Type": "application/json" },
      body: JSON.stringify({ files: [{ path: "big/one.md", content: `# 큰 노트\n\n${"가".repeat(600_000)}` }] }),
    });
    expect(big.status).toBe(200);
    expect(((await big.json()) as { imported: number }).imported).toBe(1);

    // The same workspace as gzip: a 48 MiB export has to travel compressed to be practical.
    const gz = await new Response(
      new Blob([JSON.stringify({ files: [{ path: "gz/one.md", content: "# 지프\n\n압축 본문" }] })]).stream().pipeThrough(
        new CompressionStream("gzip"),
      ),
    ).arrayBuffer();
    const gzipRes = await app.request("/api/v1/import", {
      method: "POST",
      headers: { Authorization: "Bearer tok-admin", "Content-Type": "application/json", "Content-Encoding": "gzip" },
      body: gz,
    });
    expect(gzipRes.status).toBe(200);
    const gzipBody = (await gzipRes.json()) as { imported: number };
    expect(gzipBody.imported).toBe(1);
  });

  it("refuses an encoding it cannot read instead of guessing", async () => {
    const { app } = setup();
    const res = await app.request("/api/v1/import", {
      method: "POST",
      headers: { Authorization: "Bearer tok-admin", "Content-Type": "application/json", "Content-Encoding": "br" },
      body: JSON.stringify({ files: [] }),
    });
    expect(res.status).toBe(415);
  });

  it("lifts the per-file ceiling to 4 MiB and finds the attachments a note points at", () => {
    expect(MAX_IMPORT_FILE_BYTES).toBe(4 * 1024 * 1024);
    expect(attachmentKeysIn("사진 ![a](/api/v1/files/abc-1.png) 그리고 /api/files/def-2.pdf")).toEqual([
      "abc-1.png",
      "def-2.pdf",
    ]);
  });
});

describe("9-B · Web Push (VAPID + RFC 8291)", () => {
  async function vapidKeys() {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const pub = new Uint8Array(await exportRawKey(pair.publicKey));
    const jwk = await exportJwkKey(pair.privateKey);
    return { publicKey: bytesToB64url(pub), privateKey: String(jwk.d), subject: "mailto:test@example.com", verifyKey: pair.publicKey };
  }

  it("signs an ES256 VAPID token that verifies against its own public key", async () => {
    const keys = await vapidKeys();
    const token = await vapidToken(keys, "https://push.example.com/send/abc");
    const [header, claims, signature] = token.split(".");
    expect(JSON.parse(new TextDecoder().decode(b64urlToBytes(header)))).toEqual({ typ: "JWT", alg: "ES256" });
    const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(claims))) as { aud: string; exp: number; sub: string };
    expect(payload.aud).toBe("https://push.example.com");
    expect(payload.sub).toBe("mailto:test@example.com");
    expect(payload.exp).toBeGreaterThan(Date.now() / 1000);

    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      keys.verifyKey,
      b64urlToBytes(signature),
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(valid).toBe(true);
  });

  it("encrypts a payload that the receiver can decrypt with the subscription's keys", async () => {
    // The browser side of RFC 8291: a P-256 key pair and a 16-byte auth secret.
    const ua = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
    const uaPublic = new Uint8Array(await exportRawKey(ua.publicKey));
    const authSecret = crypto.getRandomValues(new Uint8Array(16));
    const message = { title: "에이전트 · 새 글", body: "본문 미리보기", url: "/?note=abc" };
    const body = await encryptPushPayload(new TextEncoder().encode(JSON.stringify(message)), {
      p256dh: bytesToB64url(uaPublic),
      auth: bytesToB64url(authSecret),
    });

    // Header: salt(16) || rs(4) || idlen(1) || keyid(as_public 65).
    const salt = body.slice(0, 16);
    const rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
    const idlen = body[20];
    expect(rs).toBe(4096);
    expect(idlen).toBe(65);
    const asPublic = body.slice(21, 21 + idlen);
    const ciphertext = body.slice(21 + idlen);

    const asKey = await crypto.subtle.importKey("raw", asPublic as unknown as ArrayBuffer, { name: "ECDH", namedCurve: "P-256" } as never, false, []);
    const shared = new Uint8Array(
      await crypto.subtle.deriveBits({ name: "ECDH", public: asKey } as never, ua.privateKey, 256),
    );
    const ikm = new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: authSecret,
          info: new Uint8Array([...new TextEncoder().encode("WebPush: info\u0000"), ...uaPublic, ...asPublic]),
        },
        await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]),
        256,
      ),
    );
    const ikmKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
    const cek = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt, info: new TextEncoder().encode("Content-Encoding: aes128gcm\u0000") },
        ikmKey,
        128,
      ),
    );
    const nonce = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt, info: new TextEncoder().encode("Content-Encoding: nonce\u0000") },
        ikmKey,
        96,
      ),
    );
    const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["decrypt"]);
    const plain = new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, ciphertext as unknown as ArrayBuffer),
    );
    // The last byte is the 0x02 record delimiter.
    expect(plain[plain.length - 1]).toBe(2);
    const text = new TextDecoder().decode(plain.slice(0, plain.length - 1));
    expect(JSON.parse(text)).toEqual(message);
  });

  it("is off — and says so — when the deployment has no VAPID keys", async () => {
    const { app } = setup();
    const human = await signIn(app);
    const key = (await (await app.request("/api/v1/push/key", { headers: human })).json()) as {
      configured: boolean;
      public_key: string | null;
    };
    expect(key.configured).toBe(false);
    expect(key.public_key).toBeNull();
    const subscribe = await app.request("/api/v1/push/subscribe", {
      method: "POST",
      headers: human,
      body: JSON.stringify({ endpoint: "https://push.example.com/abc", keys: { p256dh: "a".repeat(87), auth: "b".repeat(22) } }),
    });
    expect(subscribe.status).toBe(503);
    const body = (await subscribe.json()) as { error: string };
    expect(body.error).toBe("ERR|push_not_configured");
  });

  it("stores a subscription with its filter and scopes it to its owner", async () => {
    const { app, storage } = setup({ webPush: true });
    const human = await signIn(app);
    const p256dh = bytesToB64url(new Uint8Array(65).fill(4));
    const auth = bytesToB64url(new Uint8Array(16).fill(7));
    const subscribe = await app.request("/api/v1/push/subscribe", {
      method: "POST",
      headers: human,
      body: JSON.stringify({ endpoint: "https://push.example.com/device-1", keys: { p256dh, auth }, filter: "agents" }),
    });
    expect(subscribe.status).toBe(201);

    const settings = (await (await app.request("/api/v1/push/settings", { headers: human })).json()) as {
      configured: boolean;
      public_key: string | null;
      subscriptions: Array<{ filter: string; enabled: boolean; endpoint_hash: string }>;
    };
    expect(settings.configured).toBe(true);
    expect(settings.public_key).toBe("unused-in-this-suite");
    expect(settings.subscriptions.length).toBe(1);
    expect(settings.subscriptions[0].filter).toBe("agents");
    // The endpoint itself never travels back.
    expect(JSON.stringify(settings)).not.toContain("push.example.com");

    const badFilter = await app.request("/api/v1/push/settings", {
      method: "PUT",
      headers: human,
      body: JSON.stringify({ filter: "everything" }),
    });
    expect(badFilter.status).toBe(400);

    const update = await app.request("/api/v1/push/settings", { method: "PUT", headers: human, body: JSON.stringify({ filter: "comments" }) });
    expect(update.status).toBe(200);
    const after = (await update.json()) as { subscriptions: Array<{ filter: string }> };
    expect(after.subscriptions[0].filter).toBe("comments");

    // A different credential sees none of it.
    const other = (await (await app.request("/api/v1/push/settings", { headers: H_READ })).json()) as { subscriptions: unknown[] };
    expect(other.subscriptions).toEqual([]);
    const rows = await storage.query("SELECT owner FROM push_subscriptions");
    expect(rows.length).toBe(1);
  });

  it("accepts the nested and the flat subscription shapes, and the client sends the nested one", async () => {
    const { app } = setup({ webPush: true });
    const human = await signIn(app);
    const p256dh = bytesToB64url(new Uint8Array(65).fill(4));
    const auth = bytesToB64url(new Uint8Array(16).fill(7));

    // The spec shape `PushSubscription.toJSON()` returns — what the app sends after batch 9-D.
    const nested = await app.request("/api/v1/push/subscribe", {
      method: "POST",
      headers: human,
      body: JSON.stringify({ endpoint: "https://push.example.com/nested", keys: { p256dh, auth }, filter: "all" }),
    });
    expect(nested.status).toBe(201);

    // The flattened shape the 9-D build actually sent: a real phone's `켜기` press answered
    // `400 ERR|invalid_push_keys` here, so the flat form has to keep working too.
    const flat = await app.request("/api/v1/push/subscribe", {
      method: "POST",
      headers: human,
      body: JSON.stringify({ endpoint: "https://push.example.com/flat", p256dh, auth, filter: "agents" }),
    });
    expect(flat.status).toBe(201);
    const flatBody = (await flat.json()) as { filter: string };
    expect(flatBody.filter).toBe("agents");

    const settings = (await (await app.request("/api/v1/push/settings", { headers: human })).json()) as {
      subscriptions: Array<{ filter: string; enabled: boolean }>;
    };
    expect(settings.subscriptions.length).toBe(2);
    expect(settings.subscriptions.every((row) => row.enabled)).toBe(true);

    // A flat payload with one key missing is still refused rather than stored half-empty.
    const halfFlat = await app.request("/api/v1/push/subscribe", {
      method: "POST",
      headers: human,
      body: JSON.stringify({ endpoint: "https://push.example.com/half", p256dh }),
    });
    expect(halfFlat.status).toBe(400);

    // The client side of the same bug: the hook must post the keys inside `keys`.
    const hook = readFileSync(resolve(__dirname, "../web/src/hooks/usePushSettings.ts"), "utf8");
    expect(hook).toContain("keys: { p256dh: payload.p256dh, auth: payload.auth }");
    expect(hook).not.toContain("JSON.stringify({ ...payload, filter })");
  });

  it("refuses a subscription that is not an https endpoint or has broken keys", async () => {
    const { app } = setup({ webPush: true });
    const human = await signIn(app);
    const insecure = await app.request("/api/v1/push/subscribe", {
      method: "POST",
      headers: human,
      body: JSON.stringify({ endpoint: "http://push.example.com/abc", keys: { p256dh: "a".repeat(87), auth: "b".repeat(22) } }),
    });
    expect(insecure.status).toBe(400);
    const badKeys = await app.request("/api/v1/push/subscribe", {
      method: "POST",
      headers: human,
      body: JSON.stringify({ endpoint: "https://push.example.com/abc", keys: { p256dh: "short", auth: "b" } }),
    });
    expect(badKeys.status).toBe(400);
  });
});

describe("9-B · MCP collaboration tools", () => {
  const rpc = (method: string, params?: unknown, id: number | string = 1) =>
    JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });

  it("lists the tools, each with annotations", async () => {
    const { app } = setup();
    const res = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_READ,
      body: rpc("tools/list"),
    });
    const body = (await res.json()) as { result: { tools: Array<{ name: string; annotations: Record<string, boolean> }> } };
    const names = body.result.tools.map((tool) => tool.name).sort();
    expect(names).toEqual([
      "ack_inbox",
      "add_comment",
      "append_note",
      "context_pack",
      "get_inbox",
      "get_summary",
      "ingest_note",
      "list_comments",
      "organize_note",
      "patch_note",
      "query_notes",
      "read_note",
      "set_work_status",
      "toggle_todo",
      "update_note",
    ]);
    for (const tool of body.result.tools) {
      expect(typeof tool.annotations.readOnlyHint).toBe("boolean");
      expect(typeof tool.annotations.destructiveHint).toBe("boolean");
      expect(typeof tool.annotations.idempotentHint).toBe("boolean");
      expect(typeof tool.annotations.openWorldHint).toBe("boolean");
    }
  });

  it("initialises with the event stream documented in its instructions", async () => {
    const { app } = setup();
    const body = (await (await app.request("/api/v1/mcp", { method: "POST", headers: H_READ, body: rpc("initialize", {}) })).json()) as {
      result: { instructions?: string };
    };
    expect(body.result.instructions).toContain("/api/v1/events/stream");
    expect(body.result.instructions).toContain("/api/v1/sync");
  });

  it("answers get_summary with the workspace totals", async () => {
    const { app } = setup();
    await seedNote(app, "요약 대상 #tag1");
    const res = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_READ,
      body: rpc("tools/call", { name: "get_summary", arguments: {} }),
    });
    const body = (await res.json()) as { result: { content: Array<{ text: string }> } };
    const summary = JSON.parse(body.result.content[0].text) as { notes: number; tags: number; write_budget: { state: string } };
    expect(summary.notes).toBe(1);
    expect(summary.tags).toBeGreaterThanOrEqual(1);
    expect(summary.write_budget.state).toBe("ok");
  });

  it("update_note refuses a stale expected_version and applies a fresh one", async () => {
    const { app } = setup();
    const note = await seedNote(app, "업데이트 대상");
    const stale = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_WRITE,
      body: rpc("tools/call", { name: "update_note", arguments: { id: note.id, content: "# 새 제목\n\n새 본문", expected_version: 9 } }),
    });
    const staleBody = (await stale.json()) as { error: { code: number; data?: string } };
    expect(staleBody.error.code).toBe(-32009);
    expect(staleBody.error.data).toContain("current_version=1");

    const ok = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_WRITE,
      body: rpc("tools/call", { name: "update_note", arguments: { id: note.id, content: "# 새 제목\n\n새 본문", expected_version: 1 } }),
    });
    const okBody = (await ok.json()) as { result: { content: Array<{ text: string }> } };
    const updated = JSON.parse(okBody.result.content[0].text) as { ok: boolean; version: number; title: string };
    expect(updated.ok).toBe(true);
    expect(updated.version).toBe(2);
    expect(updated.title).toBe("새 제목");

    const read = (await (await app.request(`/api/v1/pages/${note.id}`, { headers: H_READ })).json()) as {
      content?: string;
      content_md?: string;
      version: number;
    };
    expect(read.content_md ?? read.content ?? "").toContain("새 본문");
    expect(read.version).toBe(2);
  });

  it("update_note requires expected_version instead of guessing", async () => {
    const { app } = setup();
    const note = await seedNote(app, "락 필수");
    const res = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_WRITE,
      body: rpc("tools/call", { name: "update_note", arguments: { id: note.id, content: "# x" } }),
    });
    const body = (await res.json()) as { error: { code: number } };
    expect(body.error.code).toBe(-32602);
  });

  it("add_comment writes a real comment on the note", async () => {
    const { app } = setup();
    const note = await seedNote(app, "댓글 대상");
    const res = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: H_WRITE,
      body: rpc("tools/call", { name: "add_comment", arguments: { id: note.id, content: "에이전트 제안: 이 문단을 고치세요." } }),
    });
    const body = (await res.json()) as { result: { content: Array<{ text: string }> } };
    const posted = JSON.parse(body.result.content[0].text) as { ok: boolean; comment_id: string; author: string };
    expect(posted.ok).toBe(true);
    expect(posted.author).toBe("rina-main");

    const comments = (await (await app.request(`/api/v1/pages/${note.id}/comments`, { headers: H_READ })).json()) as {
      items: Array<{ content: string; author: string }>;
    };
    expect(comments.items.some((row) => row.content.includes("에이전트 제안"))).toBe(true);
  });

  it("the service worker answers push and notificationclick", () => {
    const sw = readFileSync(resolve(process.cwd(), "web/public/sw.js"), "utf8");
    expect(sw).toContain('self.addEventListener("push"');
    expect(sw).toContain("showNotification");
    expect(sw).toContain('self.addEventListener("notificationclick"');
    expect(sw).toContain("openWindow");
    // `/api` must still never be served from a cache.
    expect(sw).toContain('url.pathname === "/api"');
  });
});

describe("public copy safety", () => {
  it("checks decoded HTML before publish, immediate replacement and scheduled approval", async () => {
    const { app, storage } = setup({ aiHtml: "<p>ai&commat;example.org</p>" });
    const human = await signIn(app);
    const note = await seedNote(app, "Safe title", "Clean Markdown");
    const bad = "<p>test<strong>&commat;</strong>example.org</p>";
    for (const html of [bad, '<img alt="010&#45;1234-5678">', "<p>010-<em>1234</em>-5678</p>"]) {
      const denied = await publish(app, human, note.id, { html });
      expect(denied.status).toBe(400);
      expect(denied.body.error).toBe("ERR|pii_detected");
    }
    const safe = '<p>Approved</p><a href="https://ko.aliexpress.com/item/1005005029620590.html">Item</a>';
    const { body, status } = await publish(app, human, note.id, { html: safe });
    expect(status).toBe(201);
    const rejected = await app.request("/api/v1/public-posts/" + body.id + "/draft-html", {
      method: "PUT", headers: human, body: JSON.stringify({ html: bad }),
    });
    expect(rejected.status).toBe(400);
    const ai = await app.request("/api/v1/public-posts/" + body.id + "/bake", {
      method: "POST", headers: human, body: JSON.stringify({ use_ai: true }),
    });
    expect(ai.status).toBe(400);
    expect(await ai.text()).toContain("ERR|pii_detected");
    const page = () => app.request("/p/" + body.slug);
    expect(await (await page()).text()).toContain("Approved");
    await storage.execute("UPDATE public_posts SET scheduled_at = '2020-01-01', schedule_status = 'pending', draft_html = ?", [bad]);
    expect((await page()).status).toBe(404);
    expect((await flipDuePosts(storage)).flipped).toBe(0);
    expect((await page()).status).toBe(404);
    expect(await storage.first("SELECT schedule_status, published_html FROM public_posts")).toMatchObject({
      schedule_status: "canceled", published_html: expect.stringContaining("Approved"),
    });
    expect(await storage.first("SELECT snippet FROM mentions WHERE target_actor = (SELECT published_by FROM public_posts)"))
      .toMatchObject({ snippet: expect.stringContaining("pii_detected") });
  });

  it("rolls back failed blog writes and keeps archived copies private through restore", async () => {
    const { app, storage } = setup();
    const human = await signIn(app);
    const note = await seedNote(app, "Atomic copy", "Clean text");
    const published = await publish(app, human, note.id);
    const path = "/api/v1/pages/" + note.id;
    const page = () => app.request("/p/" + published.body.slug);
    const mutate = (suffix = "", method = "DELETE") => app.request(path + suffix, { method, headers: H_ADMIN });
    for (const [op, suffix, method] of [["UPDATE", "", "DELETE"], ["UPDATE", "/archive", "POST"], ["DELETE", "?hard=true", "DELETE"]]) {
      await storage.execute("CREATE TRIGGER fail_copy BEFORE " + op + " ON public_posts BEGIN SELECT RAISE(ABORT, 'copy failure'); END");
      expect((await mutate(suffix, method)).status).toBe(500);
      await storage.execute("DROP TRIGGER fail_copy");
      expect((await page()).status).toBe(200);
      expect(await storage.first("SELECT status FROM memos WHERE id = ?", [note.id])).toMatchObject({ status: "normal" });
    }
    const batch = storage.batch.bind(storage);
    storage.batch = async statements => {
      if (statements[0].sql.includes("SET status = 'trashed'")) {
        await storage.execute("UPDATE memos SET version = version + 1 WHERE id = ?", [note.id]);
      }
      return batch(statements);
    };
    expect((await mutate()).status).toBe(409);
    storage.batch = batch;
    expect((await page()).status).toBe(200);
    expect((await mutate("/archive", "POST")).status).toBe(200);
    expect((await mutate()).status).toBe(200);
    expect((await mutate("/restore", "POST")).status).toBe(200);
    expect((await page()).status).toBe(404);
    expect(await storage.first("SELECT status FROM public_posts")).toMatchObject({ status: "archived" });
    await storage.execute("UPDATE memos SET status = 'trashed' WHERE id = ?", [note.id]);
    await storage.execute("UPDATE public_posts SET status = 'normal'");
    expect((await page()).status).toBe(404);
    storage.execRaw(readFileSync(new URL("../migrations/0018_public_post_visibility.sql", import.meta.url), "utf8"));
    expect(await storage.first("SELECT status FROM public_posts")).toMatchObject({ status: "deleted" });
    expect((await mutate("?hard=true")).status).toBe(200);
    expect(await storage.first("SELECT id FROM public_posts")).toBeNull();
  });
});
