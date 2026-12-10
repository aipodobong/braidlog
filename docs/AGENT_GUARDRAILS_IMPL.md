# Batch 4 구현 노트 — 잠금·멘션·토큰 스코프

설계 원문은 `docs/BATCH4_AGENT_GUARDRAILS.md`(네온 4번 답변)이며, 이 문서는 **실제로 들어간 것과
들어가지 않은 것**을 저장소 기준으로 남긴다. 기존 스키마·테스트를 깨지 않는 범위만 적용했다.

## 들어간 것

### DB (`migrations/0008_agent_guardrails.sql`, 추가형)
- `memos.locked / locked_by / locked_at`
- `memo_snapshots.edit_reason`
- `agent_tokens.allowed_folders` (JSON 배열, NULL = 전체), `comment_only`
- `mentions` 테이블 + `(target_actor, read_at, created_at DESC)` 인덱스
- Node SQLite는 `ensureCollabSchema`, libSQL은 `applyLibsqlSchema`, Worker는 `ensureGuardrailSchema`가
  `PRAGMA table_info`를 먼저 읽어 같은 모양으로 맞춘다(`ALTER TABLE ADD COLUMN`에는 IF NOT EXISTS가 없음).

### API
| 엔드포인트 | 동작 |
| --- | --- |
| `POST /api/v1/pages/:id/lock` · `/unlock` | 사람(세션 토큰) 또는 admin만. 에이전트는 `403 ERR|human_only_action`. `version`은 올리지 않고 ETag만 바뀐다. |
| `PUT` · `PATCH` · `PATCH /blocks` · `DELETE` · `POST /ingest` | 잠긴 노트에 에이전트가 쓰면 `423 ERR|note_locked`(댓글 안내 `next_action`). `comment_only` 토큰은 `403 ERR|comment_only_token`. `allowed_folders` 밖은 `403 ERR|folder_scope_denied`(현재 폴더와 이동 대상 폴더 둘 다 검사). |
| `edit_reason` | PUT/PATCH/blocks 바디, 최대 160자. `memo_snapshots.edit_reason`에 저장되고 `/history`에 나온다. 초과 시 `400 ERR|invalid_edit_reason`. |
| `409` | 기본은 기존 그대로 `ERR|version_conflict` 한 줄. `?format=json`이면 `current_version`·`last_actor_kind`·`last_edit_reason`·`changed_blocks`(2,048 B/5블록 상한, 초과 시 `diff_truncated` + 섹션 목록)·`next_action`을 준다. |
| `GET /api/v1/inbox?format=toon` | 내 미확인 멘션 + 내가 마지막으로 쓴 노트의 남의 댓글. 익명 401. |
| `POST /api/v1/inbox/ack` | `{mention_ids}` 또는 `{memo_id}`. 본인 멘션만 읽음 처리, 재호출은 `acked: 0`. |
| `POST/PATCH /api/v1/tokens` | `allowed_folders`, `comment_only` 발급·수정. 기본값이면 응답에서 생략해 기존 클라이언트 모양을 유지. |

- `@멘션`은 코드블록·인라인코드·URL·마크다운 링크를 가린 뒤 파싱하고, **활성 토큰 + 사람 목록에
  실제로 있는 핸들만** 저장한다(`dev@claude.com`, `@cf/meta/...`, `@ghost`는 무시).
- 노트를 다시 저장할 때 기존 멘션은 지우지 않고 차집합만 반영하므로 `read_at`이 되살아나지 않는다.

### 웹 리치 클리핑
- `web/src/lib/clip/html-to-markdown.ts`: `DOMPurify` + `turndown`(MIT)을 첫 붙여넣기 때 동적 import.
- `web/src/lib/clip/clip-core.ts`: 이미지 소스 판별, 프록시 URL, 자리표시자 치환(순수 함수).
- `web/src/lib/clip/upload-queue.ts`: 동시 3개 업로드, CORS 실패 시 `/api/v1/proxy/image` 폴백.
- `useWorkspace`의 붙여넣기/드롭: `text/html`이 있으면 마크다운으로 변환해 삽입. R2가 없으면 외부
  이미지는 프록시 URL로, `data:` 이미지는 alt 텍스트로 정리한다.
- Worker `GET /api/v1/proxy/image`: 공개(브라우저 `<img>`는 Authorization을 못 보냄), 사설 IP·메타데이터
  차단, 리다이렉트 3회 재검증, `image/*` 10MB까지, 하루 캐시.

## 들어가지 않은 것 (설계 3순위)
- `claim` + TTL 리스, Loop Breaker(`agent_loop_count`/`needs_human_review`), `approve`,
  동적 워크스페이스 규칙(`is_workspace_rule`, `X-Braidlog-Rules-Version`), MCP 신규 5종 도구.
- `GET /inbox`의 assignee 항목: `memos`에 assignee 컬럼이 없어 멘션·댓글 두 종류만 반환한다.

이 항목들은 0009 마이그레이션과 별도 배치로 붙이면 되고, 지금 스키마와 충돌하지 않는다.
