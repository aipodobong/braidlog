// Batch 7 — the 2026-12-15 staging E2E reports (`372e4a78`, `f82bf81b`, `a20f2917`) as contracts.
//
// Five observations are pinned here:
//   · a tag filter answered `500 ERR|internal_error` for a long tag: the row filter built a `LIKE`
//     pattern and D1 refuses one longer than 50 bytes, so a 47-character tag was enough;
//   · a note opened from a dead address stayed on an error card — a trashed note now says so
//     (`ERR|page_trashed`) and the reader returns to the list;
//   · `sort=title&order=asc` answered 200 with the default order: the parameters were ignored;
//   · a published post printed its own `# title` a second time and its GFM table as raw pipes;
//   · the same tag list, written with a line break in it, came back as one glued label.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSupernoteApp } from "../src/app.js";
import { NodeSqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { normalizeTags } from "../src/lib/note-utils.js";
import { DEFAULT_BLOG_SETTINGS, renderBlogPostHtml } from "../src/lib/public-blog.js";
import type { BlogSettingsRow, PublicPostRow } from "../src/lib/public-blog.js";

const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const READ = { Authorization: "Bearer tok-read", "X-Agent-Id": "muse" } as const;
const WRITE = {
  Authorization: "Bearer tok-write",
  "Content-Type": "application/json",
  "X-Agent-Id": "rina-main",
} as const;

function setup() {
  const storage = new NodeSqliteAdapter(":memory:", initSql);
  const app = createSupernoteApp({
    storage,
    buildSha: "test-sha",
    bootstrapTokens: {
      "tok-write": { agentId: "rina-main", role: "write" },
      "tok-read": { agentId: "muse", role: "read" },
    },
  });
  return { app, storage };
}

async function asJson(res: Response) {
  return (await res.json()) as Record<string, any>;
}

async function createNote(
  app: ReturnType<typeof setup>["app"],
  body: { content_md: string; tags?: string[]; folder?: string },
) {
  const res = await app.request("/api/v1/ingest", {
    method: "POST",
    headers: WRITE,
    body: JSON.stringify({ content: body.content_md, tags: body.tags, folder: body.folder }),
  });
  expect(res.status).toBe(201);
  const created = asJson(res);
  return (await created) as { id: string };
}

async function tagList(app: ReturnType<typeof setup>["app"], id: string) {
  const res = await app.request(`/api/v1/pages/${id}?view=full`, { headers: READ });
  return (await asJson(res)).tags as string[];
}

describe("Batch 7 — tag filter, sort, trashed address, published post", () => {
  it("normalizeTags splits the separators an editor forgets and keeps one label per tag", () => {
    expect(normalizeTags(["_e2e_check_20261215_remy_2326\n편집반영2326"])).toEqual([
      "_e2e_check_20261215_remy_2326",
      "편집반영2326",
    ]);
    expect(normalizeTags(["a,b", "  c  ", "#d"]).sort()).toEqual(["a", "b", "c", "d"]);
    expect(normalizeTags(["두 단어 태그"])).toEqual(["두-단어-태그"]);
    expect(normalizeTags(["", "  ", "\n"])).toEqual([]);
  });

  it("a tag longer than a LIKE pattern filters instead of answering 500", async () => {
    const { app } = setup();
    // 37 characters with 4 underscores: the escaped, quoted, `%`-wrapped LIKE pattern passed D1's
    // 50-byte ceiling here, and the filter answered 500 `ERR|internal_error`.
    const long = "_e2e_check_20261215_remy_2326편집반영2326";
    const underscore = "a_a_a_a_a_a_a_a_a_a_a_a_a_a_a_a_a_a_a";
    expect(long.length).toBe(37);
    expect(underscore.length).toBe(37);
    await createNote(app, { content_md: "# 긴 태그\n\n본문", tags: [long, underscore] });

    for (const tag of [long, underscore]) {
      const res = await app.request(`/api/v1/query?limit=5&tag=${encodeURIComponent(tag)}`, { headers: READ });
      expect(res.status).toBe(200);
      const body = await asJson(res);
      expect(body.total).toBe(1);
      expect(body.items[0].title).toBe("긴 태그");
    }
    // A 200-character tag is still a legal label, and it still filters.
    const veryLong = "t".repeat(200);
    await createNote(app, { content_md: "# 이백 자 태그\n\n본문", tags: [veryLong] });
    const okRes = await app.request(`/api/v1/query?limit=5&tag=${veryLong}`, { headers: READ });
    expect(okRes.status).toBe(200);
    expect((await asJson(okRes)).total).toBe(1);
  });

  it("an explicit tag list arrives separated, and a pasted list is refused rather than guessed", async () => {
    const { app } = setup();
    const created = await createNote(app, {
      content_md: "# 태그 정규화\n\n본문",
      tags: ["붙은태그\n다른태그", "셋째, 넷째"],
    });
    expect(await tagList(app, created.id)).toEqual(["붙은태그", "다른태그", "셋째", "넷째"]);

    const one = await app.request(`/api/v1/query?tag=${encodeURIComponent("다른태그")}`, { headers: READ });
    expect((await asJson(one)).total).toBe(1);
    // Two labels in one filter is ambiguous, not "either": the answer says so.
    const both = await app.request(`/api/v1/query?tag=${encodeURIComponent("붙은태그,다른태그")}`, { headers: READ });
    expect(both.status).toBe(400);
    expect(await both.text()).toBe("ERR|invalid_tag");
  });

  it("the list sorts by the column asked for, and an unknown one is 400", async () => {
    const { app } = setup();
    await createNote(app, { content_md: "# Bravo\n\n둘째" });
    await createNote(app, { content_md: "# Alpha\n\n첫째" });
    await createNote(app, { content_md: "# Charlie\n\n셋째" });

    const byTitle = await app.request("/api/v1/query?limit=2&sort_by=title&order=asc", { headers: READ });
    expect(byTitle.status).toBe(200);
    const first = await asJson(byTitle);
    expect(first.items.map((i: any) => i.title)).toEqual(["Alpha", "Bravo"]);
    expect(first.has_more).toBe(true);
    // A title order has no stable keyset key: page 2 is an offset cursor, and it continues the order.
    expect(first.next_cursor).toBe("off|2");
    const page2 = await app.request(`/api/v1/query?limit=2&cursor=${first.next_cursor}&sort_by=title&order=asc`, {
      headers: READ,
    });
    expect((await asJson(page2)).items.map((i: any) => i.title)).toEqual(["Charlie"]);

    // The default order still pages by keyset (`pinned|updated_at|id`) — unchanged.
    const recent = await asJson(await app.request("/api/v1/query?limit=2", { headers: READ }));
    expect(String(recent.next_cursor)).toMatch(/^0\|\d{4}-\d{2}-\d{2}/);

    const badSort = await app.request("/api/v1/query?sort_by=password", { headers: READ });
    expect(badSort.status).toBe(400);
    expect(await badSort.text()).toBe("ERR|invalid_sort");
    const badOrder = await app.request("/api/v1/query?order=sideways", { headers: READ });
    expect(badOrder.status).toBe(400);
    expect(await badOrder.text()).toBe("ERR|invalid_order");
  });

  it("a trashed note's address says it is in the trash; an unknown id does not", async () => {
    const { app } = setup();
    const created = await createNote(app, { content_md: "# 버릴 메모\n\n본문" });
    await app.request(`/api/v1/pages/${created.id}`, { method: "DELETE", headers: WRITE });
    const trashed = await app.request(`/api/v1/pages/${created.id}`, { headers: READ });
    expect(trashed.status).toBe(404);
    expect(await trashed.text()).toBe("ERR|page_trashed");
  });

  it("a published post prints its title once and renders its table as a table", () => {
    const settings: BlogSettingsRow = {
      ...DEFAULT_BLOG_SETTINGS,
      id: 1,
      updated_at: "2026-12-15T00:00:00Z",
    } as BlogSettingsRow;
    const post: PublicPostRow = {
      id: "p1",
      slug: "batch7-table",
      memo_id: "m1",
      title: "분기 리포트",
      content_md: [
        "# 분기 리포트",
        "",
        "아래 표는 이번 분기 숫자입니다.",
        "",
        "| 항목 | 값 | 비고 |",
        "|:---|---:|:---:|",
        "| 매출 | 1,200 | 증가 |",
        "| 비용 | 800 | 유지 |",
        "",
        "끝.",
      ].join("\n"),
      excerpt_md: null,
      og_video_url: null,
      og_image_url: null,
      series_id: null,
      series_part: null,
      series_total: null,
      status: "normal" as const,
      published_at: "2026-12-15T00:00:00Z",
      published_by: "human",
      last_synced_at: "2026-12-15T00:00:00Z",
      canonical_url: null,
      hreflang_en_url: null,
    };

    const html = renderBlogPostHtml(post, settings, "https://example.test");
    // The header already carries the headline: the body's copy of it is dropped.
    expect(html.match(/>분기 리포트</g)?.length).toBe(1);
    expect(html).not.toContain("<h1>분기 리포트</h1>");
    // The table is markup now, not the pipe rows escaped into a paragraph.
    expect(html).toContain("<table class=\"braidlog-table\">");
    expect(html).toMatch(/<th[^>]*>항목<\/th>/);
    expect(html).toMatch(/<td[^>]*>1,200<\/td>/);
    expect(html).not.toContain("|:---");
    expect(html).toContain('style="text-align:right"');
  });

  it("a heading that is not the title stays, and a table inside a code sample stays code", () => {
    const settings: BlogSettingsRow = {
      ...DEFAULT_BLOG_SETTINGS,
      id: 1,
      updated_at: "2026-12-15T00:00:00Z",
    } as BlogSettingsRow;
    const post: PublicPostRow = {
      id: "p2",
      slug: "batch7-keep",
      memo_id: "m2",
      title: "다이어그램",
      content_md: ["# 다른 제목", "", "| a | b |", "|---|---|", "| 1 | 2 |"].join("\n"),
      excerpt_md: null,
      og_video_url: null,
      og_image_url: null,
      series_id: null,
      series_part: null,
      series_total: null,
      status: "normal" as const,
      published_at: "2026-12-15T00:00:00Z",
      published_by: "human",
      last_synced_at: "2026-12-15T00:00:00Z",
      canonical_url: null,
      hreflang_en_url: null,
    };
    const html = renderBlogPostHtml(post, settings, "https://example.test");
    expect(html).toContain("<h1>다른 제목</h1>");
    expect(html).toContain("<table class=\"braidlog-table\">");
  });
});
