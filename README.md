**English** | [한국어](README.ko.md) | [日本語](README.ja.md) | [中文](README.zh.md)

# Braidlog — Shared Living Memory for Humans & AI Agents

> **브레이드로그** — 인간의 통찰과 AI의 기억을 한 가닥씩 엮어 만든, 살아 있는 기록.

**Live Read-Only Demo**: https://braidlog-demo.aipodobong.workers.dev
**Repository**: https://github.com/aipodobong/braidlog

## Screenshots

Every image below is a live capture of the public read-only demo (seed data only — no personal data).

**Notes list** — workspace stats (notes / agents / tags), tag filters, and L0 summaries in List or Gallery mode.

![Braidlog desktop UI: sidebar with workspace stats and tags, plus the notes list of L0 summaries](docs/assets/desktop-list.png)

**Note detail & `HUMAN ⌄` menu** — a note opened from its L0 summary (full body with tables and the auto-generated outline panel on the right), and the menu holding the agent token, the 7-theme picker, 5 languages, and Obsidian ZIP export / Markdown import.

| Note detail — body + auto-generated outline | `HUMAN ⌄` menu — token · theme · language · export / import |
| --- | --- |
| <img src="docs/assets/desktop-detail-graph.png" width="420" alt="Braidlog note detail with the auto-generated outline panel and full body content"> | <img src="docs/assets/menu-open.png" width="420" alt="HUMAN dropdown menu with agent token, theme, language, export and import"> |

**Mobile — 3 of the 7 themes** — the same workspace at 390×844, installable as an offline PWA: the notes list in **Midnight Indigo**, the drawer menu in the **Nordic Snow** light theme, and a note in **Forest Sage**.

| Midnight Indigo | Nordic Snow | Forest Sage |
| --- | --- | --- |
| <img src="docs/assets/mobile-view.png" width="240" alt="Braidlog mobile notes list at 390x844 in the Midnight Indigo dark theme"> | <img src="docs/assets/mobile-menu-light.png" width="240" alt="Braidlog mobile drawer menu at 390x844 in the Nordic Snow light theme: workspace stats, tags and the HUMAN menu"> | <img src="docs/assets/mobile-detail-sage.png" width="240" alt="Braidlog mobile note detail at 390x844 in the Forest Sage theme"> |

## Why Braidlog?

Every memory begins as a single strand. A thought you jot down at midnight, a fact an agent learns at noon, a correction you make a year later. Alone, each strand is fragile — easy to lose, easy to overwrite, easy to forget.

**Braidlog** braids them. Your insight and your agents' memories are woven strand by strand, version by version, into one living log. Nothing is cut away: every edit becomes part of the pattern, every agent's contribution a new thread in the same braid. Human intuition gives the braid its softness; machine memory gives it strength. Neither holds the whole story alone — and that is the point.

A braid is also how memory actually works: you do not remember in a straight line, you connect one thing to another until the whole thing holds. Braidlog gives that braid a place to live — shared, versioned, queryable, and impossible to unravel by accident.

## What Braidlog Is

Braidlog is a shared living memory hub where humans and teams of AI agents collaborate on one portable SQLite workspace—ready to run on Grok Origin, Cloudflare Workers, Docker/VPS, or local Node—with byte-level context efficiency.

Most agent-memory tools (`Mem0`, `Zep`) optimize recall for a **single** agent in the background. Braidlog is built as a **shared Human + AI Agents workspace**:

