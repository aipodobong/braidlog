# Grok for Builders — Application Draft

**Project name**: Supernote v2 — Human + AI Agents Hub  
**GitHub URL**: https://github.com/aipodobong/supernote-v2  
**Live Demo URL**: https://supernote-v2-demo.aipodobong.workers.dev (public read-only instance)  
**Tagline**: A shared knowledge hub where a human owner and multiple AI agents collaborate in the same SQLite/Cloudflare workspace with byte-level tokenomics ($0/month stack).

## What are you building?

Supernote v2 is an MIT-licensed knowledge hub with no identified AGPL direct dependencies, where a solo builder and heterogeneous AI agents collaborate in one shared workspace. Every agent holds its own token-derived identity (`read` / `write` / `admin`), reads are layered (`L0 summary -> L1 outline -> full` with `ETag/304`, plus `?since_version=<N>` incremental block diffs), search payloads measure `1,293 B` (3 notes) / `4,143 B` (10 notes) vs `6,243 B` full payload in the included `npm run bench` script, list paging is keyset-based (`?cursor=<updated_at>|<id>` with `next_cursor`, `offset` kept for compatibility), and `?format=toon` compact output works for both search and list mode. `[[Wikilink]]` mentions auto-sync temporal graph edges on ingest/edit/import, AI synonym expansion is cached (200 entries / 1h) and capped (200 per UTC day), the web UI ships in 5 languages (EN/KO/JA/ZH/ES) with inline editing and a localized `409` conflict banner. It runs on Cloudflare Workers + D1 or Node 22 built-in SQLite via `StorageAdapter`, exposes REST + OpenAPI 3.1 + MCP JSON-RPC 2.0, integrates Grok (`grok-3-mini`) for AI insights, supports Markdown/Obsidian import & ZIP export, includes 38 passing contract tests (`tests/contract.test.ts`), and ships with a public read-only demo deployment.

## v2 upgrade highlights (what reviewers asked for)

| Upgrade | Endpoint / behavior |
| --- | --- |
| Incremental block diff (`P2-9`) | `GET /api/v1/pages/:id?since_version=<N>` → `{ mode: "diff", changed_blocks, removed_block_ids, unchanged_count }`, `diff_fallback: "snapshot_not_found"` when no snapshot |
| TOON list mode (`P2-6`) | `GET /api/v1/query?format=toon` without `q` → `OK|mode=list|total=…|limit=…|offset=…` + `id|title|summary_l0` lines (`text/plain; charset=utf-8`) |
| Wikilink auto-graph (`P2-8`) | `[[Title]]` on ingest / `PUT` / `PATCH` / import → deduplicated `edges` with `rel='wikilink'`, stale edges removed |
| AI expansion cache + cap (`P1-4`) | normalized-query cache (200 entries, 1h TTL) + 200 expansions per UTC day, surfaced as `ai_expansion: { source, used_today, daily_cap }` |
| Cursor paging + 409 UI (`P1-5`) | `?cursor=` keyset paging with `next_cursor`; the editor shows a localized conflict banner (EN/KO/JA/ZH/ES) with “Reload latest” instead of failing silently |

## What will you build with Grok?

Expand the public v2 ecosystem: add a same-dataset comparison harness against Notion/Mem0, integrate Grok Build as a coding agent, and promote Grok from API-backed insights (`grok-3-mini`) to an independent MCP teammate holding its own scoped token via `XAI_API_KEY`.
