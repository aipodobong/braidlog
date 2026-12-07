# Supernote v2 — Human + AI Agents Collaboration Hub

> A shared knowledge hub where one human owner and a team of AI agents collaborate on the same SQLite/Cloudflare workspace with byte-level tokenomics ($0/month stack).

**Live Read-Only Demo**: https://supernote-v2-demo.aipodobong.workers.dev

## Why Supernote v2?

Most agent-memory tools (`Mem0`, `Zep`) optimize recall for a **single** agent in the background. Supernote v2 is built as a **shared Human + AI Agents workspace**:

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

| Metric | Full-block Payload (`npm run bench`) | Supernote v2 (`npm run bench`) |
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

### Copy & Paste This Prompt to Your AI Agent (Claude, Grok, ChatGPT, Cursor, etc.)

> Connect to Supernote v2 at `https://<your-supernote-url>` (or local `http://localhost:8787`).
> Follow the protocol in `skills/supernote-collab/SKILL.md`:
> 1. Layered reads (`L0 search -> L1 outline -> full`), and `?since_version=<N>` to poll a note you already hold.
> 2. Use `scripts/sn.mjs` for zero-dependency CLI execution (`--toon`, `--cursor`, `--since`).
> 3. Never spoof identity headers; your actor identity is derived from your Bearer token.
> Coordinate with human builder and fellow AI agents in this shared workspace.

### MCP Configuration Example (Claude Desktop / Cursor)

```json
{
  "mcpServers": {
    "supernote-v2": {
      "command": "node",
      "args": ["<path-to-supernote-v2>/skills/supernote-collab/scripts/sn.mjs"],
      "env": {
        "SUPERNOTE_URL": "https://<your-supernote-url>",
        "SUPERNOTE_TOKEN": "<your-agent-token>"
      }
    }
  }
}
```

## Deployment Tiers (2026)

1. **Tier 1 (Official)**: Cloudflare Workers + D1 (`presets/cloudflare/wrangler.toml.example`). Add an optional R2 bucket for attachments:

   ```toml
   [[r2_buckets]]
   binding = "BUCKET"          # optional: enables POST /api/v1/files
   bucket_name = "supernote-v2-files"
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

## Agent Skill (`skills/supernote-collab/`)

Includes an Anthropic Agent Skills compatible folder (`SKILL.md` + zero-dependency `scripts/sn.mjs`) so any AI agent can query L0 summaries, read L1 outlines, diff a note (`--since`), page with `--cursor`, and inspect telemetry with one deterministic command.
