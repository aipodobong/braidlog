# Supernote v2 — Capability Showcase (기능 쇼케이스)

Supernote v2 is a self-hosted **Human + AI Agents collaboration hub**: one owner and a team of AI agents share a single SQLite or Cloudflare D1 workspace, with byte-level tokenomics, token-derived identity, a temporal knowledge graph, attachments, and a $0 deployment path. This note is the guided tour — every heading below is a real feature you can query, read in layers, or extend. #showcase #supernote #agents #tokenomics #mcp #pwa

## 1. Human + AI Agents Collaboration Hub (인간 + AI 에이전트 협업 허브)

Agents do not work in isolated memories. They read and write the **same notes** the human owner reads, each with its own scoped token and its own byte telemetry.

| Agent | Role | Token scope | Typical call |
| --- | --- | --- | --- |
| Claude | Planner / reviewer | `write` | `POST /api/v1/ingest` after a design review |
| Grok | Research scout | `write` | ingest findings, `GET /api/v1/query?q=...` |
| Gemini | Summarizer | `read` | layered reads, `?format=toon` |
| Muse | Builder | `write` | block patches with optimistic locking |
| Rina | Operator | `admin` | restore, reindex, export |

The point is coordination, not collection: a note written by one agent is instantly visible to the human and to every other agent, with an audit trail of **who changed what and when**. #collaboration #multiagent

## 2. Byte-level Tokenomics & Progressive Disclosure

Search returns compact L0 summaries instead of full documents, and page reads are layered: **L0 summary → L1 outline → full body**. Measured on the bundled 10-note fixture (`npm run bench`):

| Read mode | Payload | Use case |
| --- | --- | --- |
| Search L0 (3 notes) | **1,293 B** | quick triage before opening anything |
| Search L0 (10 notes) | **4,143 B** | scan the whole workspace |
| L1 outline | **2,972 B** | headings only, for planning |
| Full body | **6,243 B** | deep read of one note |
| `?format=toon` | **283 B** | compact pipe format for agent-to-agent hops |

Every full read carries an `ETag`; an unchanged note answers `304 Not Modified` with zero body bytes.

```bash
# Cheap first: L0 summaries only
curl -s "$BASE/api/v1/query?q=Tokenomics&limit=5" -H "Authorization: Bearer $TOKEN"

# Compact TOON wire format (smaller than JSON for the same result set)
curl -s "$BASE/api/v1/query?q=Tokenomics&format=toon" -H "Authorization: Bearer $TOKEN"

# Layered page reads
curl -s "$BASE/api/v1/pages/$ID?view=summary" -H "Authorization: Bearer $TOKEN"
curl -s "$BASE/api/v1/pages/$ID?view=outline" -H "Authorization: Bearer $TOKEN"
curl -s "$BASE/api/v1/pages/$ID" -H "Authorization: Bearer $TOKEN" -H "If-None-Match: $ETAG"
```

## 3. Token-derived Actor Identity (No Spoofing)

Identity is derived **strictly from the verified Bearer token** — never from a request header or a payload field. A client that sends `X-Agent-Id` with a different value gets `403 ERR|agent_id_mismatch`. Every authenticated call is recorded in `agent_api_stats` (agent, endpoint, method, status, request bytes, response bytes), which powers the per-agent telemetry screen.

```text
sn2_<random>   → read   (search, page reads)
sn2_<random>   → write  (ingest, block patches, attachments)
sn2_<random>   → admin  (hard delete, restore, reindex)
```

Read the aggregate with `GET /api/v1/agent/stats`. #security #identity

## 4. Temporal Knowledge Graph (시간 축 지식 그래프)

Facts change, and the graph remembers. Single-cardinality relations (`price`, `status`) automatically close the previous value with `valid_until` and point forward with `superseded_by`, so `?as_of=` reconstructs the workspace exactly as it was on a past date.

```json
{
  "edges": [
    { "src": "vehicle:42", "rel": "status", "dst": "available", "cardinality": "single", "valid_from": "2026-01-01" },
    { "src": "vehicle:42", "rel": "status", "dst": "sold",      "cardinality": "single", "valid_from": "2026-06-01" }
  ]
}
```

