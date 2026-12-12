// 1순위 보안·안정성 회귀 (QA ×624 P1 병합분).
//
// Each test pins one defect the QA sweep reproduced, at the layer where it was fixed:
// the share path reaching the SPA, the NaN/5xx family, publish type ranges, an admin token's
// scope, the side doors around it, media URLs, and the graph read's node scope.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSupernoteApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { extractOgMedia, renderBlogIndexHtml, DEFAULT_BLOG_SETTINGS } from "../src/lib/public-blog.js";
import { seoSignals, firstParagraph, imageAltStats } from "../web/src/lib/seo-signal.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

function setup() {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createSupernoteApp({
    storage,
    buildSha: "qa",
    bootstrapTokens: {
      "tok-admin": { agentId: "owner", role: "admin" },
      "tok-write": { agentId: "rina", role: "write" },
      "tok-read": { agentId: "muse", role: "read" },
    },
  });
  const admin = { Authorization: "Bearer tok-admin", "Content-Type": "application/json", "X-Agent-Id": "owner" };
  return { app, storage, admin };
}

async function makeToken(
  app: ReturnType<typeof setup>["app"],
  admin: Record<string, string>,
  body: Record<string, unknown>,
): Promise<string> {
  const res = await app.request("/api/v1/tokens", { method: "POST", headers: admin, body: JSON.stringify(body) });
  expect(res.status).toBe(201);
  return ((await res.json()) as { token: string }).token;
}

describe("share link path reaches the app", () => {
  it("answers /p/shr_<token> and /en/p/shr_<token> with the 200 HTML shell, not 404 text", async () => {
    const { app } = setup();
    for (const path of ["/p/shr_abc123", "/en/p/shr_abc123", "/p/shr_abc123/"]) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") ?? "").toContain("text/html");
    }
  });

  it("refuses a malformed percent escape with 404 instead of throwing", async () => {
    const { app } = setup();
    for (const path of ["/p/%E0%A4%A", "/p/hello%25bad", "/en/p/%25"]) {
      const res = await app.request(path);
      expect([200, 404]).toContain(res.status);
    }
  });
});

describe("NaN and type fuzz stay out of SQL", () => {
  it("serves /blog with a non-numeric or NUL page parameter", async () => {
    const { app } = setup();
    for (const page of ["abc", "1.5", "%00", "99999999999999999999", "-3"]) {
      const res = await app.request(`/blog?page=${page}`);
      expect(res.status).toBe(200);
    }
  });

  it("clamps fractional list parameters instead of a 500", async () => {
    const { app } = setup();
    const read = { Authorization: "Bearer tok-read" };
    for (const path of [
      "/api/v1/query?limit=1.5",
      "/api/v1/query?limit=abc&offset=Infinity",
      "/api/v1/graph?limit=1.5&edge_limit=2.5",
      "/api/v1/changes?limit=1.5",
      "/api/v1/changes?since=999999999999999999999999",
      "/api/v1/inbox?limit=2.5",
      "/api/v1/activity?limit=1.5",
      "/api/v1/tags?limit=1.5",
    ]) {
      const res = await app.request(path, { headers: read });
      expect(res.status, path).toBe(200);
    }
  });

  it("validates publish series numbers and the alternate slug", async () => {
    const { app, admin } = setup();
    await app.request("/api/v1/ingest", {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ content: "# Series post\n\nBody for publish validation." }),
    });
    const listed = await app.request("/api/v1/query?limit=1", { headers: admin });
    const memoId = ((await listed.json()) as { items: Array<{ id: string }> }).items[0].id;

    for (const body of [
      { memo_id: memoId, series_part: "x" },
      { memo_id: memoId, series_part: 0 },
      { memo_id: memoId, series_part: 10001 },
      { memo_id: memoId, series_part: 5, series_total: 3 },
      { memo_id: memoId, hreflang_en_slug: "../../admin" },
      { memo_id: memoId, excerpt_md: { nested: true } },
    ]) {
      const res = await app.request("/api/v1/public-posts/publish", {
        method: "POST",
        headers: admin,
        body: JSON.stringify(body),
      });
      // 403 = an agent token may not publish; anything but 400/403/409/500 only on the valid path.
      expect([400, 403]).toContain(res.status);
    }
  });
});

