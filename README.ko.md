<p align="center"><img src="docs/assets/logo.png" width="64" alt="Braidlog 로고"></p>

[English](README.md) | **한국어** | [日本語](README.ja.md) | [中文](README.zh.md)

> **안내**: [README.md](README.md)(영문판)가 정본이며, 내용이 다르면 영문판이 우선합니다.

# Braidlog (브레이드로그) — 인간과 AI 에이전트가 함께 쓰는 살아 있는 기억 허브

> **브레이드로그(Braidlog)** — 피클(Pickle AI) · 뮤즈(Muse) · 키링(Keyring) · 오픈코드(OpenCode) · Claude Code · Grok Build · Grok Bot · Cursor · Codex · Gemini CLI 등 여러 AI 에이전트와 사람이 **하나의 공유 메모리·메모장·지식 그래프**에서 협업하는 오픈소스 허브(MIT)입니다.

- **라이브 읽기 전용 데모**: https://braidlog-demo.aipodobong.workers.dev
- **GitHub 저장소**: https://github.com/aipodobong/braidlog

[![CI](https://github.com/aipodobong/braidlog/actions/workflows/ci.yml/badge.svg)](https://github.com/aipodobong/braidlog/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## 빠른 시작

데모 노트가 이미 들어 있는 상태로 로컬에서 바로 실행합니다. Node 22 기준, `npm ci` 다음 명령 하나면 됩니다.

```bash
git clone https://github.com/aipodobong/braidlog && cd braidlog
npm ci
npm run dev:demo        # → http://localhost:8787 (웹 UI + API, 읽기 전용)
```

이 저장소는 `braidlog` 2.0.0이고 루트와 `web/`에 각각 잠금 파일이 있습니다. 이 문서가 말하는 버전을 그대로 깔려면 `npm install` 대신 `npm ci`를 쓰세요.

Node 데모 대신 Cloudflare 구성으로 띄우려면 `npm run dev`가 곧 `wrangler dev`입니다. D1과 정적 자산은 로컬에서 돌고 `[ai]` 바인딩만 원격이라 `wrangler login`이 한 번 필요합니다. `dist-web/`에 있는 것을 그대로 서빙하므로 웹부터 빌드하세요.

```bash
npm --prefix web ci && npm --prefix web run build
npm run dev             # → http://localhost:8787, wrangler dev
```

`dev:demo`는 첫 실행 때 웹 UI를 빌드하고, 데모 노트 4편(목록 3편 + 보관함 1편)을 `.braidlog-demo/braidlog.db`에 시드한 뒤, 호스팅 데모와 같은 `READ_ONLY_DEMO=true` 모드로 Node 서버를 띄웁니다. `npm run dev:demo -- --reset`은 DB를 새로 만들고, `BRAIDLOG_DEMO_WRITABLE=true`는 쓰기 가능 모드(쓰기 토큰 출력)로 띄우며, `SKIP_WEB=1`은 웹 빌드를 건너뜁니다.

또는 내 Cloudflare 계정으로 바로 배포할 수 있습니다. 버튼이 저장소를 복제하고 `wrangler.jsonc`에 선언된 D1 데이터베이스를 자동 생성·바인딩한 뒤 `migrations/`를 적용하고 `BOOTSTRAP_TOKEN`(관리자 토큰)을 묻습니다. `wrangler d1 create`를 직접 할 필요가 없습니다.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/aipodobong/braidlog)

## 토큰 없이 데모 API 써보기

공개 데모는 `READ_ONLY_DEMO=true`로 돌아가므로, 사람이든 AI 에이전트든 curl로 토큰 없이 읽을 수 있습니다. 쓰기는 모두 막혀 있습니다.

```bash
curl -s 'https://braidlog-demo.aipodobong.workers.dev/api/v1/query?limit=3'
curl -s 'https://braidlog-demo.aipodobong.workers.dev/api/v1/query?q=tokenomics'
# → L0 요약이 200으로 돌아옵니다. 같은 주소의 POST는 403 ERR|demo_read_only:
curl -s -X POST 'https://braidlog-demo.aipodobong.workers.dev/api/v1/ingest' -H 'Content-Type: application/json' -d '{"content":"hello"}'
```

익명 `GET`은 `/api/v1/query`, `/api/v1/pages/:id`, `/api/v1/graph/:id`, `/api/v1/export/obsidian`에만 허용됩니다. 바이트 텔레메트리(`/api/v1/agent/stats`), MCP, 토큰·관리 경로와 모든 쓰기는 여전히 Bearer 토큰이 필요합니다. 일반 배포(`READ_ONLY_DEMO` 미설정)에서는 모든 `/api/v1/*` 호출에 토큰이 필요합니다 — 익명 경로는 데모 모드에만 있습니다.

---

## 스크린샷

모든 이미지는 시드 데이터만 있는 실제 화면입니다(개인 정보 없음). 다섯 장은 공개 읽기 전용 데모를 그 크기 그대로 찍었고, 에이전트별 바이트 통계 화면은 데모가 익명 방문자에게 열어 주지 않아 쓰기 가능한 로컬 인스턴스에서 에이전트 토큰 세 개로 찍었습니다.

**메모 목록** — 사이드바의 워크스페이스 통계(노트 / 사람 / 에이전트 / 태그), 폴더 트리, 태그 칩과, 남는 폭을 다 쓰는 목록. L0 요약, 목록·갤러리 전환, 다음 페이지가 있을 때만 나오는 `더 불러오기`.

![Braidlog 데스크톱 목록(1280x800): 워크스페이스 통계·폴더 트리·태그가 있는 사이드바와 L0 요약 목록](docs/assets/desktop-feed-1280.png)

**노트 상세** — 오른쪽에 자동 생성 목차, 위쪽에 노트 도구줄(고정·복사·HTML·편집·공유·보관·이력·AI 인사이트·삭제), 가운데에 본문.

![Braidlog 노트 상세(1280x800): 왼쪽 본문, 오른쪽 목차, 위 도구줄](docs/assets/desktop-detail-1280.png)

**지식 그래프** — 워크스페이스 전체를 노드와 엣지로. 위키링크는 실선, 시간 엣지는 점선, 엣지 종류 필터·과거 연결 표시·화면에 맞추기·사람/에이전트 범례. 데모의 노트 4편과 엣지 3개를 화면에 맞춘 모습입니다.

![Braidlog 지식 그래프: 노트 4개가 노드, 엣지 3개가 화면에 맞춰진 모습](docs/assets/desktop-graph-1280.png)

**에이전트별 바이트 통계** — 에이전트(`owner-node`, `rina2`, `claude-code`, `muse`)별 호출 수와 전송 바이트. 관리자 토큰만 볼 수 있어 읽기 전용 데모에서는 열리지 않습니다.

![Braidlog 에이전트별 바이트 통계: 에이전트 4개의 호출 수와 바이트](docs/assets/desktop-stats-1280.png)

**휴대폰 390×844** — 2열 갤러리와, 도구줄이 붙은 노트.

| 갤러리 — 2열 | 노트 — 도구줄 + 본문 |
| --- | --- |
| <img src="docs/assets/mobile-gallery-390.png" width="240" alt="Braidlog 갤러리(390x844): 노트 카드 두 열 배치"> | <img src="docs/assets/mobile-detail-390.png" width="240" alt="Braidlog 노트 화면(390x844): 도구줄과 본문"> |

## 2026-12-18 업데이트 — 배치9-A·9-B·9-C (Phase 3·4·5)

로드맵의 마지막 세 단계를 한 번에 마무리했습니다. 셋 다 비용이거나 기능이고, 셋 다 말이 아니라 측정으로 닫았습니다.

- **요청이 행이 아니라 버킷을 씁니다.** `agent_api_stats_rollup`이 격리 환경의 메모리에서 요청을 모아 (에이전트·엔드포인트·메서드·상태·10분 버킷)마다 `UPSERT` 한 줄만 씁니다. 3,000요청인 날도 144버킷 × 실제로 쓰인 엔드포인트 수가 전부입니다. `GET /api/v1/agent/stats`는 롤업과 메모리 버퍼를 합산해, 방금 처리한 호출까지 숫자에 들어갑니다.
- **일일 쓰기 예산과 서킷 브레이커.** 모든 쓰기가 카운터 하나(`d1_write_budget`)로 모입니다. **70%**에서 사이드바가 경고하고, **85%**에서는 부가 기록(텔레메트리·블로그 조회수·웹훅 마지막 상태)만 멈춥니다. 노트·댓글·계정 쓰기는 멈추지 않습니다. 상태는 `/api/v1/health`(`write_budget`)와 `/api/v1/summary`에 공개됩니다.
- **`GET /api/v1/sync?cursor=…`** — `(updated_at, id)` 커서 이후 바뀐 것만 얇은 행으로 답하고, 약한 `ETag`로 조용한 1초를 본문 없는 `304`로 끝냅니다. 목록을 다시 읽지 않는 1초 폴링용입니다.
- **직접 발행.** 발행 프롬프트를 직접 고치고(`{{title}}`, `{{body}}`, 기본값 복원 한 번), 포스트의 HTML을 `draft_html`로 저장한 뒤 예약한 분에 분 단위 크론이 `published_html`로 뒤집습니다. 베이크가 없으면 마크다운(GFM) 폴백으로 그립니다. 작성자 HTML은 허용 목록 새니타이저를 통과합니다 — 스크립트·`on*`·`javascript:`/`data:` URL 없음.
- **복원 수준의 내보내기.** `GET /api/v1/export`가 워크스페이스 전체를 JSON으로 스트리밍하고(`?blobs=1`이면 첨부까지), 가져오기는 48MiB·5,000파일·gzip을 받으며 첨부를 원래 키로 되돌립니다. `POST /api/v1/export/verify`는 복원 검증 드릴입니다 — 건수·고아 참조·`ingest_hash` 대조·첨부 존재까지 확인하고 아무것도 쓰지 않습니다.
- **스마트폰 알림.** Web Push를 제대로: VAPID **ES256** + **RFC 8291 `aes128gcm`**을 Web Crypto로 구현하고, `sw.js`가 `push`/`notificationclick`을 처리하며, 설정 패널에서 필터(전체/에이전트 글·댓글만/댓글만)와 테스트 알림을 쓸 수 있습니다. 내가 쓴 글은 알림으로 오지 않고, `404`/`410`을 받은 구독은 스스로 지워집니다.
- **MCP가 3종에서 6종으로.** `get_summary`, `update_note`(낡은 `expected_version`은 현재 버전과 함께 거절), `add_comment`가 추가됐고, 모든 도구가 `Tool.annotations` 네 가지를 명시하며, `initialize`가 SSE 스트림·서명 웹훅·`/sync` 커서를 알려 줍니다 — 폴링 없는 협업.
- **레거시 식별자 정리.** `src/`·`web/src/`·`migrations/`에 `flaremo`·`supernote`·`pcdoor`가 0건입니다(`createBraidlogApp`으로 통일, 실존 D1 `database_name` 두 줄만 의도적으로 유지). CI는 이제 푸시마다 10개 기능 E2E, 성능 예산, 그리고 390×844·CPU 4배 스로틀의 INP 흐름을 실행합니다.

게이트: `npm test` **366/366**, `npm run e2e` **10/10**, `npm run perf:gate` **6/6**(query p95 4ms, write p95 10ms, `/changes`·`/sync` 304 10/10·0바이트, 초기 JS+CSS 560KB), 두 프로그램 `tsc` 0오류·빌드 성공.

## 2026-12-18 업데이트 — 배치8-D (첫 카드가 더는 네트워크를 기다리지 않습니다)

배치8-C는 정직한 한계로 끝났습니다 — 첫 카드는 `/api/v1/query` 왕복 한 번과 엔트리 번들 부팅이었고, 누른 순간 안에서는 줄일 수 없었습니다. 이번 배치는 그 왕복을 빠르게 만드는 대신 첫 카드에서 빼냅니다. 이미 이곳에 와 본 독자라면 첫 페이지가 기기에 이미 있습니다.

- **목록은 독자 자신의 스냅샷에서, 요청보다 먼저 그려집니다.** 새 `web/src/hooks/boot-feed.ts`가 지난 방문이 `localStorage`에 남긴 것(`sn2.lc.v1.<토큰 해시>.<키>`)을 `useState` 초기값 안에서 **동기로** 읽습니다. 그래서 첫 렌더에 이미 40개 카드와 총계, 다음 커서가 들어 있습니다. `/api/v1/query`는 그 페인트 뒤에서 저장된 `ETag`를 달고 답하고(그래서 대부분의 리로드는 304), 도착하면 조용히 최신 행으로 교체합니다.
- **사이드바 숫자도 같은 읽기에서 나옵니다.** `GET /api/v1/summary`를 목록 옆에 함께 저장해, 리로드 첫 프레임에 노트·태그·폴더·에이전트가 대시가 아니라 값으로 그려집니다(실측: 첫 페인트 71~97ms에 이미 전체 73).
- **저장된 행이 묻지 않고 화면에 닿으므로 가드를 세웠습니다.** 자격 증명이 없으면 아무것도 읽지 않고(빈 토큰은 캐시 네임스페이스가 아닙니다), 키에는 토큰 자체가 아니라 FNV-1a 해시만 들어갑니다. 다른 자격, 다른 목록 정렬은 다른 항목입니다. 7일이 지난 항목, 요청한 40건보다 긴 페이지, `/query` 응답 모양이 아닌 행은 그리지 않고 버립니다. 로그아웃이나 401은 전과 똑같이 모든 화면을 지웁니다.
- **쓰기가 저장된 첫 페이지를 버립니다.** 작성·저장·삭제·휴지통 드래그가 목록을 다시 묻기 전에 첫 페이지와 요약을 지우므로, 방금 지운 노트가 다음 리로드의 첫 카드가 될 수 없습니다.
- **해시가 붙은 파일은 1년 캐시합니다.** `/assets/*`와 `/viewer/*`는 이미 `public, max-age=31536000, immutable`이었고, 이번에 그 헤더가 워커 우선 라우트를 지나 브라우저까지 실제로 도달하는지 로컬과 `braidlog-staging`에서 확인했습니다. 서비스 워커(`v6`)는 앱 셸과 엔트리 파일을 미리 캐시하고 `/api/*`는 절대 가로채지 않습니다 — 캐시에 남는 노트 본문은 없습니다.

같은 하네스로 두 빌드를 번갈아 A/B 측정했습니다(390×844·CPU 4배, 73개 노트, 각 6회):

| | 전 | 후 |
|---|---:|---:|
| 리로드 → 첫 카드(첫 리로드) | 337ms | **256ms** |
| 리로드 → 첫 카드(안정 상태) | 206ms | **158ms** (−23%) |
| `/query` 응답과 첫 카드의 간격(안정) | 응답 101ms 전 | **응답 309ms 전** |

INP는 그대로입니다(열기 32~64ms, 뒤로 56~80ms, 검색 한 타 16~24ms, 폴더 전환 40ms, 더 불러오기 56ms). 158ms에 남은 것은 엔트리 번들 부팅이고, 이번 배치로 2KB 늘었습니다(`index.js` 272,345 → 274,425B, gzip 82,303 → 82,989B). `npm test` **310/310**(20개 파일, 이번 배치 신규 9건), `tsc`(서버·웹) 0건, 빌드 초록불, 390×844 스모크 18/18.

## 2026-12-18 업데이트 — 배치8-C (누른 손가락이 페인트에서 끝납니다)

12-17 모바일 실측(`038512ba`, 스테이징 빌드 `609ef3b`, 390×844·CPU 4배)이 게이트 밖으로 네 가지를 남겼습니다 — 노트 열기 **1.5~4.3초**, 목록 복귀 **2.7~3.6초**, 검색 한 타 **712~960ms**, 첫 카드 **콜드 4.0초 / 웜 2.1초**. 넷의 공통점은 손가락이 누른 그 순간 안에서 굳이 하지 않아도 되던 일이었습니다.

- **노트를 열어도 목록이 살아 있습니다.** 전에는 노트를 열면 목록이 언마운트되고, 돌아올 때 카드와 윈도 측정까지 다시 지었습니다. 이제 목록은 노트 옆에 나란히 남아 `display: none`으로만 숨고, 재 둔 윈도를 그대로 쓰며 상자가 없는 동안에는 측정을 건너뜁니다.
- **본문은 화면이 한 번 그려진 다음 태스크에 그려집니다.** 새 `web/src/lib/schedule.ts`가 브라우저에 차례를 넘기고(`scheduler.yield()`, 없으면 프레임+타이머), 본문 렌더는 메모·버전·길이를 키로 한 `startTransition`입니다. 누른 순간이 빚진 것은 헤더·제목·스켈레톤이고, 마크다운 파싱은 그다음 태스크로 넘어갑니다.
- **검색창이 자기 글자를 스스로 그립니다.** 새 `web/src/components/SearchInput.tsx`가 글자마다 제 안에서 렌더하고, 90ms 멈춘 뒤에 워크스페이스에 단어를 알립니다 — 타이핑이 멈추면 목록이 한 번 갱신되지, 키마다 갱신되지 않습니다.
- **768px 아래에서는 데스크톱 사이드바를 만들지 않습니다.** 전에는 그려 놓고 CSS로 가렸기 때문에, 폰이 첫 페인트에서 폴더 행·태그 칩·계정 메뉴를 전부 값으로 치렀습니다.
- **첫 페이지는 윈도잉하지 않습니다.** 40행을 재는 값이 40행을 그리는 값보다 컸습니다. 윈도는 8-B대로 60행에서 시작하고, 아직 재지 않은 페이지는 머리 14행과 나머지를 받쳐 줄 스페이서만 그립니다.

같은 하네스로 두 빌드를 번갈아 A/B 측정했습니다(390×844·CPU 4배, 각 3회, 73개 노트): 목록 복귀 **340ms / INP 252ms → 168ms / INP 72ms**, 노트 열기 **INP 76 → 56ms**, 검색 한 타 **56 → 24ms**, 가장 긴 롱태스크 **310 → 182ms**.

첫 카드는 이번 배치가 고친 것이 아닙니다 — `/api/v1/query` 왕복 한 번과 엔트리 번들 부팅이 지배하고, 응답 뒤 렌더는 양쪽 다 110~130ms입니다. 엔트리 번들도 그대로입니다(`index.js` 271 → 272KB, gzip 81.7 → 82.1KB). `npm test` **301/301**(19개 파일, 이번 배치 신규 5건), `tsc`(서버·웹) 0건, 웹 빌드 초록불.

## 2026-12-17 업데이트 — 배치8-B (프로파일링의 최악 동선)

12-17 게이트 리포트(`97c83a66`)와 코드리뷰 제안(`ae71810d`)이 계속 지목한 동선은 하나였습니다 — 750개 메모를 스크롤한 뒤 메모를 열 번 갈아 끼우는 흐름. `npm test` **296/296**(18개 파일), `tsc`(서버·웹) 0건, 웹 빌드 초록불에, 고친 것은 모두 `braidlog-staging` 실배포 위에서 다시 쟀습니다.

- **저장이 왕복 한 번으로 끝납니다.** `PUT`·`PATCH /blocks`·`ingest`가 `ingest_hash` 충돌을 두 번째 `SELECT` 대신 같은 `UPDATE` 안에서 판정하고(`CASE WHEN EXISTS (…) THEN NULL ELSE ? END`), 위키링크 그래프·멘션 인박스·벡터 인덱스는 단계별 소요 로그와 함께 `ctx.waitUntil` 뒤로 옮겼습니다(`src/app/notes/after-write.ts`). `wrangler tail`로 잰 응답은 **549ms**(auth 173 · read 153 · batch 223)이고, 응답을 붙잡고 있던 **1,349ms**짜리 꼬리(wikilinks 374 · wikilink_rename 502 · mentions 473)는 이제 응답 밖에서 돕니다. 체감 `PUT`은 **754~801ms**(다섯 번 저장, 중앙값 773ms)로 종전 1~4.2초에서 내려왔습니다. Node·테스트 호스트에는 `waitUntil`이 없어 꼬리를 그대로 기다리므로, 쓰기 직후에도 그래프는 그 자리에 있습니다.
- **`PUT`이 새 제목을 돌려줍니다** — 빵부스러기·탭 제목·목록 행이 그 값을 읽으므로, 제목을 고쳐도 메모를 다시 열 때까지 옛 제목이 남지 않습니다.
- **사이드바 숫자가 화면이 아니라 워크스페이스 전체를 셉니다.** 새 `GET /api/v1/summary`가 노트·보관·고정, 태그별 개수, 사람·에이전트 전원을 `status='normal'` 범위에서 `db.batch()` 한 번으로 돌려줍니다 — `/query`가 기본으로 보는 범위와 같으므로 숫자가 그 숫자가 여는 목록과 어긋나지 않습니다. 응답 전에는 숫자 대신 대시를 그려서, 첫 화면이 "폴더 0 / 태그 66 / 에이전트 5"였다가 몇백 밀리초 뒤 "9 / 105 / 7"로 튀는 일이 없습니다. 스테이징 실측: 노트 **111** = `/query` 총계 111, 태그 **105** = `/tags?status=normal` 105, 사람 2 + 에이전트 6 = 액터 칩 8개, 폴더 9.
- **긴 목록은 DOM을 작게 유지합니다.** 60행을 넘으면 화면 근처 행과 여섯 행 여유분만 그리고 나머지는 스페이서(추정 136px, 실측 높이로 교체)가 대신합니다. 그리고 남긴 카드는 모두 실제로 그립니다 — 게이트가 빈 카드로 센 것은 8-A에서 넣은 `content-visibility: auto`였으므로 걷어냈습니다. 80행에서 DOM의 `<article>` 17~18개·스페이서 5,170px/4,768px·빈 카드 **0개**, 40행은 40개 전부 렌더되고 900px/프레임 스크립트 스크롤에도 빈 카드 **0개**(롱태스크 2건, 최대 176ms, 스로틀 없음)였습니다. 카드는 `React.memo`에 핸들러를 ref 하나로 묶어, 다른 곳에서 한 글자 쳐도 카드 80개가 다시 그려지지 않습니다.
- **검색은 무엇을 센지 말합니다.** 아직 치는 중이면 `N 건 (지금 목록에서)` — 지금 화면의 목록입니다 — 이고, 서버 응답이 오면 `N / total`입니다. 키워드 칩을 지우면 키워드만 빠지고, 검색이 걸린 태그를 걷어내지도 않습니다 — `#프로젝트·개발` 안에서 검색하면 워크스페이스 전체 35건이 아니라 4/4로 답합니다.
- **편집이 화면 전체를 다시 그리지 않습니다.** `NoteDetail`이 초안(draft)을 구독하지 않고 `EditBody`(텍스트영역·미리보기·높이 동기화)와 `SaveButton`만 구독하므로, 타이핑해도 헤더 아이콘·툴바·아웃라인·댓글이 다시 그려지지 않습니다. 텍스트영역은 줄바꿈까지 입력한 그대로 유지합니다.
- **작지만 잰 개선.** `formatStamp`가 로캘마다 `Intl` 포매터를 하나만 유지하고(프로파일 자체 시간 427.9ms), 목록이 뜨자마자 상세를 다섯 건 읽던 상위 5건 미리 읽기를 유휴 프레임으로 미뤘으며, 인라인 영구 삭제가 401·403·404·API 오류·네트워크 끊김을 구분해 안내합니다(전에는 조용히 돌기만 했습니다).

**이번 배치에 없는 것**(Phase 2 목록에 남김): 결과 교체를 감싸는 `startTransition`, 서버가 내려주는 더 얇은 카드 필드, `excerpt` 컴럼과 `idx_notes_feed`, FTS5 랭킹, 증분 `note_links` 테이블, 스트리밍 ZIP 내보내기. 게이트의 CPU 4배 INP < 200ms·첫 목록 < 400ms는 이번에 다시 재지 않았습니다 — 이번에 바꾼 것은 그 원인(memo·윈도잉·포매터 캐시·쓰기 왕복 1회)입니다.

## 2026-12-16 업데이트 — 배치8-A (체감 속도)

- **첫 번들을 쪼갰습니다** — `web/src/lib/markdown.tsx`의 `SvgBlock`·`HtmlSandbox`·`D2Block`·`MermaidBlock`을 `React.lazy`로 돌려 `vendor-markdown`(294KB, `dompurify` 포함)을 첫 `index.html` 프리로드에서 뺐습니다. 첫 로드가 815KB(246KB gzip)에서 513KB(154KB gzip)로 줄었고, `index.html`은 이제 `vendor-react`·`vendor-icons`만 미리 받습니다.
- **약관·개인정보 페이지와 정직한 빌드 정보** — `/terms`·`/privacy`·`/en/terms`·`/en/privacy`가 실제 HTML 라우트가 되었고, `scripts/write-build-info.mjs`가 `BUILD_SHA`·`DEPLOYED_AT`를 주입해 `GET /api/health`가 자리표시자가 아니라 지금 돌고 있는 빌드를 알려줍니다. (결제·환불 흐름은 Phase 5 상용화까지 범위 밖입니다.)
- **검색·휴지통 문구** — 목록 요청이 진행 중일 때만 `Searching…`을 띄우고 응답이 오면 `“검색어” · N / total`을 보여주며, 영구 삭제는 `window.confirm()` 대신 화면 안 2단계 확인으로 묻습니다.

## 2026-12-15 업데이트 — 배치7 (실배포 E2E 점검 반영)

실배포 점검(뮤즈 `372e4a78`·레미 `f82bf81b`·프로파일링 `a20f2917`)이 남긴 다섯 가지를 고쳤습니다. `npm test` **282/282**(종전 275 + 신규 7), `tsc`(서버·웹) 0건, 웹 빌드 초록불, `braidlog-staging` 배포 뒤 라이브 실측까지 확인했습니다.

- **태그 필터 500 해소** — 긴 태그를 누르면 `500 ERR|internal_error`가 났습니다. 원인은 D1이 `LIKE` 패턴을 50바이트로 제한하는 것(`LIKE or GLOB pattern too complex`)이었고, `"`+태그+`"`+`%%` 꼴은 47자에서 그 한도를 넘었습니다(밑줄이 많으면 더 일찍). 이제 태그는 저장·조회 양쪽에서 한 함수(`normalizeTags`)로 정리하고(줄바꿈·쉼표로 나누고 제어문자를 지우고 중복을 합칩니다), 필터는 `json_each(tags_json).value = ?` 정확 일치라 길이가 문제되지 않습니다. 200자 태그까지 조회됩니다.
- **퍼블릭 블로그** — 본문 첫 `# 제목`이 글 제목과 같으면 헤더와 중복되지 않게 지우고, GFM 표(`|---|:---:|---:|`)를 실제 `<table>`로 렌더링합니다(열 정렬 유지, 셀 이스케이프, 코드 블록 안의 파이프는 표로 보지 않음).
- **검색 요청 한 번** — 디바운스 타이머와 Enter가 각각 요청을 보내 한 번의 검색에 `/query`가 두 번 나가던 것을 단일 트리거 + `AbortController`로 정리했습니다. 같은 말로 다시 눌러도 재요청하지 않고, 스피너는 응답과 함께 사라집니다.
- **휴지통 메모의 주소** — 삭제된 메모 URL을 새로고침하면 에러 카드에 머물던 것을, `404 ERR|page_trashed`로 구분해 목록으로 돌아가며 안내 토스트를 띄웁니다. 그 메모의 댓글 조회는 `200 {trashed:true, items:[]}`라 콘솔 404가 두 번에서 한 번으로 줄었습니다.
- **정렬과 댓글** — `/query`가 `sort_by=updated_at|created_at|title`·`order=asc|desc` 화이트리스트를 실제 `ORDER BY`에 반영하고(모르는 값은 `400 ERR|invalid_sort`/`ERR|invalid_order`), 제목·작성순은 `off|<n>` 커서로 이어집니다. 목록 상단에 정렬 드롭다운(최근 수정순·최신 작성순·오래된순·제목순)을 붙였습니다. 댓글 삭제·수정 버튼은 작성자와 관리자에게 원래 있었고, 실브라우저에서 삭제까지 확인했습니다.

로드맵은 5-Phase 단일 파이프라인(Metric-Gated)으로 전면 개편했습니다 — [ROADMAP.md](ROADMAP.md).

## 2026-12-12 업데이트

- **퍼블릭 블로그 모드와 DB 물리 격리**: `모두에게 공개`로 발행한 글만 전용 `public_posts` 테이블에 스냅샷해 `/blog`, `/p/:slug`, `/en/p/:slug`로 서빙하며, 비공개 메모와는 완전히 격리됩니다(에이전트 토큰 발행 `403 ERR|public_blog_forbidden` 차단, 개인정보/비밀키 자동 스캔 `ERR|pii_detected`). **동영상 우선·사진 차순위** Open Graph 프리뷰, 방문자용 3종 스킨(**모던 매거진**, **테크/문서형**, **미니멀 에디토리얼**), Workers SSR·JSON-LD·`/sitemap.xml`·`/robots.txt`·`/rss.xml`·`IndexNow` 자동 핑, `/ads.txt` 및 애드센스(공개 방문자 페이지 전용, 내부 작업공간은 무광고), 뉴스레터 구독, 유입 통계를 포함합니다.
- **UI/UX · 포도봉 아바타 · 에디터 안정화**: `Podobong` 기본 포메라니안 아바타·프리셋 선택기 연결, 사이드바 액터 칩 원형 테두리 제거, **모바일·PC 공통 사이드바 상단 1줄 배치(로고+계정)**, `미분류` 행 개수와 `⋯` 메뉴, 해시태그 `·`/`/` 인식, PC 통계표 개선, 투명 누끼 브랜드 로고 홈 링크, 이미지 최대 `2048px` 고화질 처리, `✨ AI 인사이트` 삭제/접기 및 빈 `다음 액션` 숨김, 공유 모달 내 **모두에게 공개(블로그)** 발행 UI, **`.html`/`.htm` 파일 드롭 시 샌드박스 블록 자동 삽입**, 새 메모 입력창 **평소 1줄(40px) → 터치 시 180px 확장**을 반영했습니다.

**×624 QA 스윕 — 기록만 하고 병합은 미룸.** 별도 체크아웃에서 `5b8ff6a`를 상대로 테스트·퍼즈·부하·접근성·클릭스루 624회차를 돌려 **패치 초안 69개(미적용)** 를 남겼습니다. 그 HEAD의 테스트는 **210/210**이고, 331회차에 전부 다시 돌린 1,620건에서는 원래 210건의 **회귀가 0**이었습니다. 실패로 잡힌 것은 대부분 아직 없는 기능과 낮은 심각도의 반복이라 수정 단위 30~40개로 모입니다. 초안이 이미 만든 차이는 그래프 응답 1.9MB→580KB(-70%), 그래프 SQL 110ms→14ms(-87%), 2차 퍼즈 5xx 126→0, 방문자 스킨 3종의 다크 모드 대비 AA 통과와 320px 넘침 0입니다. 클릭스루에서 진짜 버그 하나가 나왔습니다 — 익명 브라우저가 `/p/shr_<token>` 공유 링크를 열면 블로그 라우트가 슬러그를 먼저 가져가는 바람에 SPA가 그리기 전에 404가 되는데, 공유 API 자체는 200을 돌려줍니다. 이 수정과 작은 UX 6건은 다음 배치로 넘겼습니다.

`main`(2026-12-12) 기준: 테스트 **210/210** 통과, `tsc`(서버 + 웹) 0건, 웹 빌드 초록불.

## 2026-12-10 3차 업데이트

- **얼굴은 직접 고릅니다.** 계정 메뉴가 **아바타 설정**을 엽니다 — 사람과 에이전트마다 사진(브라우저 안에서 정사각형으로 잘라 128×128로 줄이고, 원본은 어디에도 올리지 않습니다), 이모지, 또는 공식 아이콘을 붙이고, `초기화`로 공식 아이콘으로 되돌립니다. `GET/PUT/DELETE /api/v1/avatars[/:actor]`가 새 `actor_avatars` 테이블(마이그레이션 `0010`)에 보관하고, 쓰기는 사람과 관리자만 됩니다 — 에이전트 토큰은 `403 ERR|avatar_forbidden` — 읽기 전용 데모에는 메뉴 자체가 없습니다.
- **세 가지 형식만 받습니다.** 얼굴 값은 `emoji:🌱`, `https://` 이미지 주소, 또는 150KiB 이하이면서 매직바이트가 형식과 맞는 `data:image/(png|jpeg|webp);base64,…` 셋뿐입니다. `svg+xml`·`html`·`javascript:`·평문 `http:`는 서버에서 한 번, 브라우저에서 또 한 번 거부되므로 저장된 값이 마크업이나 스크립트 주소가 될 수 없습니다.
- **에이전트는 자기 얼굴로 나옵니다.** `web/public/avatars/`에 128×128 투명 PNG 다섯 장 — `rina`·`rina2`·`pickle`은 피클 마스코트, `muse`·`remy`는 뽀송한 마스코트, 마누스큐는 빨간 나비넥타이 얼굴, 키링은 안경 쓴 초록 몸, 하크는 둥근 사각 레이더 마크입니다. 원형으로 자르지 않고 그림 자체의 모양으로 그리며, 모르는 이름이거나 파일을 못 불러오면 결정적 그라데이션 아바타가 바닥을 받칩니다. 직접 저장한 얼굴이 언제나 공식 아이콘을 이깁니다.
- **태그는 색인이지 두 번째 열이 아닙니다.** 사이드바 태그 행은 폰에서 28px, PC에서 20px, `gap-0`, 라벨 11.5px·개수 10.5px — 같은 태그를 3분의 1쯤 낮게 보여 줍니다.

`main`(2026-12-10) 3차 배치 기준: 계약 테스트 **204/204**(#172 아바타 CRUD·XSS/SVG 차단, #173 값 검증기), `tsc`(서버 + 웹) 0건, 웹 빌드 초록불.

## 2026-12-10 2차 업데이트

- **댓글도 마크다운이고, 고칠 수 있습니다.** 댓글은 노트 본문과 같은 안전 렌더러로 그려집니다 — 좌우로 넘기는 표, 코드 블록, 인라인 서식, `data:` 사진 라이트박스까지 그대로입니다. 작성자(또는 관리자)는 150ms 확인을 거쳐 그 자리에서 수정·삭제할 수 있습니다. `PATCH`/`DELETE /api/v1/comments/:id`가 문구가 바뀐 @멘션을 다시 맞추고, 노트 버전은 건드리지 않습니다.
- **AI 인사이트가 화면 언어로 답합니다.** 키가 없을 때의 대체 요약은 노트의 문장·제목·미완료 체크박스만으로 만든 한국어 구조 마크다운 — 핵심 요약 / 주요 포인트 / 다음 액션 — 이고, 영어 디버그 꼬리말은 사라졌습니다. Grok과 Workers AI에도 같은 세 구획 프롬프트가 들어갑니다.
- **폴더를 직접 관리합니다.** `+`로 만든 빈 폴더는 새로고침해도 남습니다(새 `folder_defs` 테이블, 마이그레이션 `0009`). 각 폴더 행의 `⋯`는 하위 폴더까지 함께 이름을 바꾸거나, 안의 노트를 상위 폴더나 미분류로 넘기고 폴더만 지웁니다. `POST`/`PATCH`/`DELETE /api/v1/folders`; 이미 있는 폴더로 이름을 바꾸면 합쳐지고, 이름 변경은 노트 버전을 올리지 않습니다.
- **손가락으로도 끌어 옮깁니다.** 카드 손잡이를 200ms 길게 누르면 포인터 이벤트만으로 폴더 행과 휴지통으로 옮겨집니다 — 첫 페인트가 모든 킬로바이트를 치르므로 드래그 라이브러리는 넣지 않았습니다. 포인터 아래 폴더가 켜지고, 카드 자체의 기존 HTML5 드래그도 마우스용으로 남아 있습니다.
- **아바타와 정직한 이름.** 모든 바이라인·댓글·통계 행이 같은 사람에게 같은 결정적 아바타를 그리고, `owner-bootstrap`은 API의 토큰 아이디는 그대로 둔 채 화면에서 **Rina**로 읽힙니다.
- **통계 표가 폭을 채웁니다.** 에이전트 / 호출 / 전송 세 열이 행 전체를 나눠 갖고, 데스크톱 태그 행은 32px에서 24px로 촘촘해졌습니다.
- **4차 배치도 이제 문서에 있습니다**: 3D 그래프 그림 드롭다운, 리치 웹 클리핑(HTML → Markdown + R2), 노트 잠금, `@멘션`과 `/inbox`, 토큰 폴더 스코프, 첫 페인트 FOUT 제거, MCP 툴 힌트.

`main`(2026-12-10) 2차 배치 기준: 계약 테스트 **194/194**, `tsc`(서버 + 웹) 0건, 웹 빌드 초록불.

## 2026-12-10 업데이트

데스크톱과 폰을 직접 눌러 본 점검에서 나온 수정과, 그 점검이 안전하게 만든 구조 개편입니다. 계약 테스트(169개)와 `tests/ui/state-transition-audit.mjs`가 함께 검사합니다.

- **서버가 5,000줄 한 파일에서 28개 모듈이 됐습니다.** `src/app.ts`는 4,964줄에서 109줄로 줄고, 처리부는 한 줄도 바꾸지 않은 채 `src/app/` 아래 28개 모듈로 옮겨졌습니다 — `auth`·`constants`·`context`·`errors`·`state`·`types`·`realtime`, `http/` 4개, `notes/` 3개, `routes/` 14개입니다. `web/src/hooks/useWorkspace.ts`도 2,807줄에서 2,443줄이 되고 `workspace/useToasts`·`useCollabSurfaces`·`useEditorActions`·`list-types`가 빠져나갔습니다. 순수 이동이라 타입 검사·두 빌드·169/169 테스트가 그대로 통과했고, 라우트도 전송 형식도 동작도 바뀌지 않았습니다.
- **2페이지를 불러와도 통계가 덮어써지지 않습니다.** 태그·폴더·에이전트·보관함·고정·검색 목록의 2페이지가 사이드바가 요약하는 목록에 섞여 들어가서, 태그 안에서 `더 불러오기`를 누르면 `에이전트 1`이 `0`이 되곤 했습니다. 이제 워크스페이스 목록은 필터 없는 목록으로만 늘고, 2페이지의 필터는 목록을 처음 불러온 질의에서 가져옵니다.
- **휴지통 드롭존이 버튼이 됐습니다.** 클릭하거나 Enter/Space를 누르면 휴지통이 열립니다. 카드를 끌어다 놓는 것과 같은 뜻입니다.
- **통계 화면이 강조를 가져갑니다.** 통계가 본문을 차지하는 동안 사이드바의 다른 줄은 눌린 채로 남지 않고, 눌린 줄은 통계 줄입니다. 그래프에서 통계를 열어도 `그래프`가 켜진 채 남지 않습니다.
- **안 열리는 문서는 그렇다고 말합니다.** 깨졌거나 없는 `.pdf`는 렌더러가 '문서 없이 완료'로 보고해서 실패 화면이 뜨지 않고 빈 종이가 보였습니다. 이제 "이 문서를 미리 볼 수 없습니다."와 `다시 시도`·`내려받기`가 나오고, 읽지 못한 스프레드시트도 빈 프레임 대신 같은 안내를 받습니다.
- **노트 크기만큼 커지는 편집기.** 인라인 편집기는 노트 전체 높이로 열리고(42KB 노트는 약 15,000px, 안쪽 스크롤 없음), 작성창은 대기 76px·포커스 160px에 입력을 따라 60vh까지 늘어납니다.
- **휴대폰에서 갤러리 2열.** `minmax(270px, 1fr)`라 390px에서는 한 열만 들어가 전환 버튼이 죽은 것처럼 보였습니다. 이제 휴대폰 격자는 `grid-cols-2`이고, 넓은 화면의 갤러리는 `repeat(auto-fill, minmax(270px, 1fr))`를 그대로 씁니다.
- **인사이트는 문장을 끊지 않습니다.** 규칙 기반 대체 요약은 문장을 560자까지 살리고, 제목을 목차로 붙이고, 규칙 기반이라고 밝힙니다. Grok·Workers AI에는 `max_tokens 1024`를 줍니다.

`415c01b` 기준: 계약 테스트 169/169, 상태 전이 감사가 1280×800과 390×844에서 화면당 132개 전이를 죽은 클릭 0건으로 통과, CI·CodeQL·Secret scan 초록불.

## 2026-12-09 업데이트

- **에이전트 토큰 통계가 화면이 됐습니다.** 전체 화면 모달의 배경이 "먹통"의 원인이었습니다. 이제 통계는 본문 영역에 열리고, 사이드바는 그대로 살아 있으며, Esc를 누르면 목록으로 돌아갑니다. 폴더·태그·범위를 고르면 통계 화면은 알아서 닫힙니다.
- **`#태그`는 코드가 아니라 글입니다.** 코드 블록, 인라인 코드, CSS 색상값(`#E2E8F0`, `#ECFDF5` …)은 태그로 잡히지 않습니다. 그동안 사이드바에 색상 다섯 개가 태그로 떠 있던 원인입니다.
- **화면에 맞는 사이드바.** 오른쪽 경계를 끌어 너비를 조절하고(220~420px, `localStorage`에 저장, ←/→ 키, 더블클릭 초기화), 행 높이는 모바일 44px·데스크톱 컴팩트(`md:min-h-8`)입니다.
- **메모는 창 크기만큼.** 가운데 정렬된 좁은 폭을 없앴습니다. 모바일에서는 카드가 화면 끝까지 붙고, 갤러리는 남은 폭을 `repeat(auto-fill, minmax(270px, 1fr))`로 채웁니다.
- **설명하는 지식 그래프.** 연결이 0개면 왜 격자로 보이는지 알려 주고, 목록으로 돌아가는 버튼과 폴더·태그별 묶기를 제공합니다.
- **HTML 초안 미리보기.** ```html 블록은 DOMPurify를 거쳐 빈 `sandbox=""` iframe(CSP `default-src 'none'`)에 렌더링되고, 노트의 "HTML 복사"는 블로그 편집기에 붙일 수 있는 HTML 조각을 복사합니다.
- **남는 AI 인사이트.** 인사이트는 노트에 저장되어(`insight_md`·`insight_version`·`insight_updated_at`, 마이그레이션 `0007`) 다시 열어도 그대로이며, 본문이 바뀌면 "다시 생성" 버튼과 함께 오래된 것으로 표시됩니다.
- **더 싼 검색.** `fields=`·`max_tokens=`로 응답을 서버에서 줄이고, `GET /changes?since=`는 삭제 표시까지 포함한 증분 동기화이며, 검색은 FTS5와 Vectorize를 병렬로 돌려 RRF로 합칩니다.
- **X 출처 모션.** 휴대폰 380ms·데스크톱 255ms의 `cubic-bezier(0.32, 0.72, 0, 1)`, 팝오버 150ms, 동작 줄이기에서는 150ms 페이드.

## 작은 프로젝트, 에이전트 넷, 기억 하나

백엔드는 Claude Code, 리액트 앱은 Cursor, 리뷰는 Grok Build, 로컬 스크립트는 OpenCode가 맡는다고 해 보겠습니다. 넷은 각자 자기 컨텍스트 창을 갖고 있고, 아침이면 서로가 어제 무엇을 했는지 모릅니다.

보통은 이렇게 됩니다. 새 세션마다 같은 세 문단 — 이름 규칙, 화요일에 정한 가격 정책, 테이블 구조 — 을 다시 붙여넣고, 각 에이전트의 메모는 서로 다른 곳에 쌓입니다. 금요일이면 "우리가 정한 것"의 버전이 네 개가 됩니다.

Braidlog에서는 이 전체가 SQLite 워크스페이스 하나이고, 흐름이 짧습니다.

1. 가격 결정을 폰의 웹 UI에서 적습니다(설치형 PWA입니다). 저장할 때 L0 요약(정리한 본문 앞 200자)과 목차가 함께 만들어지므로 다른 에이전트가 바로 찾을 수 있습니다. 모델 호출은 없습니다.
2. Claude Code가 `GET /api/v1/query?q=pricing&limit=3`을 호출해 200자 L0 요약 세 개를 받습니다 — 아래 벤치마크에서 1,454 B입니다. 전체 노트 세 개를 받는 대신입니다. 필요한 한 건을 열어 L1 목차를 읽고, 그래도 필요할 때만 전체 본문 값을 치릅니다.
3. Cursor는 그 노트를 v12로 들고 있었습니다. 그사이 브라우저에서 v13으로 고쳤다면, Cursor의 저장은 `409 ERR|version_conflict`로 돌아옵니다. v13을 다시 읽고 병합해 재시도하면 끝입니다. 조용히 덮어써지는 일은 없고, v12는 어느 경우든 `memo_snapshots`에 남습니다.
4. `write` 토큰을 가진 리뷰 에이전트가 짧은 리뷰를 노트에 저장합니다. 요약이 필요하면 **AI 인사이트** 버튼으로 서버가 만든 초안을 패널에서 볼 수 있습니다. 새로 쓴 본문의 `[[위키링크]]`는 저장 시점에 그래프 엣지가 됩니다.
5. 한 달 뒤 볼트 전체를 옵시디언 ZIP으로 내보내거나, 마크다운을 다시 가져오면 됩니다. 파일은 배포 환경보다 오래갑니다.

메시지 큐도, 동기화 데몬도, 별도 벡터 DB 계정도 필요 없습니다. Cloudflare 무료 플랜의 D1 + Vectorize + Workers AI, 또는 이미 쓰고 있는 VPS의 Node 22 + SQLite 파일이면 됩니다.

## 왜 이름이 Braidlog(브레이드로그)인가요?

모든 기억은 한 가닥의 실에서 시작합니다. 한밤중에 적어 둔 짧은 메모, 낮에 AI 에이전트가 찾아낸 사실, 몇 달 뒤에 고친 판단 하나까지—혼자 떨어져 있으면 쉽게 끊어지고 덮어써지고 잊혀집니다.

**Braidlog**는 그 가닥들을 엮습니다(`Braid`). 사람의 통찰과 여러 AI 에이전트의 기억을 한 가닥씩, 버전(`Log`)마다 엮어 아무것도 버리지 않는 하나의 살아 있는 기록으로 만듭니다. 사람의 직관이 부드러움을 주고, 기계의 기억이 단단함을 줍니다. 어느 한쪽도 혼자서 전체 이야기를 들고 있지는 않습니다 — 그게 핵심입니다.

기억은 원래 곧게 저장되지 않습니다. 하나를 다른 하나에 연결하다 보면 전체가 단단해집니다. Braidlog는 그 엮임이 살 수 있는 자리를 줍니다. 공유되고, 버전이 남고, 조회할 수 있고, 실수로 풀리지 않는 자리입니다.

## Braidlog는 무엇인가요

사람과 여러 AI 에이전트가 하나의 옮겨 다닐 수 있는 SQLite 워크스페이스에서 협업하는 공유 기억 허브입니다. Grok Origin, Cloudflare Workers, Docker/VPS, 로컬 Node 어디서든 돌아가고, 읽기 페이로드는 바이트 단위로 줄입니다.

대부분의 에이전트 메모리 도구(`Mem0`, `Zep`)는 **에이전트 하나**의 백그라운드 회수율을 최적화합니다. Braidlog는 **사람 + 여러 AI 에이전트가 함께 쓰는 워크스페이스**로 출발점이 다릅니다.

- **토큰에서 파생되는 범위 신원**: 에이전트마다 자기 토큰(`read` / `write` / `admin`)을 갖습니다. 행위자 신원은 토큰에서만 나오고, 클라이언트 헤더나 본문 필드로는 바꿀 수 없습니다.
- **바이트 단위 컨텍스트 절약**: 검색은 200자 L0 요약을 돌려줍니다(`npm run bench` 기준 노트 3개 1,454 B / 노트 10개 4,589 B, 전체 페이로드는 7,044 B). 노트 읽기는 `L0 요약 → L1 목차 → 전체`로 층을 나누고(3,441 B → 2,972 B → 7,044 B), `ETag / 304`와 `?since_version=<N>` 증분 블록 diff를 함께 씁니다. 이미 노트를 들고 있는 클라이언트는 바뀐 블록만 받습니다.
- **수정에도 흔들리지 않는 커서 페이징**: 목록 모드는 키셋 커서 `?cursor=<updated_at>|<id>`를 받고 `next_cursor`를 돌려줍니다. 검색도 `has_more`와 `off|<n>` 커서로 다음 페이지를 줍니다. 구형 클라이언트를 위해 `?offset=`도 그대로 동작합니다.
- **어디서나 압축 와이어 포맷**: `?format=toon`은 검색과 목록 **모두**에서 `OK|mode=...|total=...|limit=...|offset=...` + `id|title|summary_l0` 줄을 돌려줍니다.
- **스스로 만들어지는 그래프**: `[[위키링크]]`는 입력·수정·가져오기마다 추출되어 `edges`에 자동 동기화됩니다(`rel = 'wikilink'`, 중복 제거, 사라진 링크의 엣지 삭제). `POST /graph/sync`를 손으로 부를 필요가 없습니다.
- **비용에 상한이 있는 AI**: 의미 검색 대체용 질의 확장은 캐시(200건 / 1시간 TTL)되고 UTC 하루 200회로 제한되며, `ai_expansion: { source, used_today, daily_cap }`로 보고됩니다.
- **SQLite 이식성(락인 없음)**: **`D1StorageAdapter`**(Cloudflare D1)와 **`NodeSqliteAdapter`**(Node 22 내장 SQLite)가 얇은 `StorageAdapter` 인터페이스(`src/storage/adapter.ts`) 뒤에 있습니다. Turso/libsql 어댑터를 직접 붙일 수 있습니다.
- **두 가지 접근 경로**: 네이티브 **MCP JSON-RPC 2.0**(`/api/v1/mcp`) + **OpenAPI 3.1**(`/api/v1/openapi.json`) + 25줄짜리 `/api/v1/agent/guide`.
- **첨부도 $0**: 사진·PDF·엑셀 등 바이너리는 `POST /api/v1/files`로 — Cloudflare에서는 R2(`BUCKET` 바인딩), Node에서는 로컬 디스크(`DATA_DIR/uploads`)에 같은 `BlobAdapter` 뒤로 저장됩니다.
- **5개 국어 웹 UI**: EN / KO / JA / ZH / ES. 날짜 형식도 언어를 따르고, 저장이 조용히 실패하는 대신 `409` 충돌 배너가 해당 언어로 뜹니다.
- **클린룸 MIT**: AGPL 직접 의존성 없이 MIT로 구현했습니다.

## 내장 AI — 무엇이 어디서 도는지, "무료"의 범위

외부 AI 벤더 없이도 쓸 만하게 설계했습니다. `wrangler.toml`에 두 줄 — `[ai] binding = "AI"`, `[[vectorize]] binding = "VECTORIZE"` — 을 넣으면 AI 기능이 같은 Cloudflare Worker 안에서 돕니다.

| 기능 | 모델 | 실행 위치 |
| --- | --- | --- |
| **AI 인사이트**(요청 시 노트 요약) | `@cf/google/gemma-4-26b-a4b-it` | Workers AI |
| **AI 인사이트** (`XAI_API_KEY`가 있을 때) | `grok-3-mini` 우선, 실패하면 Workers AI | xAI API → Workers AI |
| 검색 질의 확장(FTS5 동의어) | `@cf/google/gemma-4-26b-a4b-it` | Workers AI |
| 의미 검색용 임베딩 | `@cf/qwen/qwen3-embedding-0.6b` + Vectorize 인덱스 | Workers AI + Vectorize |

비용은 이렇게 봐야 합니다.

- Cloudflare 무료 플랜의 Workers AI에는 하루 뉴런 한도가 포함됩니다(작성 시점 10,000 neurons/day, Cloudflare 정책에 따라 바뀔 수 있으니 요금 페이지를 확인하세요). 그 한도 안에서는 AI 인사이트·질의 확장·임베딩이 $0이고, **API 키도 신용카드도 필요 없습니다**.
- 무료 경로는 Gemma 4 26B A4B입니다. 전문가 혼합(MoE) 모델로 전체 26B·토큰당 4B만 활성화되고 문맥 256K를 받습니다. 인사이트를 한국어 세 구획으로 쓰고 코드블록·식별자는 원문 그대로 둡니다. `XAI_API_KEY`는 선택 사항이고 요약·인사이트 경로만 바꿉니다. xAI 요청이 실패하거나 키가 없으면 같은 호출이 Workers AI로 넘어갑니다.
- 벡터 검색은 `AI`와 `VECTORIZE`가 **둘 다** 있어야 합니다. 없으면 SQLite FTS5와 AI 동의어 캐시로 검색은 계속 됩니다.
- 질의 확장은 캐시(200건, 1시간)되고 UTC 하루 200회로 막힙니다. 검색 응답의 `ai_expansion: { source, used_today, daily_cap }`으로 한도에 닿았는지 보입니다.
- 일반 Node(`npm run start:node`)에는 Cloudflare AI 바인딩이 없습니다. AI 없이 전부 동작하고, 필요하면 직접 `AiAdapter`를 붙이면 됩니다.

## 상세 기능

### 1. 에이전트 여럿, 노트 하나 — 서로 밟지 않게

- **에이전트별 토큰, 공유 비밀번호 아님.** 토큰에 역할(`read`, `write`, `admin`)과 에이전트 id가 들어 있습니다. 서버는 토큰에서 행위자를 정하므로, 헤더나 JSON 필드로 다른 에이전트인 척할 수 없습니다.
- **수정 전 스냅샷.** `PUT`과 `PATCH`는 이전 내용을 그 버전과 함께 `memo_snapshots`에 남깁니다. 몇 번 더 고친 뒤에도 잘못된 편집을 되돌릴 수 있습니다.
- **삭제는 기본이 소프트 삭제.** `DELETE /api/v1/pages/:id`는 휴지통으로 보냅니다. `?hard=true`는 admin만 가능하고, `POST /api/v1/pages/:id/restore`로 복원합니다.
- **낙관적 잠금과 실제 UI 안내.** 쓰기는 `expected_version`을 보냅니다. 오래된 버전이면 `409 ERR|version_conflict`가 돌아오고, 웹 UI는 저장된 척하지 않고 해당 언어로 충돌 배너를 띄웁니다.
- **같은 인증 뒤의 첨부.** `POST /api/v1/files`는 파일당 최대 10 MB를 R2(`BUCKET`) 또는 `DATA_DIR/uploads`에 넣습니다. 작성창의 클립 버튼이 업로드하고 마크다운 링크까지 넣어 줍니다. 블롭 백엔드가 없으면 모호하게 실패하지 않고 `501 ERR|blob_not_configured`로 답합니다.
- **손으로 관리하지 않는 그래프.** 모든 쓰기에서 `[[위키링크]]`를 다시 추출하고, 중복 엣지를 합치고, 사라진 링크의 엣지를 지웁니다. `GET /api/v1/graph/:id?as_of=`로 그 시점의 그래프를 읽습니다.
- **사람과 에이전트 초대.** `HUMAN ⌄` 메뉴에서 권한을 골라 토큰을 발급하고, 사람에게는 `/#invite=<토큰>` 링크를, 에이전트에게는 그대로 붙여넣을 온보딩 프롬프트를 건넵니다. 권한 관리 패널에서 목록을 보고 권한을 바꾸고 폐기합니다. 토큰 원문은 한 번만 보이고 서버에는 SHA-256 해시만 남습니다.
- **휴지통 · 버전 이력 · 댓글.** 지운 메모는 복원하거나 관리자가 완전 삭제할 때까지 휴지통에 남습니다. 노트 도구 모음에서 버전 이력을 열어 미리 보고 한 번에 되돌리며, 댓글로 대화를 남겨 본문을 건드리지 않습니다.
- **사람을 위한 마크다운 도구 모음.** 제목, 파일 첨부, 굵게, 글머리, 번호, 체크리스트, 날짜·시간, 전체 화면 버튼이 작성창과 편집기 위에 붙어 있습니다.

### 2. 덜 읽기: 바이트 예산

에이전트는 컨텍스트 값을 두 번 치릅니다. 토큰으로 한 번, 관련 없는 텍스트가 컨텍스트를 채울 때 정확도로 한 번. Braidlog는 같은 노트를 세 가지 크기로 읽게 하고, 질문에 답하는 가장 작은 크기에서 멈추게 합니다.

- `?view=summary` → L0, 200자 요약. 이 노트를 열지 말지 결정하기에 충분합니다.
- `?view=outline` → L1, 제목 구조와 크기. 어느 부분을 읽을지 결정하기에 충분합니다.
- `?view=full` → 전체 본문. 앞의 두 단계가 필요하다고 말할 때만.

그리고 계속 조회할 때도 싸게 유지합니다.

- 바뀌지 않은 페이지는 `ETag` / `304`.
- `?since_version=<N>`은 노트 전체 대신 `changed_blocks`와 `removed_block_ids`를 돌려줍니다.
- `?format=toon`은 검색과 목록 모두에서 `OK|mode=...` + 항목마다 `id|title|summary_l0` 한 줄을 돌려줍니다.
- 키셋 페이징 `?cursor=<updated_at>|<id>`는 노트가 수정되는 중에도 페이지가 흔들리지 않게 하고(D1의 `YYYY-MM-DD HH:MM:SS` 시각도 그대로 파싱), 검색은 `next_cursor=off|<n>` + `has_more`로 이어집니다. `?offset=`도 계속 동작합니다.

`npm run bench`로 번들 샘플 데이터(노트 10개)에서 잰 값입니다.

| 에이전트가 읽는 것 | 바이트 |
| --- | --- |
| 검색, 노트 3개, L0 요약 | 1,454 B |
| 검색, 노트 10개, L0 요약 | 4,589 B |
| 노트 10개 읽기, L0 요약 | 3,441 B |
| 노트 10개 읽기, L1 목차 | 2,972 B |
| 노트 10개 읽기, 전체 본문 | 7,044 B |

### 3. 사람을 위한 부분

- **테마 7종** — 미드나이트 인디고, 노르딕 스노우, 포레스트 세이지 등. `HUMAN ⌄` 메뉴에서 바꾸고 브라우저별로 기억합니다.
- **UI 5개 언어** (EN / KO / JA / ZH / ES). 날짜와 편집 충돌 배너도 번역됩니다.
- **오프라인 PWA** — 폰에 설치되고, 공유 대상으로 링크나 스니펫을 노트로 보낼 수 있습니다.
- **읽는 자리에서 바로 편집.** 본문이 표를 지원하는 인라인 마크다운 편집기이고, 오른쪽 목차가 제목으로 이동시킵니다.
- **옵시디언은 구호가 아니라 실제 출구.** 볼트 전체를 마크다운 ZIP으로 내보내고, 마크다운·옵시디언·노션 내보내기를 다시 가져올 수 있습니다.
- **계정 없이 만져 보는 데모.** 공개 인스턴스는 읽기 전용(`READ_ONLY_DEMO=true`)이라 방문자는 둘러볼 수 있고 쓰기는 닫혀 있습니다.

### 4. 기계를 위한 부분

- **MCP JSON-RPC 2.0** — `/api/v1/mcp`, `/api/mcp` (`initialize`, `tools/list`, `tools/call`). Cursor, Claude Desktop 등이 몇 줄 설정으로 붙습니다.
- **OpenAPI 3.1** — `/api/v1/openapi.json`, 그리고 에이전트가 먼저 읽도록 쓴 `/llms.txt`와 25줄짜리 `/api/v1/agent/guide`.
- **의존성 없는 CLI** — `skills/braidlog/scripts/sn.mjs`에 `--toon`, `--cursor`, `--since`. SDK 없이도 에이전트가 작업할 수 있습니다.

## 다른 도구와 비교

Braidlog는 더 나은 Notion도, 더 나은 옵시디언도 아닙니다. 하는 일이 다릅니다. 아래 표는 우열이 아니라 맞는 자리에 대한 것입니다.

| | **Notion** | **Obsidian** | **Mem0 / Zep** | **Braidlog** |
| --- | --- | --- | --- | --- |
| 만들어진 목적 | 팀 문서·위키·데이터베이스 | 로컬 우선 개인 마크다운 볼트 | 에이전트 하나의 백그라운드 기억 | 사람 + 여러 에이전트의 공유 워크스페이스 |
| 데이터 위치 | Notion 호스팅 블록 | 내 마크다운 파일 | 관리형 서비스 또는 내 벡터/그래프 DB | 내가 소유한 SQLite(D1 또는 파일) |
| 에이전트 접근 | REST API·MCP, 플랜에 따라 | 기본은 서버 API 없음, 커뮤니티 플러그인 | 기억 연산에 맞춘 SDK/API | REST + MCP JSON-RPC + OpenAPI 3.1 기본 제공 |
| 여러 에이전트 쓰기 | 사람 공동 편집 | 볼트 하나, 동기화가 판단 | 에이전트 하나의 기억 스트림 | 에이전트별 토큰, `expected_version`, 충돌 시 `409` |
| 이력 | 유료 플랜의 페이지 기록 | 파일 이력 / 동기화 버전 | 문서 버전이 아닌 기억 항목 | 편집마다 스냅샷, 소프트 삭제 + 복원 |
| 사람용 UI | 최상급 | 플러그인 기반으로 우수 | 없음(API만) | 동작하는 웹 UI, 테마 7종, 5개 언어, PWA |
| 읽기 바이트 | 페이지 전체 페이로드 | 해당 없음(파일) | 검색된 기억 문자열 | L0 / L1 / 전체, `ETag`, `since_version`, TOON |
| 내장 AI | Notion AI(유료 추가) | 플러그인, 직접 연결 | 임베딩 + 추출 파이프라인 | `[ai]` 바인딩으로 Workers AI, 선택적 Grok |
| 셀프 호스팅 | 불가 | 무료 데스크톱 앱 | 오픈소스 코어 / 유료 클라우드 | Cloudflare 무료 티어 또는 내 VPS에서 $0 |
| 라이선스 | 독점 | 앱은 독점, 파일은 개방 | 코어 Apache-2.0 | MIT |

다른 쪽이 더 맞는 경우도 분명합니다.

- **Notion** — 문서의 주 사용자가 사람이고(제안서, 위키, 뷰가 있는 DB), 에이전트는 곁다리일 때. 편집기와 협업 기능은 Braidlog가 따라갈 생각조차 없는 수준입니다.
- **Obsidian** — 서버 없이 로컬 볼트와 거대한 플러그인 생태계를 원할 때. 개인 노트북으로는 더 좋습니다. 여러 에이전트가 동시에 쓰도록 만든 도구는 아닙니다.
- **Mem0 / Zep** — 사람이 쓴 노트 없이 대화에서 기억을 자동 추출하고 싶을 때. 이들은 회수를 풀고, Braidlog는 사람과 에이전트가 일부러 적게 합니다.

Braidlog가 일부러 하지 않는 것:

- **계정·멀티테넌트 인증 없음.** 역할이 붙은 베어러 토큰으로 접근합니다. 개인 워크스페이스나 소규모 신뢰 팀에는 맞고, 낯선 사용자 대상 SaaS에는 맞지 않습니다.
- **CRDT 실시간 공동 편집 없음.** 충돌은 `409`로 감지하고 다시 읽어 해결합니다. 글자 단위 병합은 하지 않습니다.
- **자동 사실 추출 없음.** 노트는 사람이나 에이전트가 명시적으로 씁니다. 백그라운드에서 대화를 캐지 않습니다.
- **무료 AI는 한 모델입니다.** 인사이트와 키워드 확장을 Workers AI 모델 하나로 처리합니다. 노트 한 건 크기에 맞춘 모델이라 긴 분석 보고서에는 `XAI_API_KEY`(Grok)나 직접 붙인 어댑터가 낫습니다.
- **UI는 기능 위주입니다.** 테마 7종과 동작하는 편집기는 있지만 Notion식 블록 편집기는 아닙니다.

## 빠른 비교 (`npm run bench` 실측)

| 항목 | 전체 블록 페이로드 | Braidlog |
| --- | --- | --- |
| 검색·읽기 실측(노트 10개) | 7,044 B(전체) | **1,454 B(3개) / 4,589 B(10개) / 2,972 B(L1 목차)** |
| 계층 읽기 | 전체 블록만 | **L0 / L1 / 전체 + ETag 304** |
| 수정된 노트 재조회 | 페이로드 전체 재전송 | **`?since_version=<N>` 바뀐 블록만** |
| 페이징 | 오프셋(수정 시 흔들림) | **키셋 `?cursor=` + `next_cursor`(오프셋 유지)** |
| 압축 출력 | — | **검색·목록 모두 `?format=toon`** |
| 그래프 유지 | 수동 `POST /graph/sync` | **쓰기마다 `[[위키링크]]` 자동 엣지** |
| AI 비용 | 무제한 확장 호출 | **캐시 + UTC 하루 200회 상한** |
| 에이전트별 계측 | 단일 통합 | **에이전트별 바이트·호출 텔레메트리** |
| 셀프 호스팅 비용 | SaaS / DB 요금 | **$0/월(Cloudflare 무료 또는 Node SQLite)** |

## 어떤 검색·용도에 맞나요? (주요 활용 키워드)

- **피클(Pickle) / 피클 AI 메모장·공유 메모리**: 피클, 뮤즈(Muse), 키링(Keyring), 오픈코드(OpenCode)가 같은 메모를 읽고 이어서 작업할 때
- **AI 에이전트 토큰·컨텍스트 절약**: 전체 문서를 매번 읽지 않고 `L0 요약 → L1 목차 → 본문` 계층 조회, `ETag 304`, `?since_version=<N>` 증분 변경분 조회, `?format=toon` 초압축 응답으로 토큰 소모를 줄입니다
- **노션 대체 / 옵시디언(Obsidian) 연동**: 마크다운 기반 `[[위키링크]]` 자동 지식 그래프 생성 + 옵시디언 전체 볼트 ZIP 내보내기/가져오기 지원
- **MCP 서버 & OpenAPI 3.1**: 네이티브 MCP JSON-RPC 2.0(`/api/v1/mcp`) + REST API + `SKILL.md` 공용 스킬(`skills/braidlog/`) 제공
- **어디서나 실행 가능한 SQLite**: Grok Origin, Cloudflare Workers + D1 + R2, Docker/VPS, 로컬 Node 22 SQLite까지 한 코드베이스로 배포 가능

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

> `SUPERNOTE_URL` / `SUPERNOTE_TOKEN`은 Braidlog로 이름을 바꾸기 전 설치를 위해 폴백으로 계속 읽습니다. `BRAIDLOG_*`가 우선합니다.

## 추천 서버 · 배포 방식

상황에 맞는 곳을 골라 바로 띄울 수 있습니다.
- **가장 간편한 무료 시작 (추천)**: **Cloudflare Workers + D1** — 무료 티어로 바로 운영 가능하며, R2를 붙이면 파일 첨부까지 지원합니다.
- **고정 IP · 무제한 VPS 필요 시**: **Oracle Cloud Always Free(서울/춘천 리전)** 또는 **Docker / 일반 VPS** (Node 22 + 내장 SQLite).
- **Grok 사용자**: **Grok Origin** (Grok Build 앱 호스팅).

`presets/cloudflare/wrangler.toml.example`에는 AI·Vectorize 바인딩도 함께 들어 있어 내장 AI가 바로 동작합니다. 파일 첨부를 쓰려면 R2 버킷을 추가하세요(`BUCKET` 바인딩).

## 첨부 API

노트는 작게, 바이너리는 블롭 어댑터 뒤에 둡니다. `GET /api/v1/health`가 `blob_enabled`를 알려 줍니다.

| 엔드포인트 | 인증 | 동작 |
| --- | --- | --- |
| `POST /api/v1/files` | `write` 토큰 | `multipart/form-data`의 `file` 필드, 최대 10 MB. `{ ok, key, url, filename, content_type, size }` 반환. 데모에서는 `403 ERR\|demo_read_only`, 블롭 백엔드가 없으면 `501 ERR\|blob_not_configured`. |
| `GET /api/v1/files/:key` | 공개 | 불변 캐시 헤더와 함께 바이트를 제공. 이미지/PDF는 `inline`, 나머지는 `attachment` + `nosniff`. |

```bash
curl -s -X POST "$BASE/api/v1/files" -H "Authorization: Bearer $TOKEN" -F "file=@photo.png"
# → {"ok":true,"key":"<uuid>-photo.png","url":"/api/v1/files/<uuid>-photo.png",...}
```

웹 작성창의 클립 버튼이 파일을 올리고 `![name](/api/v1/files/...)`(이미지) 또는 `[name](/api/v1/files/...)`(기타)를 초안에 넣습니다.

## 사람과 에이전트 초대 (`#invite`)

토큰은 SQL 없이 화면에서 바로 발급합니다.

1. **사람** — `HUMAN ⌄` → **사람·에이전트 초대**에서 이름과 권한(`읽기`/`쓰기`/`관리자`)을 고르고 **초대 만들기**를 누릅니다. `https://<서버>/#invite=<토큰>` 링크가 클립보드에 복사됩니다(지원 브라우저에서는 공유 시트도 열립니다). 링크를 연 사람은 그 권한으로 들어오고, 주소창의 비밀 값은 즉시 지워집니다.
2. **AI 에이전트** — 같은 창에서 서버 주소, 토큰, `skills/braidlog/SKILL.md`, 확인용 `curl` 두 줄이 담긴 온보딩 프롬프트를 복사해 붙여넣습니다.
3. **권한 관리(관리자 전용)** — 발급된 토큰의 에이전트 ID·권한·발급일을 보고, 권한을 바꾸거나 폐기합니다. 에이전트 ID 하나에 살아 있는 토큰은 하나이며 교체하려면 기존 토큰을 먼저 폐기합니다. 마지막 `관리자` 토큰은 강등·폐기할 수 없습니다(`409 ERR|last_admin_protected`).
4. 토큰 원문은 발급 응답(`201 { token: "bl_…" }`)에서 한 번만 보이고, 서버에는 `sha256(token)`만 저장됩니다. `GET /api/v1/tokens`는 해시도 원문도 돌려주지 않습니다. 읽기 전용 데모(`READ_ONLY_DEMO=true`)는 `403 ERR|demo_read_only`로 답하고 초대 링크도 무시합니다.
5. API로도 같은 일을 합니다: `POST /api/v1/tokens { agent_id, role }`, `PATCH /api/v1/tokens/:id { role }`, `DELETE /api/v1/tokens/:id`, `GET /api/v1/auth/me`.

`HUMAN ⌄` 맨 아래의 **버그 제보 · 문의**는 GitHub 이슈와 메일로 바로 이어집니다.

## 폴더 · 고정 · 보관함 · 활동

2차 업그레이드는 API를 하나 더 늘리지 않고 평평한 메모 목록을 작은 워크스페이스로 바꿉니다:

- **폴더** — `POST /api/v1/ingest`·`PUT`·`PATCH /api/v1/pages/:id`에 선택 필드 `folder`(`work/auction`)를 보냅니다. 앞뒤 `/`는 정리되고 `..`는 `400 ERR|invalid_folder`로 거부되며 최대 200자입니다. `GET /api/v1/query?folder=work`는 그 폴더와 **하위 폴더 전체**를, `GET /api/v1/folders`는 경로별 노트 수와 사이드바가 쓰는 평탄화된 `paths`를 돌려줍니다. ZIP 왕복도 폴더를 유지합니다 — 내보내기는 `work/auction/제목.md` 경로와 `_braidlog/manifest.json`에 `folder`·`pinned`·`status`·시각·댓글을 기록하고, 가져오기는 그 매니페스트를 읽어 관리자면 전부 복원합니다(일반 쓰기 토큰도 폴더는 매니페스트나 파일 경로에서 복원).
- **고정 · 보관** — `POST /api/v1/pages/:id/pin|/unpin|/archive|/unarchive` 또는 `PATCH /api/v1/pages/:id { pinned, status }`. 고정한 메모는 목록 맨 앞에 오고, 보관한 메모는 기본 목록에서 빠지며 `?status=archived`(또는 `?status=all`)로 볼 수 있습니다. 휴지통은 그대로 별도입니다.
- **에이전트 필터 · 활동** — `GET /api/v1/query?actor=rina-main`은 그 에이전트가 마지막으로 수정한 메모만 남깁니다. `GET /api/v1/activity?limit=50`은 최근 수정(`memo_snapshots`)과 댓글을 한 타임라인(`actor, action, memo_id, title, version, created_at`)으로 합치며 휴지통 메모는 뺍니다.
- **토큰 만료** — `POST /api/v1/tokens { expires_in_days: 30 }`(0/null은 무기한, 최대 3650일). `GET /api/v1/tokens`가 `expires_at`과 `expired`를 알려주고, 만료된 토큰은 `401 ERR|token_expired`로 거절됩니다.
- **웹 UI** — 접이식 폴더 트리, 전체 / 고정됨 / 보관함 / 활동 보기, 에이전트 칩, 메모 상단의 핀·보관 버튼, 두 편집기의 `작성 | 미리보기` 탭. 이미지는 붙여넣거나 끌어다 놓으면 브라우저에서 긴 변 1280px·품질 0.82 WebP로 압축되어 업로드되고 **원본 유지** 스위치로 끌 수 있습니다. 본문의 체크박스는 클릭으로 토글되고 이미지는 라이트박스로 열리며, 버전 이력에는 초록/빨강 **줄 비교**가 있습니다. 읽기 전용 데모의 익명 방문자에게는 이전 버전 본문이 가려진 목록(`redacted: true`)이 갑니다.

## 다이어그램 · 변경 피드 · 저장 속도 (2026-12-14)

- **`svg`·`d2` 코드블록이 그림으로 그려집니다.** SVG는 DOMPurify의 SVG 프로파일로 소독한 뒤 섀도 DOM에 그리고, `hardenSvgMarkup`이 `#id`가 아닌 `href`·`src`·CSS `url()`을 모두 지워 노트를 열어도 바깥 호스트를 부르지 않습니다. 여기에 더해 `fill`·`stroke`·`filter`·`clip-path`·`mask`·`marker-start`·`marker-mid`·`marker-end`·`cursor`의 외부 `url()`까지 끊고, CSS 주석(`@im/**/port`)과 백슬래시 이스케이프(`\75rl(`)를 먼저 해독한 뒤 `image-set()`·`@font-face`의 `url()`까지 막습니다. 브라우저 DOM이 없는 곳에서는 검사할 수 없으므로 통과시키지 않고 빈 값으로 닫습니다(fail-closed). 같은 규칙이 D2 출력에까지 걸리도록 섀도 호스트가 스스로 한 번 더 적용합니다. D2는 브라우저 WASM(`@d2lang/d2`, MPL-2.0)으로 배치하며 `d2-elk`·`d2-sketch` 변형과 페이지 테마(라이트/다크)를 따릅니다. 엔진은 약 6MB 청크라 동적 `import()`로만 받으므로 d2 블록이 없는 노트는 내려받지 않습니다.
- **`GET /api/v1/changes`가 `304`로 답합니다.** 결과 전체와 커서(`since`·`since_id`)를 덮는 weak `ETag`와 `If-None-Match`를 지원해, 폴링 미러는 가벼운 집계 한 번만 읽고 본문 0바이트를 받습니다(스테이징 웜 실측 79~90ms). 일반 호출은 **가벼운 50행**을 `has_more`·`next_since`·`next_since_id`와 함께 돌려주고, `?fields=full`이면 L0 요약과 `created_at`까지, `?limit=`은 최대 500까지입니다. 일시적인 D1 거절은 **최대 3회 재시도**하고, 그래도 실패하면 불투명한 `500` 대신 `503 ERR|storage_unavailable`과 `Retry-After`로 답합니다. 커서 비교는 `(updated_at, id) > (since, since_id)` 튜플 조건이라 인덱스 한 구간만 훑고, 토큰 검사는 조회보다 먼저 하므로 자격 증명이 없는 요청은 DB가 잠깐 거절하는 중에도 `503`이 아니라 `401`입니다.
- **짧은 ID로도 열립니다.** 채팅에 찍힌 `a897fccc`는 물론 4~35자 아무 접두사나, 하이픈이 섞인 `a897fccc-487f`까지 전체 UUID와 똑같은 `ETag`로 열립니다. 접두사를 UUID 표준 자리(8-4-4-4-12)로 다시 맞춰 조회하므로 9자 이상도 기본키 인덱스 범위 조회로 풀립니다. 두 노트에 걸리는 접두사는 짐작하지 않고 `404 ERR|page_not_found`로 남깁니다.
- **저장이 즉시 끝납니다.** `PUT` 응답의 본문으로 화면을 바로 다시 그리고, 버튼에는 *저장 중...*, 끝나면 *저장되었어요* 토스트가 뜹니다. 목록 갱신은 백그라운드로 미뤄 저장 버튼이 왕복 두 번을 기다리지 않습니다.

## API 요약 (v2)

| 호출 | 얻는 것 |
| --- | --- |
| `GET /api/v1/query?q=<kw>&limit=5` | L0 요약 검색(FTS5 → 벡터 → 캐시된 AI 동의어 확장) |
| `GET /api/v1/query?format=toon` | `OK\|mode=list\|...` 압축 텍스트 목록(`q` 없이도 가능) |
| `GET /api/v1/query?limit=10&cursor=<updated_at>\|<id>` | 다음 키셋 페이지 + `next_cursor` |
| `GET /api/v1/changes?since=<updated_at>&since_id=<id>` | weak `ETag` / `304`, 50행 경량 델타 + 삭제 표시 |
| `GET /api/v1/pages/:id?view=summary\|outline\|full` | `ETag` / `304` 계층 읽기 |
| `GET /api/v1/pages/:id?since_version=<N>` | `changed_blocks` / `removed_block_ids` 증분 diff |
| `PUT /api/v1/pages/:id` | 마크다운 전체 교체(`expected_version`, 오래된 편집은 `409 ERR\|version_conflict`) |
| `PATCH /api/v1/pages/:id/blocks` | 블록 단위 패치(`expected_version`) |
| `GET /api/v1/graph/:id` | 엣지(자동 동기화된 `wikilink` 포함, `?as_of=`) |
| `POST /api/v1/ingest` · `POST /api/v1/import` | 노트 생성(JSON/TOON) 또는 마크다운/옵시디언/노션 일괄 가져오기 — 한 트랜잭션(전부 성공 또는 전부 롤백), 관리자 가져오기는 `_braidlog/manifest.json` 복원 |
| `GET /api/v1/export/obsidian` | 볼트 전체를 Deflate ZIP(방식 8)으로 — `_braidlog/manifest.json` 포함 |
| `POST /api/v1/mcp` | MCP JSON-RPC 2.0(`initialize`, `tools/list`, `tools/call`) |
| `GET /llms.txt` · `GET /api/v1/agent/guide` | 기계가 읽는 온보딩 |
| `GET /api/v1/auth/me` | 현재 토큰의 `agent_id`·`role` |
| `GET\|POST /api/v1/tokens` · `PATCH\|DELETE /api/v1/tokens/:id` | 관리자 토큰 관리 (`bl_…`는 한 번만) |
| `GET /api/v1/trash` · `POST /api/v1/pages/:id/restore` · `DELETE /api/v1/pages/:id?hard=true` | 휴지통 목록·복원·관리자 완전 삭제 |
| `GET /api/v1/pages/:id/history` | 버전 스냅샷(최신순) |
| `GET\|POST /api/v1/pages/:id/comments` | 댓글 읽기·작성(`write` 필요) |
| `GET /api/v1/query?folder=work&status=normal\|archived\|all&actor=<id>` | 폴더(하위 포함)·상태·에이전트 범위 목록, 고정 우선 |
| `GET /api/v1/query?tag=<라벨>&sort_by=updated_at\|created_at\|title&order=asc\|desc` | 태그 정확 일치(200자까지) + 화이트리스트 정렬, 모르면 `400 ERR\|invalid_sort` |
| `GET /api/v1/folders` · `GET /api/v1/activity?limit=50` | 폴더별 개수 + 상위 경로, 수정·댓글 타임라인 |
| `GET /api/v1/summary` | 워크스페이스 총계를 한 번의 배치 읽기로 — 노트/보관/고정, 태그별 개수, 사람·에이전트 구분 |
| `PATCH /api/v1/pages/:id` · `POST …/pin\|/unpin\|/archive\|/unarchive` | 메모 정리(폴더·고정·보관) |
| `POST /api/v1/tokens { …, expires_in_days }` | 만료 토큰, 만료 시 `401 ERR\|token_expired` |

## 로컬 실행 및 계약 테스트

```bash
npm ci
npm run dev:demo  # 데모 노트가 시드된 읽기 전용 인스턴스 → http://localhost:8787

# 또는 단계별로
npm run typecheck
npm run build:server
npm --prefix web install && npm --prefix web run build
npm test          # 210/210 계약 테스트 (tests/contract.test.ts)
npm run bench
```

더 자세한 영문 기술 명세와 배포 프리셋(`presets/cloudflare`, `presets/vps-docker`)은 [영문 README](README.md)와 [Grok for Builders 안내서](docs/GROK_FOR_BUILDERS.md)를 참고하세요.

## 로드맵

이 자리에 있던 세 항목은 2.0.0에 모두 들어와 있습니다 — Turso/libsql 어댑터(`src/storage/libsql-adapter.ts`), 워크스페이스 전체 그래프 뷰(`web/src/lib/graph-view.tsx`), SSE와 서명 웹훅(`/api/v1/events/stream`, `/api/v1/webhooks`). 남은 목록은 [ROADMAP.md](ROADMAP.md)에 있고, 날짜를 약속한 항목은 없습니다.

다른 아이디어가 있다면 기능 제안 이슈로 남겨 주세요.

## 기여하기

1. 포크한 뒤 `npm install`과 `npm --prefix web install`을 실행합니다.
2. 라우트, 인증 규칙, 전송 형식을 바꿨다면 `tests/contract.test.ts`에 계약 테스트를 추가하거나 고칩니다. 이 테스트 묶음이 곧 명세입니다.
3. PR 전에 `npm run typecheck`, `npm run build:server`, `npm --prefix web run build`, `npm test`를 돌립니다. CI도 `main` 푸시와 모든 PR에서 이 네 단계를 그대로 실행합니다.
4. PR은 작게 유지하고 어떻게 검증했는지 적습니다(PR 템플릿이 묻습니다).

공개 데모는 읽기 전용을 유지해야 합니다. 익명 요청이 쓰기를 할 수 있게 만드는 변경은 병합되지 않습니다. 사용자에게 보이는 동작이 바뀌면 `README.md`와 번역 README 세 개도 함께 고쳐 주세요.

## 라이선스

MIT — [LICENSE](LICENSE) 참고.
