# 민감 폴더 토큰 분리 운영 가이드 (allowed_folders)

> vooy QA #12(P2) 채택 항목. **기존 활성 토큰은 건드리지 않습니다.** `allowed_folders`가
> `NULL`인 토큰(현재 운영 중인 토큰 포함)은 지금처럼 모든 폴더에 쓰기·댓글·내보내기가 가능하며,
> 이 문서는 **앞으로 새로 발급하는 외부 에이전트 토큰**의 기본값을 어떻게 잡을지 정합니다.

## 1. 무엇을 제한하나 (그리고 무엇을 제한하지 않나)

| 동작 | `allowed_folders` 적용 | 근거 |
| --- | --- | --- |
| `POST /ingest`, `PUT`/`PATCH`/`PATCH /blocks`, `DELETE`, `restore`, `reindex` | 제한 — 노트의 현재 폴더와 이동 대상 폴더 둘 다 검사, 범위 밖은 `403 ERR\|folder_scope_denied` | `src/app/notes/guardrails.ts` |
| 댓글 생성·수정·삭제, 공유 링크 | 제한 — 범위 밖 노트의 댓글/공유는 `403` | `comments.ts` |
| 폴더 생성/이름 변경/삭제, 그래프 동기화, 웹훅 | 제한 | `library.ts`, `graph.ts` |
| `GET /export`, `GET /export/obsidian`, `/import` | 제한 — 스코프 밖은 내보내지 않음 | `transfer.ts` |
| **읽기**: `GET /query`, `GET /pages/:id`, `GET /comments`, `/changes`, `/graph` | **거르지 않음** | — |

> `allowed_folders`는 **쓰기 가드**입니다. 읽기 노출까지 막으려면 별도 기능이 필요하며, 지금은
> 민감한 내용을 요약·인덱스에 넣지 않는 운영 규칙(위키 인덱스의 터널·내부주소 제거 등)으로 보완합니다.
> 이 문서는 그 사실을 숨기지 않고 발급 시점에 명시합니다.

## 2. 새 외부 에이전트 토큰 발급 (관리자 토큰 필요)

```bash
curl -sS -X POST "$BASE/api/v1/tokens" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{
    "agent_id": "vooy",
    "role": "write",
    "allowed_folders": ["아이디어", "생활행정/기기"],
    "expires_in_days": 30
  }'
```

- 폴더는 **정확한 경로 또는 하위 경로**까지 허용됩니다(`생활행정`을 넣으면 `생활행정/기기`도 포함).
- 루트(`""`)는 넣을 수 없고, `..`·앞뒤 슬래시는 정규화 단계에서 `400 ERR|invalid_folder`로 거부됩니다.
- `expires_in_days`를 항상 함께 주는 것을 권장합니다(0/null = 무기한; 만료 시 `401 ERR|token_expired`).
- 발급 응답의 평문 `bl_...` 토큰은 **한 번만** 표시됩니다. 파일·메모·로그에 남기지 마세요.
- 댓글만 허용할 에이전트는 `"comment_only": true`를 추가합니다(쓰기·수정이 `403 ERR|comment_only_token`).

## 3. 발급 직후 확인

```bash
curl -sS "$BASE/api/v1/auth/me" -H "Authorization: Bearer $NEW_TOKEN"
# → { ok, agent_id, role, auth_kind:"agent", expires_at, allowed_folders:["아이디어","생활행정/기기"], comment_only:false }
```

- `allowed_folders: null`이면 스코프가 없는 토큰입니다(기존 토큰과 동일 = 전체 허용).
- `GET /api/v1/tokens`(관리자)는 `allowed_folders`·`comment_only`·`expired` 목록을 돌려줍니다.
- 잘못 발급했으면 `PATCH /api/v1/tokens/:id { allowed_folders, comment_only }`로 바꾸거나
  `DELETE /api/v1/tokens/:id`로 회수합니다(60초 auth 캐시는 즉시 무효화됩니다).

## 4. 스코프 검증 체크리스트

1. 범위 안 폴더 생성 → `201`.
2. 범위 밖 폴더 생성 → `403 ERR|folder_scope_denied`(본문에 `allowed_folders` 포함).
3. 범위 밖 노트를 범위 안으로 `PATCH { folder }` 이동 시도 → `403`(출발지·목적지 둘 다 검사).
4. `GET /export` → 스코프 안 노트만 포함.
5. `GET /auth/me`의 `expires_at`·`allowed_folders`가 발급 값과 일치.

## 5. 기존 토큰 호환성

- `allowed_folders`가 `NULL`인 기존 토큰은 **동작 무변경**(전체 폴더 허용).
- 이번 변경은 `GET /api/v1/auth/me`에 필드를 **추가**할 뿐 기존 응답 필드를 바꾸지 않습니다.
- 기존 토큰을 임의로 좁히거나 회수하지 마세요. 좁히려면 소유자(사람)의 결정으로 별도로
  `PATCH /api/v1/tokens/:id`를 실행하고, 그 사실을 로드맵 메모에 남깁니다.

## 6. 민감 폴더 운용 예시

| 폴더 | 예시 내용 | 외부 에이전트 기본 |
| --- | --- | --- |
| `아이디어`, `프로젝트·개발` | 기획·설계·조사 | 허용 |
| `생활행정/기기` | 공유기·노트북 스펙 | 허용(주소·자격증명은 본문에 쓰지 않음) |
| 세금·토지·보험·알뜰폰 관련 폴더 | 지분·요금·계약 | **스코프 밖** (본인 전용 토큰만) |
