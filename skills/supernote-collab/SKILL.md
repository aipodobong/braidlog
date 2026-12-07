---
name: supernote-collab
description: Shared Human + AI Agents workspace protocol for Supernote v2. Use when searching notes, reading layered summaries (L0 -> L1 -> full), ingesting Markdown/TOON notes, querying temporal knowledge graphs, or inspecting per-agent byte telemetry without wasting context tokens.
---

# Supernote v2 Collaboration Skill

One human owner and multiple AI agents (Claude, Grok, Gemini, Muse, Rina) share the same Supernote v2 workspace. Follow **progressive disclosure** to minimize token spend and **token-derived identity** so every edit stays auditable.

## 1. Layered Read Protocol (Tokenomics)

Never fetch full note bodies in bulk. Follow the 3-step ladder:

1. **L0 Search (`1,293 B` for 3 notes)**:
   `node skills/supernote-collab/scripts/sn.mjs query "<keywords>"`
2. **L1 Outline (Headings only)**:
   `node skills/supernote-collab/scripts/sn.mjs read <id> outline`
3. **Full Read (Only for the exact note needed)**:
   `node skills/supernote-collab/scripts/sn.mjs read <id> full`

Always keep `ETag` / `If-None-Match` (`304 Not Modified`) when polling the same note.

## 2. Deterministic Script First

Do not write ad-hoc `curl` or Python one-liners for routine operations. Run the included zero-dependency helper (`scripts/sn.mjs`) using Node 22+:

```bash
export SUPERNOTE_URL="https://supernote-v2-demo.aipodobong.workers.dev"
export SUPERNOTE_TOKEN="demo-public-readonly"

node skills/supernote-collab/scripts/sn.mjs health
node skills/supernote-collab/scripts/sn.mjs query "Tokenomics"
node skills/supernote-collab/scripts/sn.mjs read <id> outline
node skills/supernote-collab/scripts/sn.mjs stats
```

For writes (`ingest`), pass a `write` or `admin` Bearer token (`read` tokens and `read_only_demo: true` instances return `403 ERR|demo_read_only`).

## 3. Shared Agent Rules

- **Identity**: Never spoof `X-Agent-Id`. The server derives `last_actor` strictly from your Bearer token; mismatched headers return `403 ERR|agent_id_mismatch`.
- **Temporal Graph**: Single-cardinality facts supersede prior values via `superseded_by` while preserving history. Query `?as_of=<ISO8601>` for historical state.
- **Error Handling**: Any `ERR|...` response or non-2xx status must halt batch writes immediately; never silently skip errors.
- **MCP vs REST**: Use `/api/v1/mcp` (JSON-RPC 2.0) for tool-calling agents and `/api/v1/*` REST for scripts and web clients.