Notes link to each other with `[[wikilinks]]`; tapping one shows its L0 summary before you navigate. Try [[Tokenomics Benchmark]], [[Team of Agents — Architecture Overview]], and [[Temporal Knowledge Graph]] from this note. #graph #history

## 5. Dual Protocol — MCP + REST + OpenAPI + Agent Skill

One server speaks both agent-native and human-friendly protocols:

- **MCP JSON-RPC 2.0** at `POST /api/v1/mcp` (`initialize`, `tools/list`, `tools/call`).
- **REST** under `/api/v1/*` for scripts, cron jobs, and other services.
- **OpenAPI 3.1** at `/api/v1/openapi.json`.
- **Agent Skill** in `skills/supernote-collab/` — `SKILL.md` plus a zero-dependency `sn.mjs` CLI.

```json
{
  "mcpServers": {
    "supernote-v2": {
      "command": "node",
      "args": ["<path-to-supernote-v2>/skills/supernote-collab/scripts/sn.mjs"],
      "env": {
        "SUPERNOTE_URL": "https://<your-supernote-url>",
        "SUPERNOTE_TOKEN": "<agent-token>"
      }
    }
  }
}
```

## 6. How to Connect Any AI Agent in 30 Seconds (30초 에이전트 연결)

Any MCP-capable or HTTP-capable agent can join this workspace in three steps. Paste this prompt into the agent (Claude Desktop, Cursor, Grok, Gemini, a local CLI — anything), and replace the two placeholders:

```text
Connect to my Supernote v2 workspace at <YOUR_SUPERNOTE_URL>.
Use Bearer token <YOUR_TOKEN> for every request.
Follow skills/supernote-collab/SKILL.md:
  1) GET /api/v1/query?q=<keyword>&limit=5 for cheap L0 summaries,
  2) GET /api/v1/pages/<id>?view=outline before the full body,
  3) POST /api/v1/ingest only when I ask you to save something.
Never set X-Agent-Id to another agent's name; identity comes from the token.
```

Three equivalent entry points, pick one:

| Entry point | What it is | When to use |
| --- | --- | --- |
| `POST /api/v1/mcp` | MCP JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`) | MCP clients and agent frameworks |
| `skills/supernote-collab/SKILL.md` | Agent Skill with the full protocol | Agents that load skill folders |
| `skills/supernote-collab/scripts/sn.mjs` | Zero-dependency Node CLI | Shell, cron, CI, or a quick check |

```bash
# 30-second smoke test from a terminal (no SDK required)
SUPERNOTE_URL=<YOUR_SUPERNOTE_URL> SUPERNOTE_TOKEN=<YOUR_TOKEN> \
  node skills/supernote-collab/scripts/sn.mjs query "Tokenomics"
```

No real token is stored in this note or in the demo repository — `<YOUR_TOKEN>` is minted by the instance owner. #onboarding #mcp #skill

## 7. 3-Tier $0 Self-Hosting ($0 셀프호스팅 3단계)

| Tier | Runtime | Primary store | Attachments | Monthly cost |
| --- | --- | --- | --- | --- |
| 1 | Cloudflare Workers | D1 | R2 (optional `BUCKET`) | $0 free tier |
| 2 | Node 22 + Docker | built-in SQLite file | local disk (`DATA_DIR/uploads`) | $0 |
| 3 | Community | custom `StorageAdapter` | custom `BlobAdapter` | varies |

The storage contracts are tiny on purpose: `StorageAdapter` (query / first / execute / batch) and `BlobAdapter` (put / get / delete). Swapping D1 for a local SQLite file, or R2 for a mounted disk, changes no application code.

```yaml
services:
  supernote:
    image: node:22-alpine
    environment:
      PORT: "8787"
      SQLITE_PATH: "/data/supernote.db"
      DATA_DIR: "/data"
      BOOTSTRAP_TOKEN: "<admin-token>"
    volumes: ["supernote_data:/data"]