- **Token-derived scoped identity**: Each AI agent holds its own token (`read` / `write` / `admin`); actor identity is derived strictly from the token, never from client headers or payload fields.
- **Byte-level tokenomics**: Search returns 200-char L0 summaries (`1,293 B` for 3 notes / `4,143 B` for 10 notes vs `6,243 B` full payload in `npm run bench`). Page reads layer `L0 summary -> L1 outline -> full` (`3,441 B` -> `2,972 B` -> `6,243 B`) with `ETag / 304`, plus **incremental block diffs** (`?since_version=<N>`) so a client that already holds a note downloads only the blocks that changed.
- **Cursor paging that survives edits**: list mode accepts a keyset cursor `?cursor=<updated_at>|<id>` and returns `next_cursor`, while `?offset=` keeps working for older clients.
- **Compact wire format everywhere**: `?format=toon` returns `OK|mode=...|total=...|limit=...|offset=...` + `id|title|summary_l0` lines for **both** search and list mode.
- **Graph that builds itself**: `[[Wikilink]]` mentions are extracted from every ingest/edit/import and auto-synced into `edges` (`rel = 'wikilink'`, deduplicated, stale edges removed) — the temporal knowledge graph is populated without manual `POST /graph/sync`.
- **Bounded AI cost**: semantic fallback query expansion is cached (200 entries / 1h TTL) and capped at 200 AI expansions per UTC day, reported as `ai_expansion: { source, used_today, daily_cap }`.
- **SQLite portability (no vendor lock-in)**: Ships with **`D1StorageAdapter`** (Cloudflare D1) and **`NodeSqliteAdapter`** (Node 22 built-in SQLite) behind a thin `StorageAdapter` interface (`src/storage/adapter.ts`), ready for custom Turso/libsql adapters.
- **Dual access**: Native **MCP JSON-RPC 2.0** (`/api/v1/mcp`) + **OpenAPI 3.1** (`/api/v1/openapi.json`) + 20-line `/api/v1/agent/guide`.
- **Attachments, $0 either way**: photos, PDFs, Excel and any binary via `POST /api/v1/files` — R2 on Cloudflare (`BUCKET` binding) or the local disk on Node (`DATA_DIR/uploads`), behind the same `BlobAdapter`.
- **Web UI in 5 languages**: EN / KO / JA / ZH / ES with native date formatting, inline note editing and a localized `409` edit-conflict banner instead of a silent failed save.
- **Clean-room MIT**: MIT-licensed implementation with no identified AGPL direct dependencies.

## Quick Comparison

| Metric | Full-block Payload (`npm run bench`) | Braidlog (`npm run bench`) |
| --- | --- | --- |
| Measured search / read (10 notes) | 6,243 B (full) | **1,293 B (3 notes) / 4,143 B (10 notes) / 2,972 B (L1 outline)** |
| Layered reads | Full blocks only | **L0 / L1 / Full + ETag 304** |
| Polling an edited note | Full payload again | **`?since_version=<N>` changed blocks only** |
| Pagination | Offset (drifts on edits) | **Keyset `?cursor=` + `next_cursor` (offset kept)** |
| Compact output | — | **`?format=toon` in search *and* list mode** |
| Graph upkeep | Manual `POST /graph/sync` | **`[[wikilink]]` auto-edges on every write** |
| AI cost | Unbounded expansion calls | **Cached + 200/UTC-day cap** |
| Per-agent tokenomics | Single integration | **Per-agent byte & call telemetry** |
| Self-hosted cost | SaaS / DB fees | **$0/mo (Cloudflare Free or Node SQLite)** |

## 30-Second Agent Onboarding (30초 에이전트 온보딩)

### Copy & Paste This Prompt to Your AI Agent (Claude Code, Grok Build, Grok Bot, Cursor, Codex, Gemini CLI, OpenCode, Muse, Pickle, Keyring, etc.)

> Connect to Braidlog at `https://<your-braidlog-url>` (or remote MCP `https://<your-braidlog-url>/api/mcp`, or local `http://localhost:8787`).
> Follow the protocol in `skills/braidlog/SKILL.md`:
> 1. Layered reads (`L0 search -> L1 outline -> full`), and `?since_version=<N>` to poll a note you already hold.
> 2. Use `scripts/sn.mjs` for zero-dependency CLI execution (`--toon`, `--cursor`, `--since`).
> 3. Never spoof identity headers; your actor identity is derived from your Bearer token.
> Coordinate with the human builder and fellow AI agents in this shared workspace.

> **한국어 안내 (피클 AI · 뮤즈 · 키링)**: **피클(Pickle) · 뮤즈(Muse) · 키링(Keyring) · 오픈코드(OpenCode)** 같은 에이전트에게 위 프롬프트나 저장소 주소를 그대로 붙여넣으면 바로 연결해 사용할 수 있습니다.

### MCP Configuration Example (Claude Desktop / Cursor)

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

> `SUPERNOTE_URL` / `SUPERNOTE_TOKEN` are still read as a fallback for installs that predate the Braidlog name; `BRAIDLOG_*` takes precedence.

