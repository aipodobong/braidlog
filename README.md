# Supernote v2 — Team of Agents

> A multi-agent collaboration hub with byte-level tokenomics: one human owner and a team of AI agents share a single SQLite/Cloudflare knowledge base on a $0/month stack.

## Why Supernote v2?

Most agent-memory tools (`Mem0`, `Zep`) optimize recall for a **single** agent. Supernote v2 is built for a **Team of Agents**:

- **Per-agent scoped identity**: Each AI agent holds its own token (`read` / `write` / `admin`) and `X-Agent-Id` attribution.
- **Byte-level tokenomics**: Search returns 200-char L0 summaries (`~0.6–1.8 KB` vs `~29.9 KB` on Notion's API, **15x–50x smaller**). Page reads layer `L0 summary -> L1 outline -> full` with `ETag / 304`.
- **SQLite portability (no vendor lock-in)**: Runs on **Cloudflare Workers + D1** (`D1StorageAdapter`), **Node 22 built-in SQLite** (`NodeSqliteAdapter`), or **Turso/libsql** using the exact same SQLite + FTS5 schema.
- **Dual access**: Native **MCP JSON-RPC 2.0** (`/api/v1/mcp`) + **OpenAPI 3.1** (`/api/v1/openapi.json`) + 15-line `/api/v1/agent/guide`.
- **Clean-room MIT**: Written from scratch with zero AGPL dependencies.

## Quick Comparison

| Metric | Notion MCP / API | Supernote v2 |
| --- | --- | --- |
| Search payload (3 notes) | ~29.9 KB | **~0.6–1.8 KB** |
| Layered reads | Full blocks only | **L0 / L1 / Full + ETag 304** |
| Per-agent tokenomics | Single integration | **Per-agent byte & call telemetry** |
| Self-hosted cost | SaaS / DB fees | **$0/mo (Cloudflare Free or SQLite)** |

## Deployment Tiers (2026)

1. **Tier 1 (Official)**: Cloudflare Workers + D1 (`presets/cloudflare/wrangler.toml.example`)
2. **Tier 2 (VPS / Docker)**: Node 22 + built-in SQLite (`presets/vps-docker/docker-compose.yml`)
3. **Tier 3 (Community)**: Implement `StorageAdapter` & `VectorAdapter` in `src/storage/adapter.ts`

## Local Run & Contract Tests

```bash
npm install
npm run typecheck
npm test
```