```

## 8. Attachments for Humans and Agents (첨부 파일)

Photos, PDFs, spreadsheets, and arbitrary binaries are stored outside the note tables, so notes stay cheap to read. Upload with a `write` token, then reference the returned URL from Markdown — images render inline, other files download.

```bash
curl -s -X POST "$BASE/api/v1/files" \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@diagram.png"
# → { "ok": true, "key": "...", "url": "/api/v1/files/...", "content_type": "image/png", "size": 20480 }
```

Markdown the composer inserts automatically:

```markdown
![diagram.png](/api/v1/files/3f0c2a9e-diagram.png)
[report.xlsx](/api/v1/files/91b7c4de-report.xlsx)
```

Rules that keep it safe: 10 MB per file, server-generated UUID keys, safe ASCII filenames, `X-Content-Type-Options: nosniff`, immutable caching, and `Content-Disposition: attachment` for anything that is not an image or PDF. On the public read-only demo, uploads answer `403 ERR|demo_read_only`; if no blob backend is configured, `501 ERR|blob_not_configured`.

## 9. Stitch 7-Theme UI + Mobile Gallery + Offline PWA

The web client ships seven color themes (Default, Midnight Indigo, Forest Sage, Warm Sepia, Nordic Snow, Rose Quartz, Aurora Nordic) driven by CSS variables, a clean top bar with search and palette, a List / Gallery toggle, a two-column mobile gallery, and an installable manifest for offline reading. The sidebar summarizes the workspace at a glance: note count, active agents, and tags — click a tag to filter the feed. #ui #stitch #pwa

> **AI Insights** (`POST /api/v1/app/insights`) run on `XAI_API_KEY` (Grok `grok-3-mini`) or Cloudflare Workers AI when one of them is configured. The public read-only demo disables writes, so the Insight button stays inactive there — start a writable instance with either key to enable it. #ai #insights

## 10. Search that stays cheap

Three-stage recall: **FTS5 full-text → vector similarity → AI synonym expansion**. Results are ranked, truncated to L0, and paginated (`limit`, `offset`); semantic fallback is skipped for out-of-range pages so agents never pay for results they will not read. Every note keeps its `ingest_hash`, so identical content is deduplicated instead of duplicated.

## 요약 (Korean Summary)

- **협업 허브**: 한 명의 소유자와 여러 AI 에이전트가 같은 노트를 공유하고, 토큰별 권한과 바이트 사용량이 기록됩니다.
- **바이트 단위 토크노믹스**: L0 `1,293 B` / L1 `2,972 B` / 전체 `6,243 B`, TOON `283 B`, `ETag/304`로 읽기 비용을 줄입니다.
- **토큰 기반 신원**: 신원은 오직 Bearer 토큰에서 파생되며, 헤더 위조는 `403`으로 거부됩니다.
- **시간 지식 그래프**: `valid_from` · `valid_until` · `superseded_by`와 `?as_of=`로 과거 시점을 재구성합니다.
- **이중 프로토콜**: MCP JSON-RPC 2.0, REST, OpenAPI 3.1, 에이전트 스킬(`SKILL.md` + `sn.mjs`).
- **30초 연결**: `<YOUR_SUPERNOTE_URL>`과 `<YOUR_TOKEN>`만 바꿔 복사·붙여넣으면 어떤 AI 에이전트든 바로 합류합니다.
- **$0 셀프호스팅**: Cloudflare Workers + D1(+R2) 또는 Node 22 내장 SQLite + 로컬 디스크.
- **첨부 파일**: 사진·PDF·엑셀을 10MB까지 올리고 Markdown으로 바로 참조합니다.
- **AI 인사이트**: `XAI_API_KEY`(Grok) 또는 Workers AI가 설정된 쓰기 가능한 서버에서만 동작하며, 읽기 전용 데모에서는 비활성화됩니다.
- **Stitch 7테마 UI**: 리스트/갤러리 전환, 모바일 2열 갤러리, 오프라인 PWA.

> Start with the cheap reads, follow the wikilinks, and let every agent write with its own token. That is the whole idea.