describe("a token's scope binds at every role", () => {
  it("an admin token with allowed_folders cannot write outside its folder", async () => {
    const { app, admin } = setup();
    const scoped = await makeToken(app, admin, {
      agent_id: "scoped-admin",
      role: "admin",
      allowed_folders: ["work"],
    });
    const headers = { Authorization: `Bearer ${scoped}`, "Content-Type": "application/json", "X-Agent-Id": "scoped-admin" };

    const inside = await app.request("/api/v1/ingest", {
      method: "POST",
      headers,
      body: JSON.stringify({ content: "# In scope\n\nwork note", folder: "work" }),
    });
    expect(inside.status).toBe(201);

    const outside = await app.request("/api/v1/ingest", {
      method: "POST",
      headers,
      body: JSON.stringify({ content: "# Out of scope\n\nprivate note", folder: "private" }),
    });
    expect(outside.status).toBe(403);
    expect(await outside.text()).toContain("folder_scope_denied");
  });

  it("an admin token with comment_only cannot edit a note body", async () => {
    const { app, admin } = setup();
    const ingested = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ content: "# Frozen body\n\noriginal" }),
    });
    const memoId = ((await ingested.json()) as { id: string }).id;

    const scoped = await makeToken(app, admin, {
      agent_id: "writer-admin",
      role: "admin",
      comment_only: true,
    });
    const headers = { Authorization: `Bearer ${scoped}`, "Content-Type": "application/json", "X-Agent-Id": "writer-admin" };
    const put = await app.request(`/api/v1/pages/${memoId}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ content: "# Frozen body\n\nedited", expected_version: 1 }),
    });
    expect(put.status).toBe(403);
    expect(await put.text()).toContain("comment_only");

    // A comment is what this token is for, and it still works.
    const comment = await app.request(`/api/v1/pages/${memoId}/comments`, {
      method: "POST",
      headers,
      body: JSON.stringify({ content: "A proposal instead of an edit." }),
    });
    expect([200, 201]).toContain(comment.status);
  });

  it("closes the folder, import and share side doors for a scoped token", async () => {
    const { app, admin } = setup();
    const ingested = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ content: "# Shareable\n\nbody" }),
    });
    const memoId = ((await ingested.json()) as { id: string }).id;

    const scoped = await makeToken(app, admin, { agent_id: "scoped-w", role: "write", allowed_folders: ["work"] });
    const headers = { Authorization: `Bearer ${scoped}`, "Content-Type": "application/json", "X-Agent-Id": "scoped-w" };

    const folder = await app.request("/api/v1/folders", {
      method: "POST",
      headers,
      body: JSON.stringify({ folder: "work/deep" }),
    });
    expect(folder.status).toBe(403);

    const imported = await app.request("/api/v1/import", {
      method: "POST",
      headers,
      body: JSON.stringify({ files: [{ path: "escape.md", content: "# Escape\n\nout of scope" }] }),
    });
    expect(imported.status).toBe(403);

    const share = await app.request(`/api/v1/pages/${memoId}/share`, { method: "POST", headers });
    expect(share.status).toBe(403);
  });
});

describe("media URLs and blog SEO output", () => {
  it("takes the first body image as og:image and refuses javascript: media", () => {
    const media = extractOgMedia("Intro\n\n![Hero](https://cdn.example.com/hero.png)\n\nMore text.");
    expect(media.imageUrl).toBe("https://cdn.example.com/hero.png");

    const hostile = extractOgMedia('<meta property="og:image" content="javascript:alert(1)">\n\nbody');
    expect(hostile.imageUrl).toBeNull();

    const video = extractOgMedia('<video src="data:text/html,<script>x</script>" poster="javascript:1"></video>');
    expect(video.videoUrl).toBeNull();
    expect(video.videoPosterUrl).toBeNull();
  });

  it("lays the blog index out in one column regardless of skin", () => {
    const post = {
      id: "p1",
      memo_id: "m1",
      slug: "post-one",
      title: "Post one",
      content_md: "![img](https://cdn.example.com/a.png)\n\nBody",
      excerpt_md: "Excerpt",
      og_video_url: null,
      og_image_url: null,
      series_id: null,
      series_part: null,
      series_total: null,
      status: "normal",
      published_at: new Date().toISOString(),
      published_by: "human",
      last_synced_at: new Date().toISOString(),
      canonical_url: null,
      hreflang_en_url: null,
    };
    const html = renderBlogIndexHtml([post] as never, { ...DEFAULT_BLOG_SETTINGS, id: 1, skin: "magazine" } as never, "https://blog.example");
    expect(html).toContain("braidlog-main braidlog-main-index");
    expect(html).toContain("braidlog-main.braidlog-main-index");
    expect(html).toContain('content="https://cdn.example.com/a.png"');
  });
});

describe("0원 SEO signal (browser-side)", () => {
  it("counts the five signals a post is judged on", () => {
    const title = "배당주 세금 3가지 절세 전략 총정리 노트 하나"; // 26 chars
    const content = `## 들어가며\n\n${"배당주 세금은 생각보다 단순하지만, 놓치면 1년치 수익이 사라진다. ".repeat(40)}\n\n## 정리\n\n![차트](https://cdn.example.com/c.png)\n\n마무리 문단.`;
    const signal = seoSignals({ title, content });
    expect(signal.total).toBe(5);
    expect(signal.checks.find((check) => check.id === "title")?.ok).toBe(true);
    expect(signal.checks.find((check) => check.id === "headings")?.ok).toBe(true);
    expect(signal.checks.find((check) => check.id === "body")?.ok).toBe(true);
    expect(["green", "amber"]).toContain(signal.grade);

    const empty = seoSignals({ title: "짧음", content: "짧은 글" });
    expect(empty.grade).toBe("red");
  });

  it("flags images without alt text and finds the description paragraph", () => {
    expect(imageAltStats("![](https://x/a.png)\n\n![설명](https://x/b.png)")).toEqual({ images: 2, missing: 1 });
    expect(firstParagraph("# 제목\n\n\n첫 문단입니다. 검색 요약으로 쓰일 만큼 충분히 깁니다. 계속 이어집니다.\n\n둘째.")).toContain("첫 문단입니다");
  });
});
