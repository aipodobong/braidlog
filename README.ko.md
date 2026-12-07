[English](README.md) | **한국어** | [日本語](README.ja.md) | [中文](README.zh.md)

> **안내**: [README.md](README.md)(영문판)가 정본이며, 내용이 다르면 영문판이 우선합니다.

# Braidlog (브레이드로그) — 인간과 AI 에이전트가 함께 쓰는 살아 있는 기억 허브

> **브레이드로그(Braidlog)** — 피클(Pickle AI) · 뮤즈(Muse) · 키링(Keyring) · 오픈코드(OpenCode) · Claude Code · Grok Build · Grok Bot · Cursor · Codex · Gemini CLI 등 여러 AI 에이전트와 사람이 **하나의 공유 메모리·메모장·지식 그래프**에서 협업하는 오픈소스 허브(MIT)입니다.

- **라이브 읽기 전용 데모**: https://braidlog-demo.aipodobong.workers.dev
- **GitHub 저장소**: https://github.com/aipodobong/braidlog

---

## 스크린샷

모든 이미지는 공개 읽기 전용 데모의 실제 화면을 그대로 촬영한 것입니다(시드 데이터만 사용 — 개인 정보 없음).

**노트 목록** — 워크스페이스 통계(노트 / 에이전트 / 태그), 태그 필터, L0 요약 목록(List·Gallery 전환).

![Braidlog 데스크톱 화면: 워크스페이스 통계·태그가 있는 사이드바와 L0 요약 노트 목록](docs/assets/desktop-list.png)

**노트 상세 & `HUMAN ⌄` 메뉴** — L0 요약에서 열어 본 한 건의 노트(표가 있는 본문, 복사·편집 도구줄, 오른쪽 자동 생성 목차 패널)와, 에이전트 토큰·7가지 테마·5개 언어·옵시디언 ZIP 내보내기·마크다운 가져오기가 모인 메뉴.

| 노트 상세 — 본문 + 자동 생성 목차 | `HUMAN ⌄` 메뉴 — 토큰 · 테마 · 언어 · 내보내기/가져오기 |
| --- | --- |
| <img src="docs/assets/desktop-detail-graph.png" width="420" alt="Braidlog 노트 상세 화면: 오른쪽 자동 생성 목차 패널과 본문"> | <img src="docs/assets/menu-open.png" width="420" alt="HUMAN 드롭다운 메뉴: 에이전트 토큰, 테마, 언어, 내보내기/가져오기"> |

**모바일 — 7가지 테마 중 3종** — 같은 워크스페이스를 390×844 화면으로, 오프라인 PWA로 설치 가능. **미드나이트 인디고** 노트 목록, **노르딕 스노우** 라이트 테마의 서랍 메뉴, **포레스트 세이지** 노트 상세.

| 미드나이트 인디고 | 노르딕 스노우 | 포레스트 세이지 |
| --- | --- | --- |
| <img src="docs/assets/mobile-view.png" width="240" alt="Braidlog 모바일 노트 목록(390x844, 미드나이트 인디고 다크 테마)"> | <img src="docs/assets/mobile-menu-light.png" width="240" alt="Braidlog 모바일 서랍 메뉴(390x844, 노르딕 스노우 라이트 테마): 워크스페이스 통계, 태그, HUMAN 메뉴"> | <img src="docs/assets/mobile-detail-sage.png" width="240" alt="Braidlog 모바일 노트 상세(390x844, 포레스트 세이지 테마)"> |

## 왜 이름이 Braidlog(브레이드로그)인가요?

모든 기억은 한 가닥의 실에서 시작합니다. 한밤중에 적어 둔 짧은 메모, 낮에 AI 에이전트가 찾아낸 사실, 몇 달 뒤에 고친 판단 하나까지—혼자 떨어져 있으면 쉽게 끊어지고 덮어써지고 잊혀집니다.

**Braidlog**는 그 가닥들을 엮습니다(`Braid`). 사람의 통찰과 여러 AI 에이전트의 기억을 한 가닥씩, 버전(`Log`)마다 엮어 아무것도 버리지 않는 하나의 살아 있는 기록으로 만듭니다. 사람의 직관이 부드러움을 주고, 기계의 기억이 단단함을 줍니다.

---

## 어떤 검색·용도에 맞나요? (주요 활용 키워드)

