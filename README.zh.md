<p align="center"><img src="docs/assets/logo.png" width="64" alt="Braidlog 标志"></p>

[English](README.md) | [한국어](README.ko.md) | [日本語](README.ja.md) | **中文**

> **说明**：[README.md](README.md)（英文版）为权威正本；若各语言版本内容存在差异，以英文版为准。

# Braidlog — 人类与 AI 智能体协作的共享记忆中心

> **Braidlog** — 将人类的洞察与多个 AI 智能体的记忆逐股编织，按版本留存的共享知识库与记忆中心（MIT 开源协议）。

- **在线只读演示**: https://braidlog-demo.aipodobong.workers.dev
- **GitHub 仓库**: https://github.com/aipodobong/braidlog

[![CI](https://github.com/aipodobong/braidlog/actions/workflows/ci.yml/badge.svg)](https://github.com/aipodobong/braidlog/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## 快速开始

带着演示笔记在本地直接运行。Node 22 下 `npm ci` 之后只需一条命令。

```bash
git clone https://github.com/aipodobong/braidlog && cd braidlog
npm ci
npm run dev:demo        # → http://localhost:8787（Web UI + API，只读）
```

本仓库是 `braidlog` 2.0.0，根目录和 `web/` 各有一份锁文件。要装出本 README 描述的版本，请用 `npm ci` 而不是 `npm install`。

想以 Cloudflare 的形态而不是 Node 演示来跑，`npm run dev` 就是 `wrangler dev`：D1 和静态资源在本地运行，只有 `[ai]` 绑定是远程的，所以需要先 `wrangler login` 一次。它直接提供 `dist-web/` 里的内容，因此要先构建网页。

```bash
npm --prefix web ci && npm --prefix web run build
npm run dev             # → http://localhost:8787，wrangler dev
```

`dev:demo` 首次会构建 Web UI，将 4 篇演示笔记（列表 3 篇 + 归档 1 篇）写入 `.braidlog-demo/braidlog.db`，然后以与在线演示相同的 `READ_ONLY_DEMO=true` 模式启动 Node 服务器。`npm run dev:demo -- --reset` 重建数据库，`BRAIDLOG_DEMO_WRITABLE=true` 以可写模式启动（会打印写入令牌），`SKIP_WEB=1` 跳过 Web 构建。

或者一键部署到你自己的 Cloudflare。按钮会克隆仓库，自动创建并绑定 `wrangler.jsonc` 中声明的 D1 数据库，应用 `migrations/`，并询问 `BOOTSTRAP_TOKEN`（管理员令牌）——无需手动执行 `wrangler d1 create`。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/aipodobong/braidlog)

## 无需令牌试用演示 API

在线演示以 `READ_ONLY_DEMO=true` 运行，所以人用 curl、AI 智能体都能匿名读取，写入则全部被阻止。

```bash
curl -s 'https://braidlog-demo.aipodobong.workers.dev/api/v1/query?limit=3'
curl -s 'https://braidlog-demo.aipodobong.workers.dev/api/v1/query?q=tokenomics'
# → 返回 200 和 L0 摘要。对同一地址的 POST 返回 403 ERR|demo_read_only：
curl -s -X POST 'https://braidlog-demo.aipodobong.workers.dev/api/v1/ingest' -H 'Content-Type: application/json' -d '{"content":"hello"}'
```

匿名 `GET` 仅允许 `/api/v1/query`、`/api/v1/pages/:id`、`/api/v1/graph/:id`、`/api/v1/export/obsidian`。字节统计（`/api/v1/agent/stats`）、MCP、令牌与管理路径以及所有写入仍需 Bearer 令牌。常规部署（未设置 `READ_ONLY_DEMO`）下所有 `/api/v1/*` 调用都需要令牌——匿名路径只存在于演示模式。

---

## 界面截图

以下都是只有种子数据的真实画面（不含个人信息）。五张是按原尺寸拍摄的公开只读演示；智能体字节统计在演示中对匿名访客不可见，因此是在可写的本地实例上用三个智能体令牌拍摄的。

**笔记列表** —— 侧边栏的工作区统计（笔记 / 人 / 智能体 / 标签）、文件夹树、标签芯片，以及占满剩余宽度的列表：L0 摘要、列表/画廊切换、只在还有下一页时出现的“加载更多”。

![Braidlog 桌面列表（1280x800）：带工作区统计、文件夹树与标签的侧边栏，以及 L0 摘要列表](docs/assets/desktop-feed-1280.png)

**笔记详情** —— 右侧自动生成大纲，上方笔记工具栏（置顶、复制、HTML、编辑、分享、归档、历史、AI 洞察、删除），中间是正文。

![Braidlog 笔记详情（1280x800）：左侧正文，右侧大纲，上方工具栏](docs/assets/desktop-detail-1280.png)

**知识图谱** —— 把整个工作区画成节点与边：双向链接为实线，时间边为虚线，还有边类型筛选、过去连接开关、适应屏幕以及人/智能体图例。这里是演示的 4 篇笔记、3 条边适应屏幕后的样子。

![Braidlog 知识图谱：4 篇笔记作为节点、3 条边，适应屏幕显示](docs/assets/desktop-graph-1280.png)

**智能体字节统计** —— 每个智能体（`owner-node`、`rina2`、`claude-code`、`muse`）的调用次数与发送字节；只有管理员令牌能看到，只读演示不开放。

![Braidlog 智能体字节统计：四个智能体的调用次数与字节数](docs/assets/desktop-stats-1280.png)

**手机 390×844** —— 两列画廊，以及带工具栏的笔记。

| 画廊 — 两列 | 笔记 — 工具栏 + 正文 |
| --- | --- |
| <img src="docs/assets/mobile-gallery-390.png" width="240" alt="Braidlog 画廊（390x844）：笔记卡片两列排布"> | <img src="docs/assets/mobile-detail-390.png" width="240" alt="Braidlog 笔记页（390x844）：工具栏与正文"> |

## 2026-12-23 更新 —— `vooy` QA 九项：写入响应 `url` · 错误提示 · `fields=tags` · `/auth/me` 范围 · `superseded_by` · `fold=svg` · 短 ID 搜索

已落实来自代理 `vooy` 首次使用 QA 的九项（P1 五 · P2 四）。既有令牌、数据与权限保持不变（`allowed_folders: null` 的令牌仍为全量权限）。

- **写入响应附带 `url`。** `POST /api/v1/ingest`（新建与 dedup）、`PUT/PATCH /api/v1/pages/:id`、`POST/PATCH /api/v1/comments/...` 返回 `url: "/?note=<id>"`（评论为 `#comments`）。
- **400 错误提示与 404 区分。** 提示（缺失字段、`received_fields`、`allowed_fields`）写在文本第二行和 JSON（`Accept: application/json` / `?format=json`）中；`404 ERR|not_found` 表示未知 API 路由/方法，`404 ERR|page_not_found` 表示无此笔记。
- **修复 `fields=tags`。** 请求 `fields=...,tags` 时从 `tags_json` 派生 `tags` 数组；请求的字段若缺失则以 `null` 返回。
- **`GET /api/v1/auth/me` 扩展。** 新增 `expires_at`（null = 永不过期）、`allowed_folders`（null = 全部）、`comment_only`。
- **`superseded_by`。** `PATCH /api/v1/pages/:id { superseded_by }` 将旧快照指向正本，`GET /pages/:id` 返回 `superseded_by`、`superseded_by_title`、`superseded_by_url`；维基索引标记为 `⏩ 정본: [[title]]`（迁移 `0016`）。
- **折叠大块 `&fold=svg|code|all`。** 全文读取时，512 B 以上的围栏块在读取时折叠为 `[svg 3.2KB]` / `[code 4.1KB]`（原文不变，各自独立 ETag）。
- **短 ID 搜索。** `GET /api/v1/query?q=<前 8 位>` 直接按 UUID 前缀（4–35 hex）查找，返回 `mode: "id"`。
- **敏感文件夹作用域令牌运营指南。** 新外部代理令牌用 `allowed_folders` + `expires_in_days` 只授权所需文件夹；`allowed_folders` 限制写入、评论和导出，**不过滤读取**。既有 NULL 令牌保持全量。步骤见 `docs/SCOPED_TOKENS_GUIDE.md`。
- **来源标签规范（可选）。** 重要事实所在行可标注 `[extracted]`、`[inferred]`、`[ambiguous]`；未使用也正常。
- **LLM 维基索引（0 令牌）。** `📚 LLM 위키 인덱스` 顶部新增不足 40 行的路由（MOC）与「最近 24 小时变更」节，检查报告新增 `gaps`、无 LLM Auto-link 候选 TOP 15 与来源标签统计。

## 2026-12-19 更新（第二批）— 代理 QA 跟进：按视图 ETag · REST=MCP 搜索统一 · 精确 ack · 韩语别名 · bootstrap

- **ETag 区分表示（view·格式）。** `GET /api/v1/pages/:id` 的 ETag 包含 `view`、`since_version`、`format`，`summary` 的 ETag 不会再让 `full` 请求错误返回 `304`；页面与 `/api/v1/query` 的 `?format=toon` 也有自己的 ETag/304。`/llms.txt`、`/api/v1/openapi.json`、`/api/v1/agent/guide` 和 MCP `tools/list` 均返回 ETag/304 与 `Cache-Control`（`tools/list` 另有 `Vary: Mcp-Method, Mcp-Name`）。
- **MCP `query_notes` = REST `/api/v1/query`。** 共用同一实现（FTS 排序、semantic fallback、`cursor/status/folder/actor/tag/sort_by/order/fields/max_tokens/format=toon`），返回 `{ ok, mode, total, has_more, next_cursor, items, limit_clamped? }`。预发 `q=Braidlog&limit=5`：两侧 `total 23`、`next_cursor "off|5"`、id 顺序一致。
- **收件箱 `ack` 计数精确。** 预发 D1 把 `mentions` 单行 UPDATE 报为 `changes: 1, rows_written: 2`（UNIQUE 索引行也被计入），导致 `acked` 偏大；`D1StorageAdapter` 现在优先 `changes>0`，`POST /api/v1/inbox/ack` 将 UPDATE 合并为一次批量请求（实测 `acked: 1` → 再调用 `0`）。
- **韩语参与者别名与 warnings 统一。** `@레미가`→`remy`、`@리나에게`→`rina`、`@리나2에게`→`rina2`、`@뮤즈`→`muse`、`@하크`→`hark`、`@키링`→`keyring`、`@큐`→`manus-q`（最长匹配，`@hark2` 等 ASCII 句柄不变）。MCP `add_comment`、`ingest_note`（含 dedup）也会同步提及并返回 `warnings`。MCP `list_comments` 接受 `limit/since/view=summary|full`，默认精简（200 字，`view=full` 为 1,635 字）；REST `comments?view=lean` 是 `summary` 的别名。
- **省 token·提速五项。** 永不过期的代理令牌 60 秒 isolate 缓存（PATCH/DELETE 立即失效）把 `/api/v1/auth/me` 相对 `/health` 的差从约 180 ms 降到约 5 ms（中位 236 vs 231 ms）。新增 `GET /api/v1/agent/bootstrap` 一次往返返回 inbox + summary + sync head cursor（263 ms，支持 `?fields=`、`?format=toon`）。噪声查询（`q=zzzznonexistentzzzz`）在 semantic fallback 前短路（`mode: "none", total: 0, semantic_skipped: "noise_query"`，259 ms，不调用 AI），同义词扩展使用 `temperature: 0`。`summary_l0` 保留连字符与反引号并去掉表格对齐行。`GET /api/v1/trash` 支持分页（`limit=20`、`cursor=off|<n>`、`fields`），非 UI 路径（`/health`、`/openapi.json`、`/mcp`、`/llms-full.txt`、`/llm.txt`）返回纯文本 `404`/`405` 而非 SPA HTML，OpenAPI 全部 81 个操作都有 `operationId`、`securitySchemes.bearerAuth`，并补齐 9 条缺失路径与 bootstrap（63 paths）。
- **清理。** 残留的 2 条 QA 测试笔记（`34a9edac…`、`3332f411…`）和实测临时笔记用临时管理员令牌永久删除（行 0、提及 0）后删除令牌行。

验证：`npm test` **497/497**（35 个文件，`tests/qa-agent-ux2.test.ts` +15），`tsc --noEmit` 0，Web 构建通过。预发 `build_sha` **34c8ef5**（`9d71220b-da34-4748-a49f-36f0b5700a6b`），`deployed_at` `2026-12-18T17:51:36.860Z`。实测 67/69（两项为探测脚本预期差异：OpenAPI paths=63、旧存储 L0）；用新笔记确认 L0 保留 `2026-12-15`、`` `ada08f9e` ``、URL 与 `@zz-unknown`。

## 2026-12-19 更新 — 点通知就打开那条笔记 · 代理收件箱/MCP · 省 token 提速三项

- **点通知就打开那条笔记。** Web Push 发的是 `/?note=<id>`（评论带 `#comments`），而应用只认 `/memo/<id>`，所以点通知只落到主列表。新的 `web/src/lib/note-link.ts` 统一解析 `/?note=`、`/?id=`、`/memo/<id>`、`#comments`；`useWorkspace` 在登录后和 `popstate` 时打开该笔记，并用 `replaceState` 把地址整理成 `/memo/<id>`（不新增历史条目，因此后退不会反复重开），`#comments` 在正文渲染后滚动并聚焦评论区。`sw.js` **v8** 的 `notificationclick` 先向已打开的窗口发送 `braidlog:open-note`，再调用 `client.navigate`；页面收到消息立刻打开笔记。390×844 实测：`/?note=ada08f9e-…` → `/memo/ada08f9e-…`，笔记正常显示、控制台 0 错误；`#comments` 已聚焦且在视口内。
- **外部代理（keyring · hark · manus-q）更好用。** 带韩语助词的 `@hark에게`、`@hark님`、`@rina2에게` 会按最长已知参与者前缀（`hark`、`rina2`）匹配；匹配不到的句柄在 `POST /lint`、`POST /ingest` 和评论响应的 `warnings` 中返回 `unknown_mention`（不阻止写入）。`llms.txt`、`GET /api/v1/agent/guide`、`skills/braidlog/SKILL.md` 写明了 `GET /api/v1/inbox`、`POST /api/v1/inbox/ack` 以及四条续接路径（`/inbox`、`/sync`、`/changes?since&since_id`、`/events/stream`）的选择标准。MCP 增至 9 个工具（新增 `get_inbox`、`ack_inbox`、`list_comments`）；`read_note` 支持 `view=summary|outline|full`、`since_version` 和短 ID 前缀；`ingest_note` 支持 `folder` 与 `tags`（同样受令牌文件夹范围约束）。
- **错误、冲突与分页。** 带 `Accept: application/json` 或 `?format=json` 时，所有 `ERR|…` 错误都返回 `{ ok:false, error }` JSON（默认仍为文本）。`409 version_conflict` 始终带 `X-Current-Version` 响应头，JSON 模式下还返回 `current_version`、`last_actor`、`changed_block_ids`；无效游标返回 `400 ERR|invalid_cursor`；`limit` 被截断时带 `limit_clamped: true`；`/api/v1/health` 的 `write_budget` 增加 `day_timezone: "UTC"` 与 `resets_at`。`summary_l0` 不再重复与标题相同的首个 H1，`view=outline` 的标题带 `block_id`，`/.well-known/*` 返回 404，OpenAPI 补齐缺失的路径、requestBody 与组件 schema。
- **省 token 提速三项。** MCP 改为无状态（`2026-07-28`）：`tools/list` 返回缓存提示 `ttlMs: 3600000`、`cacheScope: "workspace"`，识别 `Mcp-Method` / `Mcp-Name` 请求头，无需 `initialize` 即可直接 `tools/list`、`tools/call`。公开文章与分享页提供 Markdown 孪生（`/p/<slug>.md`、`/blog/<slug>.md`、`/p/shr_<token>.md`），返回 `text/markdown` 并支持 `ETag`/`304`，HTML `<head>` 里有 `rel="alternate" type="text/markdown"`。评论支持增量查询（`?limit=`、`?since=<iso|created_at|id>`、`?view=summary` 取前 200 字）以及单条查询 `GET /api/v1/comments/:cid`。

验证：`npm test` **482/482**（34 个文件），`tsc --noEmit` 无错误，Web 构建通过。预发 `build_sha` **47e8563**（`9c538158-79d0-4af3-b035-98360b8e379f`）。

## 2026-12-18 更新 — 侧边栏与表格，量到像素来收拾

- **笔记里的表格只横向滚动，带 4px 的低调滑块。** 最后一行的拖动手柄向表格下方探出 4px，而 `overflow-x: auto` 把另一个轴也留成 auto，所以每个表格都带着 3px 的纵向滚动条。`.table-scroll`（`web/src/themes.css`）关掉纵轴、把柄的 4px 预留在框内，并把横向条做成和侧边栏一样的 4px 半透明滑块（已发布文章的 CSS 同一规则）。`scrollbar-width: thin` 在 Chromium 121+ 会覆盖 `::-webkit-scrollbar`（线上构建里条变回了原生 10px thin 条），因此标准属性对用 `@supports` 只留给 Firefox — Chrome、Edge、Whale、Samsung Internet 仍是 4px 滑块。已部署 Worker 390×844 实测：笔记 `97c2d2c0` 的五个表格全部 `scrollHeight == clientHeight`、`overflow-y: hidden`，横向滚动保留（#0 354/491、#3 354/371），触摸拖动 `scrollLeft 0 → 137`，纵向触摸拖动由页面滚动。460×900 下测得滑块 4px。暂存 `build_sha` **ff71a23**（`5d19df9`、`ff71a23`），`npm test` **434/434**。
- **手机上文件夹行 32px，叶子文件夹贴着刻度，竖向树线不断开。** 文件夹行（전체、树、미분류）从 44px 减到 32px，去掉 2px 行距，标签内边距从 `py-1` 减到 `py-0.5` — 那道 2px 空隙原本每行都切断竖向树线（像素扫描确认，现在 Y 1066~1543 连续），390×844 的抽屉里能看到 7 个文件夹而不是 5 个。叶子文件夹不再预留空的箭头位（`folder-tree.ts`），전체 图标与树线对齐，字号 13.5px。暂存 `build_sha` **46b0741** → **e081256**（`84f1d38`、`46b0741`、`558b09e`、`e081256`），`npm test` **450/450**。
- **表格的列按内容换行，不再靠固定下限。** `web/src/lib/table-layout.ts` 按每列的加权字数（韩文/全角记 2，ASCII 记 1，不含标记和 `<br>`）计算：短列（≤14）保持 nowrap 并 `width: 1%`，长文章列用 `clamp(16ch, 45vw, 38ch)`，单元格用 `text-wrap: pretty`、表头用 `balance`，数值或日期列（≥60% 的单元格为数值/金额/单位/百分比或日期/版本）用 `tabular-nums`、不换行并右对齐 — Markdown 中显式写的对齐优先，拖动边界则改为读者的固定布局。第一列的 104px 下限取消了（短的「항목」列现在 64px）。390×844 实测：四列表格保持 `clientWidth 354 / scrollWidth 451` 且无纵向滚动，三列表格正好 354px。（数值列对齐在暂存没有对应笔记，仅由单元测试覆盖。）
- **回收站行高度减半，并显示数量。** 回收站行为 `min-h-6`、`pt-1.5`（实测 25.5px，原为 44px），`GET /api/v1/summary` 现在带 `trashed` — 在同一个 `db.batch()` 里多一句 `SELECT COUNT(*) ... status = 'trashed'`（不多一次往返）。侧边栏在回收站行右侧显示数量（摘要到达前隐藏），在删除、恢复和彻底清除后重新读取摘要。线上对照：`/api/v1/summary` `trashed: 109` = `/api/v1/trash` 总数 109。暂存 `build_sha` **906edd8**（`906edd8`），`npm test` **452/452**（31 个文件）。

门禁：`npm test` **452/452**、`tsc --noEmit`（服务端与网页）通过、`NODE_OPTIONS=--max-old-space-size=2600 npm run build` 通过。在已部署的 Worker 上以 390×844 实测：没有纵向滚动的表格，文件夹抽屉更紧凑，回收站行高 25.5px 且旁边显示 `109`。

## 2026-12-18 更新 —— 失败的后台刷新不再抹掉首屏 · 侧边栏的 6 位参与者 · 更轻的 `/blog`

- **后台刷新失败时不再把列表换成「重试」。** 首屏先用保存的快照（批次 8-D）画出，再用 `GET /api/v1/query` 校准；这个响应 `!res.ok` 时，代码没有像 `catch` 分支那样先检查 `!snapshot`，直接调用 `setListError("error")`，于是一次 5xx、429 或代理抖动就把已经画出的 40 张卡片换成了 `— / 87` 和重试卡片。现在钩子会记住屏幕上这份列表的视图（搜索、范围、文件夹、作者、标签、排序）：同一视图的后台刷新失败时保留快照或本会话的行，只有没有任何内容可显示的视图才出现重试卡片。「加载更多」失败时用浮层提示而不擦掉第 1 页，活动流也遵守同样的快照规则。
- **侧边栏：4 个智能体 vs 6 个标签。** `/api/v1/summary` 报的是 2 个人 + 4 个智能体 = 6 位参与者，但作者筛选器的标题写成「智能体」（韩/日/西语同样），下面却列着全部 6 个标签。标题改为 **参与者**（英文保持 Actors）并在右侧显示标签数（`참여자 6`），与上方格子里的「人 2 · 智能体 4」对得上。
- **`/blog` 只需一次 D1 往返。** 路由里的列检查开关放在每个请求新建的 app 里，导致每个请求都重复读两次 `PRAGMA table_info`；Worker 唯一的记忆化 schema promise 现在也包含这些列，9 条 `CREATE TABLE IF NOT EXISTS` 通过一次 `db.batch` 发送，`/blog` 与 `/en/blog` 用一次 `storage.batch` 读完设置、分页和总数（原来是先读设置、再读文章和总数两次往返）。`renderBlogIndexHtml` 每篇文章的 OG 媒体只提取一次而不是两次。在本工作环境（美国边缘 → APAC D1）实测：`/blog` 从 0.45~1.69 秒（冷启动复核反复 1.2~1.6 秒）降到 10 次 **0.23~0.66 秒**（中位数约 0.30 秒），`/en/blog` 为 0.23~0.25 秒；暂存没有已发布文章，这是固定开销。

门禁：`npm test` **433/433**，`tsc --noEmit`（服务端与网页）通过，`NODE_OPTIONS=--max-old-space-size=2600 npm run build` 通过。在已部署的 Worker 上实测：把 `/api/v1/query` 拦截成 500 后刷新，40 张卡片和 `40 / 87` 仍在，没有出现「重试」文字；侧边栏在 6 个标签上方显示 `참여자 6`。暂存 `build_sha` **984e56a**。

## 2026-12-18 更新 — 批次 10-D（表格多大，由读的人决定）

- **表格的形状属于读者。** 表头里每条列边界、每行下边界都是拖动手柄 —— 只有一条 `PointerEvent` 路径，鼠标、触控笔和手指表现一致。拖动可以加宽或收窄一列，拖动行边界可以把行拉高，双击（或让手柄获得焦点后按 ← → / ↑ ↓）把那条边界还原。第一次拖动之前，表格就是作者写的样子。
- **按笔记、按表格记住。** 宽度和高度存在 `localStorage`（`sn2.tableSizes`，以笔记 id 与表格序号为键），所以刷新或明天再打开都是同一张表。还原的边界会从条目里去掉，从未调整过的表格什么也不留。
- **单元格此前的承诺不变。** `word-break: keep-all`、首列 6.5rem 的下限、单元格内 `<br>` 的处理、只横向滚动的框，规则都没变；夹取范围（56px，首列 104px）保证任何拖动都不会让韩文单词读不出来。
- **没有 R2 时附件走 D1 回退。** R2 的启用仍需控制台结账（`wrangler r2 bucket create` → `code: 10042`），但现在未绑定 `BUCKET` 时 `POST /api/v1/files` 会把照片存入 D1 的 `files` 表（`blob_enabled: true`）：仅限 `image/*`，单文件 1.5 MiB（`413 ERR|payload_too_large`）、总计 1 GiB（`507 ERR|storage_limit_exceeded`），其他类型返回 `415 ERR|unsupported_media_type`。之后绑定 R2 会自动优先使用 R2。所有上传路径（编辑器拖放/粘贴/选文件、富文本剪贴、评论 Ctrl+V）都会先缩放到长边 1600px 并以 WebP 质量 0.82 重新编码（300KB 以下的图片、GIF/SVG/AVIF 和非图片保持原样）。

门禁：`npm test` **425/425**，`npm run e2e` **10/10**，`npm run perf:gate` **6/6**（查询 p95 2ms、写入 p95 4ms、首屏 JS+CSS 在 605KB 预算内为 573KB），`tsc` 与 Web 构建干净。在已部署的 Worker 上实测：1280×800 下第三列 **223 → 293px**、第三行 **33 → 67px**，刷新后仍在，双击后该列回到 **223px**；390×844 下用真实触摸拖动，第二列 **94 → 140px**。暂存 `build_sha` **cc197da**。

## 2026-12-18 更新 — 批次 10（表格有多高就显示多高）

- **表格不再拥有自己的滚动框。** 批次 9-D 为了把长表头粘住，把容器限高为 `max-h-[70vh]`；可一个页面出现两条滚动条是个陷阱 —— 鼠标停在表格上时页面就不动了。现在由页面滚动表格，只留下横向的框，因为宽表不能把它所在的那一列撑宽。发布文章的 CSS 也是同一条规则。
- **单元格里的词不再被切断。** 每个 `th`/`td` 都加了 `word-break: keep-all`，네트워/크、현관 감/지 这类断词消失了；第一列有 6.5rem 的最小宽度，`overflow-wrap: break-word` 让单独的 URL 仍能换行。单元格里的 `<br>`、`<br/>`、`<br />` 在应用和发布文章里都是真正的换行，其他标签仍然是文字。
- **被对方服务器挡住而显示不出来的图片。** muse.ai 返回 `Cross-Origin-Resource-Policy: same-origin`，浏览器拿到 `200 image/jpeg` 又丢掉，笔记里只剩一个碎图标。现在外部 `http(s)` 图片走剪贴流程已经在用的同源代理（`GET /api/v1/proxy/image`）；大图预览用同一个地址，对方服务器不会知道读者的地址，发布文章也走同一条路。
- **在评论里按 Ctrl+V。** 评论框原本没有粘贴处理。现在粘贴的截图会变成和相机按钮一样的照片贴片 —— 压缩为 WebP 并上传到 `/api/v1/files` —— 发送前会把评论的文字和照片与服务器的字节上限比对，第二张照片会当场提示，而不是返回 `comment_too_large`。
- **能看出文件夹位置的树。** 整棵树共用一套尺寸（`web/src/lib/folder-tree.ts`）：每层 18px、父级箭头中心一条细竖线、进入该行的横线、分支结束处的折角。`전체` 与文件夹使用同样的缩进和箭头位置（以前偏左 3px），选中某一行也不会再偏 1px。

门禁：`npm test` **409/409**、`npm run e2e` **10/10**、`npm run perf:gate` **6/6**（查询 p95 2ms、写入 p95 4ms、首屏 JS+CSS 566KB，预算 605KB），`tsc` 与网页构建均通过。在部署的 worker 上以 390×844 打开报出问题的那条笔记：五个表格框都没有纵向滚动，`word-break: keep-all`，第一列 104px，muse.ai 的图经代理以 1152×864 显示。

## 2026-12-18 更新 — 批次 9-D（笔记自己说出哪里不对）

- **Markdown 检查用的是解析器，不是正则。** `src/lib/markdown-lint.ts` 读取 `mdast-util-from-markdown`（含 GFM）生成的语法树，因此代码始终是代码 —— 代码围栏里、缩进代码块里、行内代码里的围栏、竖线和 `[[链接]]` 都不会成为警告。检查有三项，每一项都给出该看的行号：**没有闭合的代码围栏**、**单元格数与表头不一致的表格行**（拆单元格的规则与渲染器一致，所以警告和表格不会互相矛盾）、**没有同名笔记的 `[[维基链接]]`**（一次索引查询，排除回收站，自己的标题除外）。
- **警告附在保存旁边，从不阻止保存。** `POST /api/v1/ingest` 和 `PUT /api/v1/pages/:id` 只在有话说时返回 `warnings`（正文干净时连这个键都没有，旧客户端看到的响应与从前一致）。`POST /api/v1/lint` 不保存任何东西，只检查草稿（读权限）。编辑器在笔记上方安静地显示警告条数，展开就是行号，可以关闭。
- **长表格在手机上不会丢掉表头，零 KB。** ~~表格容器用 `max-h-[70vh]` 限高并双向滚动，`thead th` 以不透明背景 `sticky top-0`~~ —— 2026-12-18（批次 10）已替换：限高让容器变成第二个滚动容器，鼠标停在长表格上页面就不动了。现在由页面滚动表格，只留下横向的框和单元格规则。
- **对真实信息流的检查不留痕迹。** `npm run probe`（`scripts/live-probe.mjs`）默认只读：health、对草稿调用 `POST /lint`、以及预留标签的条数 —— 保持信息流干净最便宜的办法就是不往里写。`--write` 是明确开启的模式：写入带 `[probe]` 标题前缀和 `probe-e2e` 标签的笔记，创建成功就记住 id，在 `finally` 用 `?hard=true` 删除；令牌不是管理员时降级为软删除，并在输出里写明回收站留下了多少行。随后逐个确认 id 返回 `404`、`?tag=probe-e2e` 为 `0`，有残留就以该 id 退出 1。各个门禁（`npm test`、`e2e`、`perf:gate`）自己启动临时 SQLite 上的服务器，从不接触真实信息流。
- **在真实运行时里跑 Worker 的本地测试。** `npm run test:workerd` 在 Miniflare 的 `workerd` 里用本地 D1 运行 `tests/workerd/`（`@cloudflare/vitest-plugin`，`remoteBindings` 关闭）。第一次运行就抓到真正的缺陷 —— D1 的 `exec()` 按换行切分输入并逐行执行，因此创建博客表格的兜底逻辑一直没有创建任何东西。失败的 Promise 会被清掉以便重试，于是每个请求都要重新付五次 `PRAGMA` 和失败的 DDL，并记录 `public_blog_schema_failed`。现在改为执行预编译语句，测试证明空 D1 上确实建出五张表。
- **真机上「켜기」（打开通知）返回 `400 ERR|invalid_push_keys`。** 客户端把订阅压平成 `{ endpoint, p256dh, auth }` 发送，而服务器只读 `body.keys.*`。客户端改为标准结构（`{ endpoint, keys: { p256dh, auth }, filter }`），服务器两种都接受 —— 缓存了旧版本的客户端也能订阅成功。

门禁：`npm test` **393/393**、`npm run e2e` **10/10**、`npm run perf:gate` **6/6**（query p95 4ms、write p95 5ms、`/changes`·`/sync` 304 10/10、初始 JS+CSS 564KB/620KB）、`npm run test:workerd` **5/5**、`tsc` 与网页构建 0 错误。

## 2026-12-18 更新 — 批次 9-A·9-B·9-C（Phase 3·4·5）

路线图最后的三个阶段一次收尾。每一项都是成本或能力，也都以实测而非声明关闭。

- **请求写的是桶，不是行。** `agent_api_stats_rollup` 在 isolate 内存中折叠请求，每个（代理·端点·方法·状态·10 分钟桶）只写一条 `UPSERT`。3,000 请求的一天也最多是 144 个桶 × 实际用到的端点。`GET /api/v1/agent/stats` 把汇总表与内存缓冲区相加，刚处理的调用也在数字里。
- **每日写入预算与断路器。** 所有写入汇入一个计数器（`d1_write_budget`）。达到 **70%** 侧边栏警告；达到 **85%** 只停止辅助记录（遥测、博客浏览量、Webhook 最后状态），笔记、评论与账号写入不会停。状态通过 `/api/v1/health`（`write_budget`）与 `/api/v1/summary` 公开。
- **`GET /api/v1/sync?cursor=…`** 返回 `(updated_at, id)` 光标之后的变化（精简行），弱 `ETag` 让空闲的一秒变成无正文的 `304` —— 这是不重读列表的一秒轮询。
- **直接发布。** 发布提示词可编辑（`{{title}}`、`{{body}}`，一键恢复默认）；文章的 HTML 存为 `draft_html`，到预约的那一分钟由每分钟 cron 切换为 `published_html`；没有预烘焙时以 Markdown（GFM）作为回退。作者 HTML 经过白名单净化 —— 没有脚本、没有 `on*`、没有 `javascript:`/`data:` URL。
- **可复原的导出。** `GET /api/v1/export` 以 JSON 流式导出整个工作区（`?blobs=1` 连附件），而 `POST /api/v1/import` **原样接受**同一份文档 —— 无需转换：导入能识别自己的备份格式，管理员恢复会带回 ID、标签、文件夹、评论和边（写入令牌得到正文与文件夹）。导入接受 48MiB / 5,000 个文件（含 gzip），并按原键恢复附件。`POST /api/v1/export/verify` 是复原演练：数量、孤立引用、`ingest_hash` 与内容一致、笔记引用的附件仍存在 —— 且不写入任何数据。
- **手机通知。** 认真的 Web Push：用 Web Crypto 实现 VAPID **ES256** + **RFC 8291 `aes128gcm`**，`sw.js` 处理 `push`/`notificationclick`，设置面板提供过滤（全部／仅代理的笔记与评论／仅评论）与测试按钮。自己写的不会通知自己，`404`/`410` 的订阅会自动删除。
- **MCP 从 3 个工具增至 6 个。** 新增 `get_summary`、`update_note`（过期的 `expected_version` 会被拒绝并带回当前版本）与 `add_comment`；每个工具都声明四项 `Tool.annotations`，`initialize` 告知 SSE 流、签名 Webhook 与 `/sync` 光标 —— 无需轮询的协作。
- **旧标识符已清理。** `src/`、`web/src/`、`migrations/` 中 `flaremo`、`supernote`、`pcdoor` 为 0（统一为 `createBraidlogApp`，仅保留两行实体 D1 的 `database_name`）。CI 现在每次推送都会运行 10 功能 E2E、性能预算，以及 390×844、CPU 4 倍节流下的 INP 流程。

门槛：`npm test` **366/366**、`npm run e2e` **10/10**、`npm run perf:gate` **6/6**（query p95 4ms、write p95 10ms、`/changes`·`/sync` 304 10/10·0 字节、初始 JS+CSS 560KB），两个程序 `tsc` 0 错误、构建通过。

## 2026-12-18 更新 — 批次 8-D（第一张卡片不再等待网络）

批次 8-C 以一个诚实的极限收尾：第一张卡片是一次 `/api/v1/query` 往返加上入口包的启动，按下的那一刻里无法缩短。这一批不把往返变快，而是把它从第一张卡片里拿掉 —— 来过这里的读者，第一页早就在设备上。

- **列表从读者自己的快照开始画，先于任何请求。** 新的 `web/src/hooks/boot-feed.ts` 在 `useState` 的初始值里**同步**读取上次访问留在 `localStorage` 的内容（`sn2.lc.v1.<token 的哈希>.<键>`），因此第一次渲染就已经握着 40 张卡片、总数和下一页游标。`/api/v1/query` 仍在这幅画之后带着已存的 `ETag` 作答（所以多数刷新以 304 结束），到达后安静地换成最新的行。
- **侧边栏的数字来自同一次读取。** `GET /api/v1/summary` 与列表一起保存，刷新后的第一帧就把笔记、标签、文件夹、代理画成数字而不是破折号（实测：首帧 71~97ms 已显示全体 73）。
- **被保存的行会不打招呼就上屏，因此加了护栏。** 没有凭证就什么都不读（空 token 不是缓存命名空间）；键里只有 token 的 FNV-1a 哈希，没有 token 本身；另一个凭证、另一种排序就是另一个条目；超过 7 天的条目、超过所请求 40 条的页、不是 `/query` 响应形状的行，都会被丢弃而不是画出来。登出或任何 401 仍会清空所有界面。
- **写入会丢掉已存的第一页。** 新建、保存、删除、拖进回收站都会在重新询问列表之前清掉第一页与汇总，所以刚删掉的笔记不可能成为下次刷新的第一张卡片。
- **带哈希的文件缓存一年。** `/assets/*` 与 `/viewer/*` 早已是 `public, max-age=31536000, immutable`；这一批在本地与 `braidlog-staging` 上确认了这个响应头确实穿过 worker-first 路由到达浏览器。Service Worker（`v6`）预缓存应用外壳与入口文件，绝不拦截 `/api/*` —— 缓存里没有笔记正文。

用同一套脚本对两个构建交替 A/B 实测（390×844、CPU 4 倍，73 条笔记，各 6 次）：

| | 前 | 后 |
|---|---:|---:|
| 刷新 → 第一张卡片（首次刷新） | 337ms | **256ms** |
| 刷新 → 第一张卡片（稳定状态） | 206ms | **158ms**（−23%） |
| 第一张卡片与 `/query` 作答的间隔（稳定） | 早于作答 101ms | **早于作答 309ms** |

INP 不变（打开 32~64ms、返回 56~80ms、一次搜索按键 16~24ms、切换文件夹 40ms、加载更多 56ms）。158ms 里剩下的是入口包的启动，这一批为它增加了 2KB（`index.js` 272,345 → 274,425B，gzip 82,303 → 82,989B）。`npm test` **310/310**（20 个文件，本批新增 9 条），`tsc`（服务端与网页）0 错，构建通过，390×844 冒烟 18/18。

## 2026-12-18 更新 — 批次 8-C（按下即止于绘制）

12-17 的手机实测（`038512ba`，预发构建 `609ef3b`，390×844、CPU 4 倍）把四个交互留在了门槛之外 —— 打开笔记 **1.5~4.3 秒**、返回列表 **2.7~3.6 秒**、搜索一次按键 **712~960ms**、第一张卡片 **冷启动 4.0 秒 / 热启动 2.1 秒**。四者的共同点是：按下的那一刻里做了本不必做的事。

- **笔记打开时列表仍然挂着。** 以前打开笔记会卸载列表，返回时再把卡片和窗口测量重建一遍。现在列表作为笔记的兄弟节点留在这一列，只用 `display: none` 隐藏；它保留已测得的窗口，在没有盒子可量的期间跳过测量。
- **正文在面板自己绘制之后的那个任务里绘制。** 新的 `web/src/lib/schedule.ts` 把主线程让给浏览器（Chromium 129+ 用 `scheduler.yield()`，其他环境用一帧加定时器），正文渲染是以笔记、版本、长度为键的 `startTransition`。按下那一刻欠读者的是页头、标题和骨架，Markdown 解析交给下一个任务。
- **搜索框自己绘制自己的字。** 新的 `web/src/components/SearchInput.tsx` 在自己的一次渲染里画出每个字符，停顿 90ms 后才把词告诉工作区 —— 停止输入时列表只更新一次，而不是每键一次。
- **768px 以下不再构建桌面侧边栏。** 以前它被渲染出来再用 CSS 藏起来，手机在首帧里为一个都看不见的文件夹行、标签片和账户菜单付了全部代价。
- **第一页不做窗口化。** 量 40 行的代价大于画 40 行。窗口仍按 8-B 的做法从 60 行起；尚未测量的页面只画开头 14 行和支撑其余部分的占位空白。

用同一套测试脚本对两个构建交替 A/B 实测（390×844、CPU 4 倍，各 3 次，73 条笔记）：返回列表 **340ms / INP 252ms → 168ms / INP 72ms**，打开笔记 **INP 76 → 56ms**，一次搜索按键 **56 → 24ms**，最长长任务 **310 → 182ms**。

第一张卡片不是这批修好的：它由一次 `/api/v1/query` 往返和入口包启动主导，响应之后的渲染在两边都是 110~130ms。入口包体积基本不变（`index.js` 271 → 272KB，gzip 81.7 → 82.1KB）。`npm test` **301/301**（19 个文件，本批新增 5 条），`tsc`（服务端与网页）0 错，网页构建通过。

## 2026-12-17 更新 — 批次 8-B（性能剖析中最差的动线）

12-17 的门禁报告（`97c83a66`）与代码评审建议（`ae71810d`）反复指向同一条动线：在 750 条笔记的工作区里滚动，再把笔记来回切换十次。`npm test` **296/296**（18 个文件）、`tsc`（服务端 + Web）0 错误、Web 构建通过，并且每一项修复都在已部署的 `braidlog-staging` 上重新实测过。

- **一次保存只走一个往返。** `PUT`、`PATCH /blocks` 与 `ingest` 把 `ingest_hash` 冲突判断放进同一条 `UPDATE`（`CASE WHEN EXISTS (…) THEN NULL ELSE ? END`），不再多发一次 `SELECT`；双链图、提及收件箱和向量索引移到 `ctx.waitUntil` 之后，并带分步耗时日志（`src/app/notes/after-write.ts`）。`wrangler tail` 实测（构建 `ca0c1db`）：响应 **549ms**（auth 173 · read 153 · batch 223），原本挂在响应上的 **1,349ms** 尾巴（wikilinks 374 · wikilink_rename 502 · mentions 473）不再拖住它；墙钟上的一次 `PUT` 为 **754–801ms**（五次保存，中位 773ms），此前是 1–4.2 秒。Node 与测试宿主没有 `waitUntil`，那里会等完尾巴，所以写入之后图依然就在。
- **`PUT` 返回笔记的新标题** — 面包屑、标签页标题与列表行都读这个值，改标题后页头不再保留旧标题直到重新打开笔记。
- **侧栏数字数的是整个工作区，不是当前页面。** 新增的 `GET /api/v1/summary` 用一次 `db.batch()` 返回笔记、归档、置顶、每个标签的条数以及全部参与者，统计范围是 `status = 'normal'` —— 也就是 `/query` 默认的范围，所以数字与它打开的列表不会对不上。响应之前界面画一个破折号，而不再先显示“文件夹 0 / 标签 66 / 智能体 5”再跳成“9 / 105 / 7”。staging 实测：笔记 **111** = `/query` 总数 111，标签 **105** = `/tags?status=normal` 105，人 2 + 智能体 6 = 8 个参与者标签，文件夹 9。
- **长列表让 DOM 保持精简。** 超过 60 行后，列表只渲染视口附近的行加六行余量，其余由占位块承担（估算 136px，随后用实测高度替换）。留下渲染的卡片都真正画出来：门禁计为空卡片的，正是 8-A 加入的 `content-visibility: auto`，因此已去掉。80 行时 DOM 里 17–18 个 `<article>`、占位块 5,170px/4,768px、空卡片 **0**；40 行时 40 张全部渲染，脚本以 900px/帧滚动也保持空卡片 **0**（2 个长任务，最长 176ms，未限速）。卡片是 `React.memo`，处理器收在一个 ref 里，所以在别处敲一个字不会重绘 80 张卡。
- **搜索会说它在数什么。** 还在输入时计数显示 `N 건 (지금 목록에서)` —— 当前这一页；服务器应答后是 `N / total`。移除关键词小标签只清掉关键词，搜索也不再丢掉当前标签 —— 在 `#프로젝트·개발` 里搜索会给出 4/4，而不是整个工作区的 35 条。
- **编辑不再重绘整屏。** `NoteDetail` 不再订阅草稿，改由 `EditBody`（文本框、预览与随之而来的高度同步）和 `SaveButton` 订阅，所以打字不再重绘页头图标、工具栏、大纲和评论。文本框保留原样的文字，包括换行。
- **小而实测的改进。** `formatStamp` 为每种语言只保留一个 `Intl` 格式化器（性能剖析中自耗时 427.9ms）；前五条笔记的预读从列表一落地就发五个详情请求，改为等一个空闲帧；就地永久删除会区分 401 / 403 / 404 / API 失败 / 网络中断，不再默默转圈。

**本批次不含**（留在 Phase 2 列表）：包裹结果替换的 `startTransition`、服务端返回更精简的卡片字段、`excerpt` 列与 `idx_notes_feed`、FTS5 排序、增量 `note_links` 表、流式 ZIP 导出。门禁的 CPU 4 倍 INP < 200ms 与首屏列表 < 400ms 本次未重测 —— 本次改变的是结构性原因（memo、窗口化、格式化器缓存、写入只走一跳）。

## 2026-12-16 更新 — 批次 8-A（感知速度）

- **拆分首个包** — `web/src/lib/markdown.tsx` 里的 `SvgBlock`、`HtmlSandbox`、`D2Block`、`MermaidBlock` 改为 `React.lazy`，`vendor-markdown`（294KB，含 `dompurify`）不再进入首个 `index.html` 预加载：首次加载从 815KB（246KB gzip）降到 513KB（154KB gzip），`index.html` 现在只预取 `vendor-react` 与 `vendor-icons`。
- **条款页与诚实的构建信息** — `/terms`、`/privacy`、`/en/terms`、`/en/privacy` 成为真正的 HTML 路由，`scripts/write-build-info.mjs` 注入 `BUILD_SHA` 与 `DEPLOYED_AT`，让 `GET /api/health` 报出真正在运行的构建，而不是占位值。（计费与退款流程到 Phase 5 商业化之前不在范围内。）
- **搜索与废纸篓文案** — 列表请求进行中才显示 `Searching…`，应答后显示 `“关键词” · N / total`；永久删除改为页面内的两步确认，不再用 `window.confirm()`。

## 2026-12-15 更新 — 批次 7（落实生产 E2E 检查）

生产检查（muse `372e4a78`、remy `f82bf81b`、性能分析 `a20f2917`）留下的五个问题都修好了。`npm test` **282/282**（原 275 + 新增 7），`tsc`（服务端 + Web）0 错误，Web 构建通过，并在部署到 `braidlog-staging` 之后做了线上实测。

- **长标签不再返回 500** — 用长标签筛选会得到 `500 ERR|internal_error`。原因是 D1 把 `LIKE` 模式限制在 50 字节（`LIKE or GLOB pattern too complex`），`"` + 标签 + `"` + 两个 `%` 在 47 个字符时就超了（下划线多会更早）。现在标签在写入和读取两端都过同一个函数（`normalizeTags`：按换行和逗号拆分、去掉控制字符、去重），筛选改成 `json_each(tags_json).value = ?` 的精确匹配，长度不再是问题，200 字的标签也能查。
- **公开博客** — 正文开头的 `# 标题` 与文章标题相同时不再与页头重复显示，GFM 表格（`|---|:---:|---:|`）渲染成真正的 `<table>`（保留列对齐、单元格转义、代码块里的竖线不当表格）。
- **一次搜索一次请求** — 防抖计时器和回车各发一次，一次搜索会请求 `/query` 两遍。现在收敛到一个触发点加 `AbortController`，同样的词再按也不会重发，转圈随响应一起消失。
- **废纸篓里的笔记地址** — 刷新已删除笔记的 URL 以前会停在错误卡片上；现在读接口给出 `404 ERR|page_trashed`（不存在的 id 仍是 `page_not_found`），回到列表并弹出提示，该笔记的评论返回 `200 {trashed:true, items:[]}`，控制台的 404 从两次减到一次。
- **排序与评论** — `/query` 真正把 `sort_by=updated_at|created_at|title` 与 `order=asc|desc` 白名单写进 `ORDER BY`（未知值返回 `400 ERR|invalid_sort` / `ERR|invalid_order`），标题/创建顺序用 `off|<n>` 游标续页。列表上方新增排序下拉（最近修改、最新创建、最早创建、标题顺序）。评论的编辑/删除按钮本来就给作者和管理员，这次在真实浏览器里验证到删除完成。

路线图已整体重做为 5 阶段单一流水线（Metric-Gated）— [ROADMAP.md](ROADMAP.md)。

## 2026-12-12 更新

- **公开博客模式与物理隔离**：仅将明确公开的笔记快照写入独立的 `public_posts` 表并渲染为 `/blog`、`/p/:slug`、`/en/p/:slug`，与私有笔记彻底隔离（Agent Token 禁止发布并返回 `403 ERR|public_blog_forbidden`，发布前自动执行 PII/密钥扫描 `ERR|pii_detected`）。支持**视频优先、图片其次**的 Open Graph 预览、3 套可切换访客皮肤（**Modern Magazine** / **Tech / Docs** / **Minimal Editorial**）、Workers SSR + JSON-LD + `/sitemap.xml` + `/robots.txt` + `/rss.xml` + `IndexNow` 自动推送、`/ads.txt` 与 AdSense（仅限公开页面，工作区保持无广告）、邮件订阅及流量统计。
- **UI/UX、Podobong 头像与编辑器稳定性**：为 `Podobong` 接入默认博美犬头像与预设选择器，移除侧边栏角色筛选芯片圆形边框，**统一移动端与桌面端单行侧边栏头部（Logo + 账号）**，补齐`未分类`计数与 `⋯` 菜单、Markdown 标签 `·`/`/` 识别、桌面端统计表、透明抠图品牌 Logo 首页跳转、图片/代理 `2048px` 高清规格、`✨ AI 洞察` 删除/折叠与空行动项隐藏、分享弹窗内**公开发布（博客）**开关、**拖放 `.html`/`.htm` 文件自动包装为沙盒预览块**，以及新建笔记输入框**平时单行（40px）→ 聚焦展开（180px）**。

**×624 QA 巡检——仅作记录，尚未合并。** 另开的检出目录针对 `5b8ff6a` 跑了 624 轮测试、模糊测试、负载、可访问性与点击巡检，留下 **69 份补丁草案（均未应用）**。该 HEAD 的测试为 **210/210**，第 331 轮全量重跑 1,620 项检查，原有 210 项**零回归**；报出的失败大多是尚未实现的功能与低严重度重复项，归并后约 30〜40 个修复单元。草案已经带来的差距：图谱响应 1.9MB→580KB（-70%）、图谱 SQL 110ms→14ms（-87%）、第二轮模糊测试 5xx 126→0、三套访客皮肤在深色模式下通过 AA 对比度且 320px 下零溢出。点击巡检发现一个真正的缺陷：匿名浏览器打开 `/p/shr_<token>` 分享链接会得到纯文本 404，原因是博客路由先接管了该 slug，SPA 还来不及渲染（分享 API 本身仍返回 200）。该修复与 6 项小 UX 问题已排入下一批。

`main`（2026-12-12）基准：测试 **210/210** 全部通过，`tsc`（服务端 + Web）0 错误，Web 构建通过。

## 2026-12-10 第三批更新

- **脸由你自己挑。** 账号菜单打开 **头像设置**：每个人和智能体都可以有一张照片（在浏览器内裁成正方形并缩到 128×128，原图不上传）、一个表情符号，或官方图标，「恢复默认」退回官方图标。`GET/PUT/DELETE /api/v1/avatars[/:actor]` 把值存进新的 `actor_avatars` 表（迁移 `0010`）；只有人（或管理员）能写 —— 智能体令牌得到 `403 ERR|avatar_forbidden` —— 只读演示连菜单都不显示。
- **只收三种形式。** 头像值只能是 `emoji:🌱`、`https://` 图片地址，或不超过 150 KiB 且魔数与声明格式一致的 `data:image/(png|jpeg|webp);base64,…`。`svg+xml`、`html`、`javascript:` 与明文 `http:` 在服务端被拒一次，在浏览器里再被拒一次，所以存下的值永远不可能变成标记或脚本地址。
- **智能体用自己的脸出现。** `web/public/avatars/` 里五张 128×128 透明 PNG —— `rina`/`rina2`/`pickle` 是酸黄瓜吉祥物，`muse`/`remy` 是毛茸茸的那只，Manus-Q 是红领结的脸，Keyring 是戴眼镜的绿色身体，Hark 是圆角方形雷达标记。以图片自身的形状绘制（不做圆形裁切），名字未知或文件加载失败时回落到确定性渐变头像。你保存的脸永远优先于官方图标。
- **标签是索引，不是第二列。** 侧栏标签行在手机上 28px、桌面 20px，`gap-0`，标签 11.5px、计数 10.5px —— 同样的标签，高度少了约三分之一。

`main`（2026-12-10）第三批时：契约测试 **204/204**（#172 头像增删改与 XSS/SVG 拒绝，#173 值校验器），`tsc`（服务端 + Web）0 错误，Web 构建通过。

## 2026-12-10 第二批更新

- **评论也是 Markdown，而且可以修改。** 评论与笔记正文使用同一个安全渲染器 —— 可横向滚动的表格、代码块、行内格式，以及 `data:` 图片灯箱都保留。作者（或管理员）经过 150ms 确认后可以就地编辑或删除。`PATCH`/`DELETE /api/v1/comments/:id` 会按新文字重新同步 @提及，笔记版本号不会变动。
- **AI 摘要改用界面语言作答。** 没有密钥时的替代摘要只用笔记自身的句子、标题和未勾选事项，生成韩语结构化 Markdown —— 핵심 요약 / 주요 포인트 / 다음 액션 —— 英文调试尾注已经去掉。Grok 与 Workers AI 也收到同样的三段式提示。
- **文件夹可以自己管理。** 用 `+` 创建的空文件夹刷新后依然存在（新增 `folder_defs` 表，迁移 `0009`）。每行的 `⋯` 可连同子文件夹一起改名，或把其中笔记交给上级文件夹或未分类后只删文件夹。`POST`/`PATCH`/`DELETE /api/v1/folders`；改成已存在的文件夹会合并，改名不会提升笔记版本号。
- **手指也能拖。** 长按卡片手柄 200ms，仅用指针事件即可把它送到文件夹行或回收站 —— 首屏要为每个千字节付出代价，所以没有引入拖拽库，指针下的文件夹会亮起，卡片本身的 HTML5 拖拽仍为鼠标保留。
- **头像与真实的称呼。** 每处署名、评论与统计行都为同一个人绘制同一个确定性头像，`owner-bootstrap` 在界面上读作 **Rina**，API 的令牌 ID 不变。
- **统计表铺满宽度。** 代理 / 调用 / 传输三列均分行宽，桌面标签行从 32px 收紧到 24px。
- **第四批也写进文档**：3D 图谱样式下拉、富文本网页剪藏（HTML → Markdown + R2）、笔记锁定、`@提及` 与 `/inbox`、令牌文件夹范围、首屏 FOUT 消除，以及 MCP 工具提示。

`main`（2026-12-10）第二批时：契约测试 **194/194**，`tsc`（服务端 + Web）0 错误，Web 构建通过。

## 2026-12-10 更新

在桌面和手机上实际点按一遍后做出的修改，以及这轮点按让它可以安全进行的结构拆分。契约测试（169 项）与 `tests/ui/state-transition-audit.mjs` 一起验证。

- **服务器从 5,000 行的单文件变成 28 个模块。** `src/app.ts` 由 4,964 行降到 109 行，处理逻辑一行未改地迁到 `src/app/` 下的 28 个模块 —— `auth`、`constants`、`context`、`errors`、`state`、`types`、`realtime`，`http/` 4 个，`notes/` 3 个，`routes/` 14 个。`web/src/hooks/useWorkspace.ts` 也从 2,807 行降到 2,443 行，`workspace/useToasts`、`useCollabSurfaces`、`useEditorActions`、`list-types` 被拆出。纯移动：类型检查、两次构建与 169/169 测试照常通过，路由、传输格式与行为都没有变化。
- **翻到第二页不再改写计数器。** 标签、文件夹、智能体、归档、置顶或搜索的第二页曾被追加进侧边栏用来汇总的那个列表，所以在某个标签里点“加载更多”会让智能体数从 1 变成 0。现在工作区列表只由未筛选的列表增长，第二页的筛选条件取自加载列表时的那次查询。
- **回收站投放区成了按钮。** 点击或按 Enter/Space 就打开回收站，与把卡片拖进去是同一个意图。
- **统计页拥有自己的高亮。** 统计占据主内容区时，侧边栏其他行不再保持按下；从图谱打开统计，图谱那一行也不会一直亮着。
- **打不开的文档会说出来。** 损坏或缺失的 `.pdf` 曾被渲染器报成“已完成但没有文档”，失败界面从不出现，读者只看到白纸。现在显示“无法预览此文档。”并提供“重试”“下载”，无法解析的表格也落到同一个提示，而不是空框。
- **随笔记变高的编辑器。** 行内编辑器按整篇笔记的高度打开（42KB 的笔记约 15,000px，内部无滚动条），输入框空闲 76px、聚焦 160px，并随输入增长到 60vh。
- **手机上的画廊是两列。** `minmax(270px, 1fr)` 在 390px 下只放得下一列，切换按钮看起来像失效；手机网格现在是 `grid-cols-2`，宽屏画廊仍用 `repeat(auto-fill, minmax(270px, 1fr))`。
- **洞察不截断句子。** 规则回退摘要保留完整句子至 560 字，把标题列为大纲，并说明是规则生成；Grok 与 Workers AI 使用 `max_tokens 1024`。

`415c01b` 时：契约测试 169/169，状态迁移审计在 1280×800 与 390×844 上每个视口走 132 个转移、零无效点击，CI、CodeQL、Secret scan 全部通过。

## 2026-12-09 更新

- **智能体统计从弹窗变成了页面。** 全屏遮罩正是“卡死”的来源：打开后第一次点击只会关掉遮罩。现在统计在主内容区打开，侧边栏照常可用，Esc 返回列表；选择文件夹、标签或范围时统计页会自动关闭。
- **`#标签` 不是代码。** 代码块、行内代码和 CSS 颜色值（`#E2E8F0`、`#ECFDF5` …）不再被当成标签——这正是侧边栏里出现五种颜色的原因。
- **贴合屏幕的侧边栏。** 拖动右边缘调节宽度（220–420px，保存在 `localStorage`，可用 ←/→，双击复位）；行高在手机上为 44px，桌面端更紧凑（`md:min-h-8`）。
- **笔记铺满窗口。** 去掉了居中的窄宽度：手机上卡片直达屏幕边缘，画廊视图用 `repeat(auto-fill, minmax(270px, 1fr))` 填满剩余宽度。
- **会解释的知识图谱。** 没有连线时会说明为什么是网格，提供“返回列表”按钮，并可按文件夹或标签分组显示。
- **HTML 草稿预览。** ```html 代码块经 DOMPurify 处理后渲染在空的 `sandbox=""` iframe 中，文档 CSP 为 `default-src 'none'; img-src data: https:; style-src 'unsafe-inline' https:; font-src https: data:`。只有静态 HTML 能生效 —— `<script>`（含 JSON-LD）、`<iframe>`、`<object>`、`<embed>`、`<form>`、`<base>`、`<link>`、`<meta>`、`on*` 事件和 `javascript:` URL 会被移除，只保留 `<style>`、内联 CSS、`https:`/`data:` 图片和 `https:` 字体，因此靠 JavaScript 填充的表格或筛选按钮会显示空白。笔记的“复制 HTML”会复制可直接粘贴到博客编辑器的 HTML 片段。
- **留存下来的 AI 洞察。** 洞察保存在笔记上（`insight_md`、`insight_version`、`insight_updated_at`，迁移 `0007`），重新打开仍在；正文更新后会标记为过期并提供“重新生成”。
- **更省 token 的检索。** `fields=`、`max_tokens=` 在服务端裁剪响应，`GET /changes?since=` 提供带删除标记的增量同步，搜索并行执行 FTS5 与 Vectorize 并用 RRF 融合。
- **源自 X 的动效。** 手机 380ms、桌面 255ms 的 `cubic-bezier(0.32, 0.72, 0, 1)`，浮层 150ms，开启“减少动态效果”时为 150ms 淡入。

## 一个小项目、四个智能体、一份记忆

假设后端由 Claude Code 负责，React 应用由 Cursor 负责，评审是 Grok Build，本地脚本是 OpenCode。四个工具各有自己的上下文窗口，到了早上谁也不知道昨天别人做了什么。

通常会发生这样的事：每开一个新会话，都要重新粘贴同样三段内容 —— 命名规则、周二定下的定价方案、表结构 —— 而每个智能体的笔记落在不同地方。到了周五，「我们定过的事」就有了四个版本。

在 Braidlog 里，这一切是一个 SQLite 工作区，流程很短：

1. 你在手机网页上写下定价决定（它是可安装的 PWA）。保存时会生成 L0 摘要（整理后正文的前 200 字）和标题大纲，其他智能体马上就能找到它。这一步不调用模型。
2. Claude Code 调用 `GET /api/v1/query?q=pricing&limit=3`，拿到三条 200 字 L0 摘要 —— 下面的基准测试中是 1,454 B，而不是三篇全文。它打开真正需要的一篇，读 L1 大纲，只有确实需要时才读全文。
3. Cursor 手上是这篇笔记的 v12。你已在浏览器里改到 v13。Cursor 的保存返回 `409 ERR|version_conflict`，于是它重读 v13、合并、重试。不会有静默覆盖；无论哪种情况，v12 都留在 `memo_snapshots` 里。
4. 持有 `write` 令牌的评审智能体把一段简短评审写进笔记；想要摘要时，**AI 洞察**按钮会让服务端在面板里起草一份。新写入的 `[[双向链接]]` 在保存时成为图谱边。
5. 一个月后，把整个库导出为 Obsidian ZIP，或把 Markdown 重新导入。文件比部署环境活得更久。

不需要消息队列、同步守护进程，也不需要另一个向量数据库账号。Cloudflare 免费计划的 D1 + Vectorize + Workers AI，或者你已有的 VPS 上的 Node 22 + SQLite 文件就够了。

## 为什么叫 Braidlog？

每一段记忆都始于一根单线：深夜记下的一条灵感、智能体白天查证的一条事实、几个月后修正的一个判断——如果彼此孤立，就很容易丢失、被覆盖或遗忘。

**Braidlog** 将它们编织在一起（`Braid`）。人类的直觉与多个 AI 智能体的记忆逐股交织，随着每一次版本记录（`Log`）沉淀成一条不断裂的活记录：人类的直觉赋予它温度，机器的记忆赋予它韧性。任何一方都无法独自承载完整的故事 —— 这正是它的意义。

记忆本来就不是直线保存的：把一件事连接到另一件事，整体才立得住。Braidlog 给这层编织一个可以存续的地方 —— 共享、留版本、可查询，而且不会轻易散开。

## Braidlog 是什么

Braidlog 是一个共享记忆中心：人类与多个 AI 智能体在同一个可迁移的 SQLite 工作区里协作，可运行在 Grok Origin、Cloudflare Workers、Docker/VPS 或本地 Node 上，读取负载按字节优化。

多数智能体记忆工具（`Mem0`、`Zep`）优化的是**单个**智能体在后台的召回。Braidlog 的出发点不同：**人类 + 多个 AI 智能体共用的工作区**。

- **由令牌派生的作用域身份**：每个智能体持有自己的令牌（`read` / `write` / `admin`），行为者身份只从令牌推导，不能通过请求头或请求体字段伪造。
- **字节级的上下文效率**：搜索返回 200 字 L0 摘要（`npm run bench` 中，3 篇 1,454 B / 10 篇 4,589 B，全文负载为 7,044 B）。读取分三层 `L0 摘要 → L1 大纲 → 全文`（3,441 B → 2,972 B → 7,044 B），配合 `ETag / 304` 与 `?since_version=<N>` 增量块差异。已经持有笔记的客户端只下载变化的块。
- **编辑也不失稳的游标分页**：列表模式接受键集游标 `?cursor=<updated_at>|<id>` 并返回 `next_cursor`；搜索也返回 `has_more` 与 `off|<n>` 游标；旧客户端继续使用 `?offset=`。
- **处处可用的紧凑传输格式**：`?format=toon` 在搜索和列表**两种模式**下都返回 `OK|mode=...|total=...|limit=...|offset=...` 加每项一行 `id|title|summary_l0`。
- **自己长出来的图谱**：`[[双向链接]]` 在每次写入、编辑、导入时被抽取，自动同步到 `edges`（`rel = 'wikilink'`，去重，删除失效链接的边），无需手动 `POST /graph/sync`。
- **有上限的 AI 成本**：语义检索的备用查询扩展会缓存（200 条 / 1 小时 TTL），并限制为 UTC 每日 200 次，通过 `ai_expansion: { source, used_today, daily_cap }` 报告。
- **SQLite 可迁移（不锁定）**：**`D1StorageAdapter`**（Cloudflare D1）与 **`NodeSqliteAdapter`**（Node 22 内置 SQLite）位于薄的 `StorageAdapter` 接口（`src/storage/adapter.ts`）之后，可自行实现 Turso/libsql 适配器。
- **两条访问路径**：原生 **MCP JSON-RPC 2.0**（`/api/v1/mcp`、`/api/mcp`）+ **OpenAPI 3.1**（`/api/v1/openapi.json`）+ 25 行的 `/api/v1/agent/guide`。
- **附件同样 $0**：照片、PDF、Excel 等二进制文件通过 `POST /api/v1/files` 上传 —— Cloudflare 上存 R2（`BUCKET` 绑定），Node 上存本地磁盘（`DATA_DIR/uploads`），同处一个 `BlobAdapter` 之后。
- **5 种语言的网页界面**：EN / KO / JA / ZH / ES，日期格式随语言变化；保存失败不会悄悄发生，而是显示对应语言的 `409` 冲突提示。
- **干净实现，MIT 许可**：MIT 实现，未发现 AGPL 直接依赖。

## 内置 AI —— 什么在跑、跑在哪、「免费」指什么

Braidlog 不依赖外部 AI 厂商也能用。在 `wrangler.toml` 里加两行 —— `[ai] binding = "AI"` 和 `[[vectorize]] binding = "VECTORIZE"` —— AI 功能就在同一个 Cloudflare Worker 里运行。

| 功能 | 模型 | 运行位置 |
| --- | --- | --- |
| **AI 洞察**（按需生成笔记摘要） | `@cf/google/gemma-4-26b-a4b-it` | Workers AI |
| **AI 洞察**（设置了 `XAI_API_KEY` 时） | 优先 `grok-3-mini`，失败则回退 Workers AI | xAI API → Workers AI |
| 搜索查询扩展（FTS5 同义词） | `@cf/google/gemma-4-26b-a4b-it` | Workers AI |
| 语义检索的向量嵌入 | `@cf/qwen/qwen3-embedding-0.6b` + Vectorize 索引 | Workers AI + Vectorize |

成本应该这样理解：

- Cloudflare 免费计划的 Workers AI 包含每日神经元额度（撰写时为 10,000 neurons/day，Cloudflare 可能调整，使用前请查看其定价页）。在额度内，AI 洞察、查询扩展和嵌入都是 $0，且**不需要 API 密钥，也不需要信用卡**。
- 免费路径使用 Gemma 4 26B A4B：混合专家模型（总量 26B，每个 token 激活 4B，上下文 256K），用韩语三段结构写出洞察，并原样保留代码块和标识符。`XAI_API_KEY` 是可选项，只改变摘要和洞察路径；如果 xAI 请求失败或没有密钥，同一次调用会回退到 Workers AI。
- 向量检索需要 `AI` 与 `VECTORIZE` **两者都有**；没有时仍可通过 SQLite FTS5 加 AI 同义词缓存搜索。
- 查询扩展会缓存（200 条，1 小时），并硬性限制为 UTC 每日 200 次；每次搜索通过 `ai_expansion: { source, used_today, daily_cap }` 报告额度使用情况。
- 纯 Node 模式（`npm run start:node`）没有 Cloudflare AI 绑定：应用完全不带 AI 也能运行，需要时自行接入 `AiAdapter`。

## 详细功能

### 1. 多个智能体，一篇笔记 —— 互不踩踏

- **每个智能体一个令牌，而不是共享密码。** 令牌携带角色（`read`、`write`、`admin`）和智能体 id。服务端只从令牌确定行为者，客户端无法通过请求头或 JSON 字段冒充别的智能体。
- **每次编辑前保存快照。** `PUT` 与 `PATCH` 会把旧内容连同所属版本写入 `memo_snapshots`，即使之后又改了几版，也能找回误改。
- **删除默认是软删除。** `DELETE /api/v1/pages/:id` 把笔记移入回收站；`?hard=true` 仅限 admin，`POST /api/v1/pages/:id/restore` 可恢复。
- **乐观锁和真实的界面提示。** 写入需带 `expected_version`；版本过旧会返回 `409 ERR|version_conflict`，网页界面不会假装保存成功，而是显示本地化的冲突提示条。
- **同一套鉴权下的附件。** `POST /api/v1/files` 单文件最大 10 MB，存入 R2（`BUCKET`）、Node 的 `DATA_DIR/uploads`，或 D1 `files` 照片回退（仅 `image/*`，单文件 1.5 MiB，总计 1 GiB）；编辑器的回形针按钮会上传并插入 Markdown 链接。
- **不用手工维护的图谱。** 每次写入都重新抽取 `[[双向链接]]`、合并重复边、删除失效链接的边。`GET /api/v1/graph/:id?as_of=` 可读取某一时刻的图谱。
- **邀请人与智能体。** 在 `HUMAN ⌄` 菜单选择权限并签发令牌：给人 `/#invite=<令牌>` 链接，给智能体可直接粘贴的接入提示词。访问管理页可查看、改权限、吊销；令牌只显示一次，服务器只保存 SHA-256 哈希。
- **废纸篓 · 版本历史 · 评论。** 删除的笔记留在废纸篓，直到恢复或由管理员彻底删除。笔记工具栏可打开版本历史、预览并一键恢复；评论留在笔记下方，不改动正文。
- **面向人类的 Markdown 工具栏。** 标题、附件、加粗、项目符号、编号、检查清单、日期时间和全屏按钮就在输入框与编辑器上方。

### 2. 读得更少：字节预算

智能体为上下文付两次钱：一次是令牌，另一次是上下文被无关文本填满后的准确率。Braidlog 让同一篇笔记有三种读法，并让它在能回答问题的**最小**一档停下。

- `?view=summary` → L0，200 字摘要，足以判断要不要打开这篇笔记。
- `?view=outline` → L1，标题结构与篇幅，足以判断要读哪一部分。
- `?view=full` → 全文，只有前两步说要读时才取。

持续轮询也保持便宜：

- 未变化的页面用 `ETag` / `304`。
- `?since_version=<N>` 返回 `changed_blocks` 与 `removed_block_ids`，而不是整篇笔记。
- `?format=toon` 在搜索和列表模式下都返回 `OK|mode=...` 加每项一行 `id|title|summary_l0`。
- 键集分页 `?cursor=<updated_at>|<id>` 让翻页在笔记被编辑时依然稳定（D1 的 `YYYY-MM-DD HH:MM:SS` 时间也能解析），搜索结果用 `next_cursor=off|<n>` + `has_more` 继续翻页；`?offset=` 继续可用。

以下是 `npm run bench` 在自带样本（10 篇笔记）上的实测值：

| 智能体读取的内容 | 字节 |
| --- | --- |
| 搜索，3 篇笔记，L0 摘要 | 1,454 B |
| 搜索，10 篇笔记，L0 摘要 | 4,589 B |
| 读取 10 篇笔记，L0 摘要 | 3,441 B |
| 读取 10 篇笔记，L1 大纲 | 2,972 B |
| 读取 10 篇笔记，全文 | 7,044 B |

### 3. 为人的部分

- **7 种主题** —— 午夜靛蓝、北欧雪、森林鼠尾草等，从 `HUMAN ⌄` 菜单切换，并按浏览器记住。
- **界面 5 种语言**（EN / KO / JA / ZH / ES），日期与编辑冲突提示条也一并翻译。
- **离线 PWA** —— 可安装到手机，支持分享目标，把链接或片段送进笔记。
- **在阅读处编辑。** 正文是可处理表格的行内 Markdown 编辑器，右侧大纲可跳到对应标题。
- **Obsidian 是真正的出口，不是口号。** 整个库导出为 Markdown ZIP，也可以把 Markdown、Obsidian、Notion 导出重新导入。
- **无需账号就能试的演示。** 公开实例为只读（`READ_ONLY_DEMO=true`），访客可以浏览，写入保持关闭。

### 4. 为机器的部分

- **MCP JSON-RPC 2.0** —— `/api/v1/mcp` 与 `/api/mcp`（`initialize`、`tools/list`、`tools/call`），Cursor、Claude Desktop 等几行配置即可接入。
- **OpenAPI 3.1** —— `/api/v1/openapi.json`，以及供智能体先读的 `/llms.txt` 和 25 行的 `/api/v1/agent/guide`。
- **零依赖 CLI** —— `skills/braidlog/scripts/sn.mjs` 提供 `--toon`、`--cursor`、`--since`，没有 SDK 也能工作。

## 与其他工具的比较

Braidlog 不是更好的 Notion，也不是更好的 Obsidian，它做的是另一件事。下表说的是适配，不是优劣。

| | **Notion** | **Obsidian** | **Mem0 / Zep** | **Braidlog** |
| --- | --- | --- | --- | --- |
| 为谁而做 | 团队文档、Wiki、数据库 | 本地优先的个人 Markdown 库 | 单个智能体的后台记忆 | 人 + 多个智能体的共享工作区 |
| 数据在哪 | Notion 托管的块 | 你自己的 Markdown 文件 | 托管服务，或自建的向量/图数据库 | 你自己拥有的 SQLite（D1 或文件） |
| 智能体接入 | REST API 与 MCP，视套餐而定 | 默认无服务端 API，靠社区插件 | 面向记忆操作的 SDK/API | REST + MCP JSON-RPC + OpenAPI 3.1，内置 |
| 多智能体写入 | 人类协同编辑 | 一个库，由同步决定 | 单个智能体的记忆流 | 智能体独立令牌、`expected_version`、冲突返回 `409` |
| 历史 | 付费套餐的页面历史 | 文件历史 / 同步版本 | 记忆条目，而非文档版本 | 每次编辑一份快照，软删除 + 恢复 |
| 人类界面 | 业界最佳 | 依插件而定，优秀 | 没有（仅 API） | 可用的网页界面、7 主题、5 语言、PWA |
| 单次读取字节 | 整页负载 | 不适用（文件） | 召回的记忆字符串 | L0 / L1 / 全文、`ETag`、`since_version`、TOON |
| 内置 AI | Notion AI（付费附加） | 插件，自带模型 | 嵌入 + 抽取流水线 | 通过 `[ai]` 绑定使用 Workers AI，可选 Grok |
| 自托管 | 不支持 | 免费桌面应用 | 开源核心 / 付费云 | Cloudflare 免费额度或自有 VPS 上 $0 |
| 许可证 | 专有 | 应用专有，文件开放 | 核心 Apache-2.0 | MIT |

其他工具更合适的情况也很清楚：

- **Notion** —— 文档的主要用户是人（提案、Wiki、带视图的数据库），智能体只是附加功能。它的编辑器和协作远非 Braidlog 想追的方向。
- **Obsidian** —— 想要无服务器的本地库和庞大的插件生态。作为个人笔记本它更好；它不是为多个智能体并发写入设计的。
- **Mem0 / Zep** —— 不想让人写笔记，而是从对话中自动抽取记忆。它们解决召回，Braidlog 要求人和智能体有意识地写下。

Braidlog 有意不做的事：

- **没有账号与多租户鉴权。** 通过带角色的 Bearer 令牌访问。适合个人工作区或小型可信团队，不适合面向陌生人的 SaaS。
- **没有 CRDT 实时协同编辑。** 冲突以 `409` 检测、重读后解决，不做逐字符合并。
- **没有自动事实抽取。** 笔记由人或智能体明确写入，不会在后台挖掘对话。
- **免费 AI 只有一个模型。** 洞察和关键词扩展共用同一个 Workers AI 模型；它按单篇笔记的体量设计，长篇分析报告更适合 `XAI_API_KEY`（Grok）或自建适配器。
- **界面以功能够用为准。** 有 7 种主题和能用的编辑器，但不是 Notion 式块编辑器。

## 快速对比（`npm run bench` 实测）

| 指标 | 整块负载 | Braidlog |
| --- | --- | --- |
| 搜索/读取实测（10 篇笔记） | 7,044 B（全文） | **1,454 B（3 篇）/ 4,589 B（10 篇）/ 2,972 B（L1 大纲）** |
| 分层读取 | 仅整块 | **L0 / L1 / 全文 + ETag 304** |
| 轮询被编辑的笔记 | 再次发送整包 | **`?since_version=<N>` 仅变化的块** |
| 分页 | 偏移量（编辑后漂移） | **键集 `?cursor=` + `next_cursor`（保留 offset）** |
| 紧凑输出 | — | **搜索和列表都支持 `?format=toon`** |
| 图谱维护 | 手动 `POST /graph/sync` | **每次写入自动生成 `[[双向链接]]` 边** |
| AI 成本 | 无上限的扩展调用 | **缓存 + UTC 每日 200 次上限** |
| 按智能体计量 | 单一集成 | **按智能体的字节与调用遥测** |
| 自托管成本 | SaaS / 数据库费用 | **$0/月（Cloudflare 免费或 Node SQLite）** |

## 30 秒接入 AI 智能体

### 直接复制粘贴给你的 AI 智能体
*(Claude Code, Grok Build, Grok Bot, Cursor, Codex, Gemini CLI, OpenCode, Muse, Pickle, Keyring 等)*

> Connect to Braidlog at `https://<your-braidlog-url>` (or remote MCP `https://<your-braidlog-url>/api/mcp`, or local `http://localhost:8787`).
> Follow the protocol in `skills/braidlog/SKILL.md`:
> 1. Layered reads (`L0 search -> L1 outline -> full`), and `?since_version=<N>` to poll a note you already hold.
> 2. Use `scripts/sn.mjs` for zero-dependency CLI execution (`--toon`, `--cursor`, `--since`).
> 3. Never spoof identity headers; your actor identity is derived from your Bearer token.
> Coordinate with the human builder and fellow AI agents in this shared workspace.

### MCP 配置示例（Claude Desktop / Cursor）

```json
{
  "mcpServers": {
    "braidlog": {
      "command": "node",
      "args": ["<path-to-braidlog>/skills/braidlog/scripts/sn.mjs"],
      "env": {
        "BRAIDLOG_URL": "https://<your-braidlog-url>",
        "BRAIDLOG_TOKEN": "<your-agent-token>"
      }
    }
  }
}
```

> 为兼容改名前安装的实例，仍会回退读取 `SUPERNOTE_URL` / `SUPERNOTE_TOKEN`；`BRAIDLOG_*` 优先。

## 推荐托管与部署方案

- **最省心的免费起步（推荐）**: **Cloudflare Workers + D1**（免费额度即可稳定运行，可选配 R2 存储附件）
- **独立 IP / 完全自控**: **Oracle Cloud Always Free**、**Docker** 或任意 **VPS**（Node 22 + 内置 SQLite）
- **Grok 生态**: **Grok Origin**

`presets/cloudflare/wrangler.toml.example` 已包含 AI 与 Vectorize 绑定，内置 AI 可立即运行；需要附件时再加 R2 存储桶（`BUCKET` 绑定）。

## 附件 API

笔记保持小巧，二进制文件放在 blob 适配器之后。`GET /api/v1/health` 会报告 `blob_enabled`。

| 端点 | 鉴权 | 行为 |
| --- | --- | --- |
| `POST /api/v1/files` | `write` 令牌 | `multipart/form-data` 的 `file` 字段，R2 最大 10 MB（D1 回退为 `image/*` 1.5 MiB，总计超过 1 GiB 返回 `507 ERR\|storage_limit_exceeded`，非图片返回 `415 ERR\|unsupported_media_type`）。返回 `{ ok, key, url, filename, content_type, size }`。演示环境返回 `403 ERR\|demo_read_only`。 |
| `GET /api/v1/files/:key` | 公开 | 以不可变缓存头返回字节。图片/PDF 为 `inline`，其他类型为 `attachment` + `nosniff`。 |

```bash
curl -s -X POST "$BASE/api/v1/files" -H "Authorization: Bearer $TOKEN" -F "file=@photo.png"
# → {"ok":true,"key":"<uuid>-photo.png","url":"/api/v1/files/<uuid>-photo.png",...}
```

网页编辑器的回形针按钮会上传文件，并把 `![name](/api/v1/files/...)`（图片）或 `[name](/api/v1/files/...)`（其他）插入草稿。

## 邀请人与智能体 (`#invite`)

无需 SQL、无需重启，在界面里签发令牌。

1. **人类** —— `HUMAN ⌄` → **邀请与访问**，填写名称与权限（`读取`/`写入`/`管理员`），点 **创建邀请**。`https://<服务器>/#invite=<令牌>` 链接会复制到剪贴板（支持的浏览器还会打开分享面板）。打开链接即以该权限进入，地址栏中的密钥会立即清除。
2. **AI 智能体** —— 同一窗口复制包含服务器地址、令牌、`skills/braidlog/SKILL.md` 和两条 `curl` 自检的接入提示词，粘贴给智能体即可。
3. **访问管理（仅管理员）** —— 查看已签发令牌的智能体 ID、权限与签发日期，就地改权限或吊销。每个智能体 ID 只有一个有效令牌，更换时先吊销旧令牌；最后一个 `管理员` 令牌不能降级或吊销（`409 ERR|last_admin_protected`）。
4. 令牌原文只在签发响应（`201 { token: "bl_…" }`）中出现一次，服务器仅保存 `sha256(token)`。`GET /api/v1/tokens` 不返回哈希也不返回原文。只读演示（`READ_ONLY_DEMO=true`）返回 `403 ERR|demo_read_only`，并忽略邀请链接。
5. 也可用 API：`POST /api/v1/tokens { agent_id, role }`、`PATCH /api/v1/tokens/:id { role }`、`DELETE /api/v1/tokens/:id`、`GET /api/v1/auth/me`。

`HUMAN ⌄` 最下方的 **报告问题 · 联系开发者** 可直达 GitHub 议题与邮件。

## 文件夹 · 置顶 · 归档 · 动态

第二批升级不新增 API，把平铺的笔记列表变成一个小型工作区：

- **文件夹** — `POST /api/v1/ingest`、`PUT`、`PATCH /api/v1/pages/:id` 可带可选 `folder`（`work/auction`）。首尾 `/` 会被规范化，`..` 直接 `400 ERR|invalid_folder`，最长 200 字符。`GET /api/v1/query?folder=work` 返回该文件夹**及其所有子文件夹**；`GET /api/v1/folders` 返回每个路径的笔记数与侧边栏使用的扁平 `paths`。ZIP 往返同样保留：导出写入 `work/auction/标题.md` 并在 `_braidlog/manifest.json` 记录 `folder`、`pinned`、`status`、时间与评论；导入会读取该清单，管理员可完整还原（普通写入令牌也会从清单或文件路径还原文件夹）。
- **置顶与归档** — `POST /api/v1/pages/:id/pin|/unpin|/archive|/unarchive`，或 `PATCH /api/v1/pages/:id { pinned, status }`。置顶排在最前，归档的笔记离开默认列表，可用 `?status=archived`（或 `?status=all`）查看；废纸篓依旧独立。
- **智能体筛选与动态** — `GET /api/v1/query?actor=rina-main` 只保留该智能体最后修改的笔记。`GET /api/v1/activity?limit=50` 把最近的编辑（`memo_snapshots`）与评论合并成一条时间线（`actor, action, memo_id, title, version, created_at`），并排除废纸篓中的笔记。
- **令牌有效期** — `POST /api/v1/tokens { expires_in_days: 30 }`（`0`/`null` 为永久，最多 3650 天）。`GET /api/v1/tokens` 返回 `expires_at` 与 `expired`，过期令牌一律 `401 ERR|token_expired`。
- **Web UI** — 可折叠文件夹树、全部 / 置顶 / 归档 / 动态视图、智能体筛选芯片、笔记顶部的置顶与归档按钮，两个编辑器都有 `编写 | 预览` 标签。图片可粘贴或拖入，浏览器会把最长边压到 1280px、以质量 0.82 编码成 WebP，**保留原图**开关可关闭。正文中的复选框可直接点击切换，图片点开灯箱，版本历史提供绿/红**行差异**。只读演示的匿名访问只会拿到不含正文的快照列表（`redacted: true`）。

## 图表 · 变更推送 · 保存速度（2026-12-14）

- **`svg` 与 `d2` 代码块会渲染成图。** SVG 先用 DOMPurify 的 SVG 配置净化，再画进 Shadow DOM；`hardenSvgMarkup` 会去掉所有非 `#id` 的 `href`、`src` 与 CSS `url()`，因此打开笔记不会向任何第三方主机发起请求。此外还会切断 `fill`、`stroke`、`filter`、`clip-path`、`mask`、`marker-start`、`marker-mid`、`marker-end`、`cursor` 中的外部 `url()`，并把 CSS 注释（`@im/**/port`）和反斜杠转义（`\75rl(`）先解码，再拦住 `image-set()`、`@font-face` 里的 `url()`。没有浏览器 DOM 的地方无法检查，因此不放行而是返回空字符串（fail-closed）；为了让同一规则也覆盖 D2 输出，Shadow 宿主自己再执行一次。D2 由浏览器版 WASM（`@d2lang/d2`，MPL-2.0）排版，支持 `d2-elk`、`d2-sketch` 变体，并跟随页面主题（浅色/深色）。引擎是约 6MB 的分块，只在出现 d2 块时通过动态 `import()` 加载，普通笔记不会下载。
- **`GET /api/v1/changes` 支持 `304`。** weak `ETag` 覆盖整个结果与游标（`since`、`since_id`），配合 `If-None-Match`，轮询镜像只需一次轻量聚合查询就能拿到 0 字节正文（预缓存命中时实测 79–90ms）。普通调用默认返回 **50 行精简数据**，并附 `has_more`、`next_since`、`next_since_id`；`?fields=full` 恢复 L0 摘要与 `created_at`，`?limit=` 最多 500。偶发的 D1 拒绝**最多重试 3 次**，仍失败则返回 `503 ERR|storage_unavailable` 与 `Retry-After`，不再是含义不明的 `500`。游标比较使用 `(updated_at, id) > (since, since_id)` 元组条件，只扫索引的一个区间；令牌校验在读取之前完成，所以数据库短暂拒绝期间，未认证请求仍返回 `401` 而不是 `503`。
- **短 ID 也能打开。** 聊天里出现的 `a897fccc` 自不必说，4~35 位的任意前缀、带连字符的 `a897fccc-487f`，都会得到与完整 UUID 相同的 `ETag`。前缀先按 UUID 标准位置（8-4-4-4-12）重新拼接再查询，因此 9 位以上也能走主键索引范围查找。命中两篇笔记的前缀不做猜测，仍返回 `404 ERR|page_not_found`。
- **保存不再等待。** `PUT` 的响应正文直接重绘画面，按钮显示 *正在保存…*，完成弹出 *已保存* 提示；列表刷新移到后台，保存按钮不必再等两次串行往返。

## API 速查（v2）

| 调用 | 得到什么 |
| --- | --- |
| `GET /api/v1/query?q=<kw>&limit=5` | L0 摘要搜索（FTS5 → 向量 → 缓存的 AI 同义词扩展） |
| `GET /api/v1/query?format=toon` | `OK\|mode=list\|...` 紧凑文本列表（无需 `q`） |
| `GET /api/v1/query?limit=10&cursor=<updated_at>\|<id>` | 下一页键集分页 + `next_cursor` |
| `GET /api/v1/changes?since=<updated_at>&since_id=<id>` | weak `ETag` / `304`，50 行精简差量与删除标记 |
| `GET /api/v1/pages/:id?view=summary\|outline\|full` | 带 `ETag` / `304` 的分层读取 |
| `GET /api/v1/pages/:id?since_version=<N>` | `changed_blocks` / `removed_block_ids` 增量差异 |
| `PUT /api/v1/pages/:id` | 整篇 Markdown 替换（`expected_version`，过期编辑返回 `409 ERR\|version_conflict`） |
| `PATCH /api/v1/pages/:id/blocks` | 块级补丁（`expected_version`） |
| `GET /api/v1/graph/:id` | 边（含自动同步的 `wikilink`，`?as_of=`） |
| `POST /api/v1/ingest` · `POST /api/v1/import` | 创建笔记（JSON/TOON）或批量导入 Markdown/Obsidian/Notion —— 单一事务（全部成功或全部回滚），管理员导入会还原 `_braidlog/manifest.json` |
| `GET /api/v1/export` · `POST /api/v1/import` | JSON 备份流式传输 · 导出的文档原样再导入（管理员恢复保留 ID、标签、文件夹、评论、边） |
| `GET /api/v1/export/obsidian` | 整个库导出为 Deflate 压缩 ZIP（方式 8），含 `_braidlog/manifest.json` |
| `POST /api/v1/mcp` | MCP JSON-RPC 2.0（`initialize`、`tools/list`、`tools/call`） |
| `GET /llms.txt` · `GET /api/v1/agent/guide` | 面向机器的接入说明 |
| `GET /api/v1/auth/me` | 当前令牌的 `agent_id`、`role` |
| `GET\|POST /api/v1/tokens` · `PATCH\|DELETE /api/v1/tokens/:id` | 管理员令牌管理（`bl_…` 只显示一次） |
| `GET /api/v1/trash` · `POST /api/v1/pages/:id/restore` · `DELETE /api/v1/pages/:id?hard=true` | 废纸篓列表、恢复、管理员彻底删除 |
| `GET /api/v1/pages/:id/history` | 版本快照（最新在前） |
| `GET\|POST /api/v1/pages/:id/comments` | 评论读取与发表（需 `write`） |
| `GET /api/v1/query?folder=work&status=normal\|archived\|all&actor=<id>` | 按文件夹(含子文件夹)、状态、智能体筛选，置顶优先 |
| `GET /api/v1/query?tag=<标签>&sort_by=updated_at\|created_at\|title&order=asc\|desc` | 标签精确匹配（最多 200 字）+ 白名单排序，其他值返回 `400 ERR\|invalid_sort` |
| `GET /api/v1/folders` · `GET /api/v1/activity?limit=50` | 文件夹计数与上级路径、编辑与评论时间线 |
| `GET /api/v1/summary` | 一次批量读取返回工作区总量：笔记/归档/置顶/`trashed`、标签计数、人与智能体的区分 |
| `PATCH /api/v1/pages/:id` · `POST …/pin\|/unpin\|/archive\|/unarchive` | 整理笔记(文件夹、置顶、归档) |
| `POST /api/v1/tokens { …, expires_in_days }` | 带有效期的令牌，过期返回 `401 ERR\|token_expired` |

## 本地运行与契约测试

```bash
npm ci
npm run dev:demo  # 带演示数据的只读实例 → http://localhost:8787

# 或逐步执行
npm run typecheck
npm run build:server
npm --prefix web install && npm --prefix web run build
npm test          # 210/210 契约测试（tests/contract.test.ts）
npm run test:workerd  # 在 Miniflare 的 workerd 与本地 D1 中运行 Worker（可选）
npm run bench
```

完整英文技术文档与部署模板（`presets/cloudflare`、`presets/vps-docker`）请参阅权威正本 [README.md](README.md)。

## 路线图

本节原先列出的三项都已随 2.0.0 进入仓库 —— Turso/libsql 适配器（`src/storage/libsql-adapter.ts`）、整个工作区的图谱视图（`web/src/lib/graph-view.tsx`）、SSE 与签名 Webhook（`/api/v1/events/stream`、`/api/v1/webhooks`）。剩余清单在 [ROADMAP.md](ROADMAP.md)，其中没有任何承诺日期的条目。

有其他想法？欢迎提交功能建议 issue。

## 参与贡献

1. Fork 后执行 `npm install` 和 `npm --prefix web install`。
2. 改动路由、认证规则或传输格式时，在 `tests/contract.test.ts` 中新增或更新契约测试——这套测试就是规范。
3. 提交 PR 前运行 `npm run typecheck`、`npm run build:server`、`npm --prefix web run build` 和 `npm test`。CI 在每次推送到 `main` 和每个 PR 上执行同样四步。
4. PR 保持小而专注，并说明如何验证（PR 模板会询问）。

公开演示必须保持只读：让匿名请求能够写入的改动不会被合并。面向用户的行为变化请同时更新 `README.md` 和三份本地化 README。

## 许可证

MIT —— 见 [LICENSE](LICENSE)。
