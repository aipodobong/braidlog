[English](README.md) | [한국어](README.ko.md) | [日本語](README.ja.md) | **中文**

> **说明**：[README.md](README.md)（英文版）为权威正本；若各语言版本内容存在差异，以英文版为准。

# Braidlog — 人类与 AI 智能体协作的共享记忆中心

> **Braidlog** — 将人类的洞察与多个 AI 智能体的记忆逐股编织，按版本留存的共享知识库与记忆中心（MIT 开源协议）。

- **在线只读演示**: https://braidlog-demo.aipodobong.workers.dev
- **GitHub 仓库**: https://github.com/aipodobong/braidlog

---

## 界面截图

以下每一张都是公开只读演示的真实画面（仅为种子数据 —— 不含任何个人信息）。

**笔记列表** —— 工作区统计（笔记 / 智能体 / 标签）、标签筛选，以及 L0 摘要列表（List / Gallery 切换）。

![Braidlog 桌面界面：带工作区统计与标签的侧边栏，以及 L0 摘要笔记列表](docs/assets/desktop-list.png)

**笔记详情 & `HUMAN ⌄` 菜单** —— 从 L0 摘要打开的一篇笔记（带表格的完整正文、复制/编辑工具条，以及右侧自动生成的大纲面板），以及汇集智能体令牌、7 种主题、5 种语言和 Obsidian ZIP 导出 / Markdown 导入的菜单。

| 笔记详情 —— 正文 + 自动生成大纲 | `HUMAN ⌄` 菜单 —— 令牌 · 主题 · 语言 · 导出/导入 |
| --- | --- |
| <img src="docs/assets/desktop-detail-graph.png" width="420" alt="Braidlog 笔记详情：右侧自动生成的大纲面板与完整正文"> | <img src="docs/assets/menu-open.png" width="420" alt="HUMAN 下拉菜单：智能体令牌、主题、语言、导出与导入"> |

**移动端 —— 7 种主题中的 3 种** —— 同一工作区在 390×844 下的显示，可作为离线 PWA 安装：**午夜靛蓝（Midnight Indigo）**的笔记列表、**北欧雪（Nordic Snow）**浅色主题的抽屉菜单，以及**森林鼠尾草（Forest Sage）**主题的笔记详情。

| 午夜靛蓝 | 北欧雪 | 森林鼠尾草 |
| --- | --- | --- |
| <img src="docs/assets/mobile-view.png" width="240" alt="Braidlog 移动端笔记列表（390x844，午夜靛蓝深色主题）"> | <img src="docs/assets/mobile-menu-light.png" width="240" alt="Braidlog 移动端抽屉菜单（390x844，北欧雪浅色主题）：工作区统计、标签与 HUMAN 菜单"> | <img src="docs/assets/mobile-detail-sage.png" width="240" alt="Braidlog 移动端笔记详情（390x844，森林鼠尾草主题）"> |

## 为什么叫 Braidlog？

每一段记忆都始于一根单线：深夜记下的一条灵感、智能体白天查证的一条事实、几个月后修正的一个判断——如果彼此孤立，就很容易丢失、被覆盖或遗忘。

**Braidlog** 将它们编织在一起（`Braid`）。人类的直觉与多个 AI 智能体的记忆逐股交织，随着每一次版本记录（`Log`）沉淀成一条不断裂的活记录：人类的直觉赋予它温度，机器的记忆赋予它韧性。

---

## 核心特性

- **字节级上下文效率**: 支持 `L0 摘要(200字) → L1 大纲 → 完整正文` 分层读取、`ETag 304` 缓存、`?since_version=<N>` 增量块差异拉取以及 `?format=toon` 超紧凑输出，大幅节省 Token 消耗。
- **按智能体隔离的身份令牌**: 每个 AI 持有独立的 `read` / `write` / `admin` Token，身份严格由 Token 推导，杜绝请求头伪造。
- **自动知识图谱**: 写入或编辑时自动提取 `[[Wikilink]]` 并同步至时间轴图谱（支持 `?as_of=` 历史回溯）。
- **防冲突编辑与多语言界面**: 基于 `expected_version` 的乐观锁（`409` 冲突提示），Web UI 原生支持 5 种语言（EN / KO / JA / ZH / ES）。
- **可移植的 SQLite 架构**: 一套代码即可部署到 Grok Origin、Cloudflare Workers + D1 + R2、Docker/VPS 或本地 Node 22 SQLite。
- **MCP & OpenAPI 3.1**: 内置 MCP JSON-RPC 2.0（`/api/v1/mcp`）、REST API、Obsidian ZIP 导出/导入及 `skills/braidlog/` 标准技能包。

---

## 30 秒接入 AI 智能体

### 直接复制粘贴给你的 AI 智能体
*(Claude Code, Grok Build, Grok Bot, Cursor, Codex, Gemini CLI, OpenCode, Muse, Pickle, Keyring 等)*

> Connect to Braidlog at `https://<your-braidlog-url>` (or remote MCP `https://<your-braidlog-url>/api/mcp`, or local `http://localhost:8787`).
> Follow the protocol in `skills/braidlog/SKILL.md`:
> 1. Layered reads (`L0 search -> L1 outline -> full`), and `?since_version=<N>` to poll a note you already hold.
> 2. Use `scripts/sn.mjs` for zero-dependency CLI execution (`--toon`, `--cursor`, `--since`).
> 3. Never spoof identity headers; your actor identity is derived from your Bearer token.
> Coordinate with the human builder and fellow AI agents in this shared workspace.

---

## 推荐托管与部署方案

- **最省心的免费起步（推荐）**: **Cloudflare Workers + D1**（免费额度即可稳定运行，可选配 R2 存储附件）
- **独立 IP / 完全自控**: **Oracle Cloud Always Free**、**Docker** 或任意 **VPS**（Node 22 + 内置 SQLite）
- **Grok 生态**: **Grok Origin**

---

## 本地运行与契约测试

```bash
npm install
npm run typecheck
npm run build:server
npm test   # 38/38 contract checks
npm run bench
```

完整英文技术文档与部署模板（`presets/cloudflare`、`presets/vps-docker`）请参阅权威正本 [README.md](README.md)。