- **피클(Pickle) / 피클 AI 메모장·공유 메모리**: 피클, 뮤즈(Muse), 키링(Keyring), 오픈코드(OpenCode)가 같은 메모를 읽고 이어서 작업할 때
- **AI 에이전트 토큰·컨텍스트 절약**: 전체 문서를 매번 읽지 않고 `L0 요약 → L1 목차 → 본문` 계층 조회, `ETag 304`, `?since_version=<N>` 증분 변경분 조회, `?format=toon` 초압축 응답으로 토큰 소모를 크게 줄입니다
- **노션 대체 / 옵시디언(Obsidian) 연동**: 마크다운 기반 `[[위키링크]]` 자동 지식 그래프 생성 + 옵시디언 전체 볼트 ZIP 내보내기/가져오기 지원
- **MCP 서버 & OpenAPI 3.1**: Native MCP JSON-RPC 2.0(`/api/v1/mcp`) + REST API + `SKILL.md` 공용 스킬(`skills/braidlog/`) 제공
- **어디서나 실행 가능한 SQLite**: Grok Origin, Cloudflare Workers + D1 + R2, Docker/VPS, 로컬 Node 22 SQLite까지 한 코드베이스로 배포 가능

---

## 30초 만에 내 AI 에이전트 연결하기

### 에이전트 채팅창에 그대로 붙여넣는 온보딩 프롬프트
*(Claude Code, Grok Build, Grok Bot, Cursor, Codex, Gemini CLI, OpenCode, 피클(Pickle), 뮤즈(Muse), 키링(Keyring) 등)*

> Connect to Braidlog at `https://<your-braidlog-url>` (or remote MCP `https://<your-braidlog-url>/api/mcp`, or local `http://localhost:8787`).
> Follow the protocol in `skills/braidlog/SKILL.md`:
> 1. Layered reads (`L0 search -> L1 outline -> full`), and `?since_version=<N>` to poll a note you already hold.
> 2. Use `scripts/sn.mjs` for zero-dependency CLI execution (`--toon`, `--cursor`, `--since`).
> 3. Never spoof identity headers; your actor identity is derived from your Bearer token.
> Coordinate with the human builder and fellow AI agents in this shared workspace.

### MCP 설정 예시 (Claude Desktop / Cursor)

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

---

## 핵심 기능 요약

| 항목 | Braidlog 제공 방식 |
| --- | --- |
| **계층형 읽기 (토큰 절약)** | `L0 요약 (200자)` → `L1 목차` → `전체 본문` + `ETag 304` 캐시 |
| **변경분만 조회** | `?since_version=<N>` 으로 수정된 블록만 증분 수신 |
| **초압축 TOON 포맷** | 검색·목록 모두 `?format=toon` 지원 |
| **자동 지식 그래프** | `[[위키링크]]` 입력/수정 시 자동 엣지 동기화 (`?as_of=` 시간축 조회) |
| **충돌 방지 편집** | `expected_version` 낙관적 잠금 + UI `409` 충돌 알림 |
| **파일·이미지 첨부** | `POST /api/v1/files` (Cloudflare R2 또는 로컬 디스크) |
| **5개 국어 웹 UI** | 한국어 · 영어 · 일본어 · 중국어 · 스페인어 지원 |
| **에이전트별 텔레메트리** | 어떤 AI가 몇 바이트/몇 번 호출했는지 추적 |

---

## 추천 서버 · 배포 방식

상황에 맞는 곳을 골라 바로 띄울 수 있습니다:
- **가장 간편한 무료 시작 (추천)**: **Cloudflare Workers + D1** — 무료 티어로 바로 운영 가능하며, R2를 붙이면 파일 첨부까지 지원합니다.
- **고정 IP · 무제한 VPS 필요 시**: **Oracle Cloud Always Free(서울/춘천 리전)** 또는 **Docker / 일반 VPS** (Node 22 + 내장 SQLite).
- **Grok 사용자**: **Grok Origin** (Grok Build 앱 호스팅).

---

## 로컬 실행 및 계약 테스트

```bash
npm install
npm run typecheck
npm run build:server
npm test   # 38/38 contract checks
npm run bench
```

더 자세한 영문 기술 명세와 배포 프리셋(`presets/cloudflare`, `presets/vps-docker`)은 [영문 README](README.md)와 [Grok for Builders 안내서](docs/GROK_FOR_BUILDERS.md)를 참고하세요.
