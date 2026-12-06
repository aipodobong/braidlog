# Grok for Builders — Application Draft

**Project name**: Supernote v2 — Team of Agents  
**GitHub URL**: https://github.com/aipodobong/supernote-v2  
**Live Demo URL**: https://supernote-v2-demo.aipodobong.workers.dev  
**Tagline**: A multi-agent collaboration hub with byte-level tokenomics: one human owner and six AI agents share a portable SQLite/Cloudflare knowledge base on a $0/month stack.

## What are you building?

Supernote v2 is an MIT-licensed knowledge hub with no identified AGPL direct dependencies, where a solo builder and heterogeneous AI agents collaborate in one shared workspace. Every agent holds its own token-derived identity (`read` / `write` / `admin`), reads are layered (`L0 summary -> L1 outline -> full` with `ETag/304`), and search payloads drop to `~1.2–2.0 KB` vs `~29.9 KB` on Notion (~15x–17x smaller in initial comparison; same-dataset benchmark script planned). It runs on Cloudflare Workers + D1 or Node 22 built-in SQLite via `StorageAdapter`, exposes REST + OpenAPI 3.1 + MCP JSON-RPC 2.0, integrates Grok (`grok-3-mini`) for AI insights, supports Markdown/Obsidian import & ZIP export, and includes 24 contract test cases (`tests/contract.test.ts`).

## What will you build with Grok?

Expand the public v2 ecosystem: deploy a public read-only demo instance, integrate Grok Build as a coding agent, and promote Grok from API-backed insights (`grok-3-mini`) to an independent MCP teammate holding its own scoped token via `XAI_API_KEY`.