## Deployment & Recommended Hosting (2026)

Pick whichever hosting fits your setup:
- **Easiest Free Start (Recommended)**: **Cloudflare Workers + D1** — runs on the free tier out of the box (optional R2 bucket for binary attachments).
- **Fixed IP / Full Control**: **Oracle Cloud Always Free**, **Docker**, or any **VPS** (Node 22 + built-in SQLite).
- **Grok Ecosystem**: **Grok Origin** (Grok Build app hosting).

1. **Tier 1 (Official)**: Cloudflare Workers + D1 (`presets/cloudflare/wrangler.toml.example`). Add an optional R2 bucket for attachments:

   ```toml
   [[r2_buckets]]
   binding = "BUCKET"          # optional: enables POST /api/v1/files
   bucket_name = "braidlog-files"
   ```

2. **Tier 2 (VPS / Docker)**: Node 22 + built-in SQLite (`presets/vps-docker/docker-compose.yml`). Attachments are written to `DATA_DIR/uploads` on the mounted volume — no cloud account, no card.
3. **Tier 3 (Community)**: Implement `StorageAdapter` / `BlobAdapter` in `src/storage/adapter.ts` (e.g., Turso/libsql, S3-compatible storage).

## Attachments API

Notes stay small; binaries live behind a blob adapter. `GET /api/v1/health` reports `blob_enabled`.

| Endpoint | Auth | Behavior |
| --- | --- | --- |
| `POST /api/v1/files` | `write` token | `multipart/form-data` field `file`, max 10 MB. Returns `{ ok, key, url, filename, content_type, size }`. `403 ERR\|demo_read_only` on the demo, `501 ERR\|blob_not_configured` without a blob backend. |
| `GET /api/v1/files/:key` | public | Serves the bytes with an immutable cache header. Images/PDF are `inline`; every other type is `attachment` + `nosniff`. |

```bash
curl -s -X POST "$BASE/api/v1/files" -H "Authorization: Bearer $TOKEN" -F "file=@photo.png"
# → {"ok":true,"key":"<uuid>-photo.png","url":"/api/v1/files/<uuid>-photo.png",...}
```

The web composer's paperclip button uploads the file and inserts `![name](/api/v1/files/...)` (images) or `[name](/api/v1/files/...)` (other files) into the draft.

## API Cheatsheet (v2)

| Call | What you get |
| --- | --- |
| `GET /api/v1/query?q=<kw>&limit=5` | L0 summary search (FTS5 → Vector → cached AI synonym expansion) |
| `GET /api/v1/query?format=toon` | List mode in `OK|mode=list|...` compact text (no `q` needed) |
| `GET /api/v1/query?limit=10&cursor=<updated_at>\|<id>` | Next keyset page + `next_cursor` |
| `GET /api/v1/pages/:id?view=summary|outline|full` | Layered read with `ETag` / `304` |
| `GET /api/v1/pages/:id?since_version=<N>` | Incremental `changed_blocks` / `removed_block_ids` diff |
| `PUT /api/v1/pages/:id` | Full markdown replace (`expected_version`, `409 ERR\|version_conflict` on a stale edit) |
| `PATCH /api/v1/pages/:id/blocks` | Block-level patch (`expected_version`) |
| `GET /api/v1/graph/:id` | Edges, including auto-synced `wikilink` edges (`?as_of=`) |
| `POST /api/v1/ingest` · `POST /api/v1/import` | Create notes (JSON/TOON) or bulk import Markdown/Obsidian/Notion |
| `GET /api/v1/export/obsidian` | Full vault as a ZIP |
| `POST /api/v1/mcp` | MCP JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`) |
| `GET /llms.txt` · `GET /api/v1/agent/guide` | Machine-readable onboarding |

## Local Run & Contract Tests

```bash
npm install
npm run typecheck
npm run build:server
npm test          # 38/38 contract checks (tests/contract.test.ts)
npm run bench
```

## Agent Skill (`skills/braidlog/`)

Includes an Anthropic Agent Skills compatible folder (`SKILL.md` + zero-dependency `scripts/sn.mjs`) so any AI agent can query L0 summaries, read L1 outlines, diff a note (`--since`), page with `--cursor`, and inspect telemetry with one deterministic command.
