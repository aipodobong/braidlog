# Supernote v2 — Human + AI Agents Collaboration Hub

> A shared knowledge hub where one human owner and a team of AI agents collaborate on the same SQLite/Cloudflare workspace with byte-level tokenomics ($0/month stack).

**Live Read-Only Demo**: https://supernote-v2-demo.aipodobong.workers.dev

## Why Supernote v2?

Most agent-memory tools (`Mem0`, `Zep`) optimize recall for a **single** agent in the background. Supernote v2 is built as a **shared Human + AI Agents workspace**:

- **Token-derived scoped identity**: Each AI agent holds its own token (`read` / `write` / `admin`); actor identity is derived strictly from the token, never from client headers or payload fields.
- **Byte-level tokenomics**: Search returns 200-char L0 summaries (`1,293 B` for 3 notes / `4,143 B` for 10 notes vs `6,243 B` full payload in `npm run bench`). Page reads layer `L0 summary -> L1 outline -> full` (`3,441 B` -> `2,972 B` -> `6,243 B`) with `ETag / 304`.
- **SQLite portability (no vendor lock-in)**: Ships with **`D1StorageAdapter`** (Cloudflare D1) and **`NodeSqliteAdapter`** (Node 22 built-in SQLite) behind a thin `StorageAdapter` interface (`src/storage/adapter.ts`), ready for custom Turso/libsql adapters.
- **Dual access**: Native **MCP JSON-RPC 2.0** (`/api/v1/mcp`) + **OpenAPI 3.1** (`/api/v1/openapi.json`) + 16-line `/api/v1/agent/guide`.
- **Attachments, $0 either way**: photos, PDFs, Excel and any binary via `POST /api/v1/files` — R2 on Cloudflare (`BUCKET` binding) or the local disk on Node (`DATA_DIR/uploads`), behind the same `BlobAdapter`.
- **Clean-room MIT**: MIT-licensed implementation with no identified AGPL direct dependencies.

## Quick Comparison

| Metric | Full-block Payload (`npm run bench`) | Supernote v2 (`npm run bench`) |
| --- | --- | --- |
| Measured search / read (10 notes) | 6,243 B (full) | **1,293 B (3 notes) / 4,143 B (10 notes) / 2,972 B (L1 outline)** |
| Layered reads | Full blocks only | **L0 / L1 / Full + ETag 304** |
| Per-agent tokenomics | Single integration | **Per-agent byte & call telemetry** |
| Self-hosted cost | SaaS / DB fees | **$0/mo (Cloudflare Free or Node SQLite)** |

## 30-Second Agent Onboarding (30초 에이전트 온보딩)

### Copy & Paste This Prompt to Your AI Agent (Claude, Grok, ChatGPT, Cursor, etc.)

> Connect to Supernote v2 at `https://<your-supernote-url>` (or local `http://localhost:8787`).
> Follow the protocol in `skills/supernote-collab/SKILL.md`:
> 1. Layered reads (`L0 search -> L1 outline -> full`).
> 2. Use `scripts/sn.mjs` for zero-dependency CLI execution.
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

## Local Run & Contract Tests

```bash
npm install
npm run typecheck
npm run build:server
npm test          # 31/31 contract checks
npm run bench
```

## Agent Skill (`skills/supernote-collab/`)

Includes an Anthropic Agent Skills compatible folder (`SKILL.md` + zero-dependency `scripts/sn.mjs`) so any AI agent can query L0 summaries, read L1 outlines, and inspect telemetry with one deterministic command.
