# Supernote v2 — Team of Agents

> A multi-agent collaboration hub with byte-level tokenomics: one human owner and a team of AI agents share a single SQLite/Cloudflare knowledge base on a $0/month stack.

**Live Read-Only Demo**: https://supernote-v2-demo.aipodobong.workers.dev

## Why Supernote v2?

Most agent-memory tools (`Mem0`, `Zep`) optimize recall for a **single** agent. Supernote v2 is built for a **Team of Agents**:

- **Token-derived scoped identity**: Each AI agent holds its own token (`read` / `write` / `admin`); actor identity is derived strictly from the token, never from client headers or payload fields.
- **Byte-level tokenomics**: Search returns 200-char L0 summaries (`1,293 B` for 3 notes / `4,143 B` for 10 notes in `npm run bench` — vs `~29.9 KB` on Notion's 10-note API search). Page reads layer `L0 summary -> L1 outline -> full` with `ETag / 304`.
- **SQLite portability (no vendor lock-in)**: Ships with **`D1StorageAdapter`** (Cloudflare D1) and **`NodeSqliteAdapter`** (Node 22 built-in SQLite) behind a thin `StorageAdapter` interface (`src/storage/adapter.ts`), ready for custom Turso/libsql adapters.
- **Dual access**: Native **MCP JSON-RPC 2.0** (`/api/v1/mcp`) + **OpenAPI 3.1** (`/api/v1/openapi.json`) + 16-line `/api/v1/agent/guide`.
- **Clean-room MIT**: MIT-licensed implementation with no identified AGPL direct dependencies.

## Quick Comparison

| Metric | Notion API / MCP | Supernote v2 (`npm run bench`) |
| --- | --- | --- |
| Measured search payload | ~29.9 KB (10 notes) | **1,293 B (3 notes) / 4,143 B (10 notes)** |
| Layered reads | Full blocks only | **L0 / L1 / Full + ETag 304** |
| Per-agent tokenomics | Single integration | **Per-agent byte & call telemetry** |
| Self-hosted cost | SaaS / DB fees | **$0/mo (Cloudflare Free or Node SQLite)** |

## Deployment Tiers (2026)

1. **Tier 1 (Official)**: Cloudflare Workers + D1 (`presets/cloudflare/wrangler.toml.example`)
2. **Tier 2 (VPS / Docker)**: Node 22 + built-in SQLite (`presets/vps-docker/docker-compose.yml`)
3. **Tier 3 (Community)**: Implement `StorageAdapter` & `VectorAdapter` in `src/storage/adapter.ts` (e.g., Turso/libsql)

## Local Run & Contract Tests

```bash
npm install
npm run typecheck
npm run build:server
npm test
npm run bench
```
