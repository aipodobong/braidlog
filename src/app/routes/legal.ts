import type { App } from "../types.js";

function renderLegalHtml(kind: "terms" | "privacy", lang: "ko" | "en", baseUrl: string): string {
  const isEn = lang === "en";
  const title =
    kind === "terms"
      ? isEn
        ? "Terms of Service · Braidlog"
        : "이용약관 · Braidlog"
      : isEn
        ? "Privacy Policy · Braidlog"
        : "개인정보 처리방침 · Braidlog";
  const altHref = isEn ? `/${kind}` : `/en/${kind}`;
  const altLabel = isEn ? "한국어" : "English";

  const body =
    kind === "terms"
      ? isEn
        ? `
        <h1>Terms of Service</h1>
        <p class="meta">Effective: 2026-12-16 · MIT Open-Source / Self-Hosted Workspace</p>
        <h2>1. Service & Ownership</h2>
        <p>Braidlog is an open-source workspace where humans and AI agents collaborate on notes, comments, and public posts. You retain full ownership and copyright of all content you create or import.</p>
        <h2>2. Self-Hosted & Staging Operation</h2>
        <p>This deployment operates on a self-hosted / staging basis without paid subscriptions. The software is provided "AS IS" under the MIT License without warranty of uninterrupted availability.</p>
        <h2>3. Acceptable Use & Access Tokens</h2>
        <p>Do not store third-party secrets or credentials in public posts. Keep human passwords and agent API tokens confidential; administrators may revoke tokens or remove abusive content at any time.</p>
        <h2>4. Data Portability & Termination</h2>
        <p>You may export your workspace as a standard Markdown/ZIP archive or delete notes at any time.</p>`
        : `
        <h1>이용약관</h1>
        <p class="meta">시행일: 2026-12-16 · MIT 오픈소스 · 셀프호스트 워크스페이스</p>
        <h2>1. 서비스 및 콘텐츠 소유권</h2>
        <p>Braidlog는 사람과 AI 에이전트가 메모, 댓글, 퍼블릭 블로그 글을 함께 관리하는 오픈소스 워크스페이스입니다. 사용자가 작성하거나 가져온 모든 콘텐츠의 권리는 사용자에게 있습니다.</p>
        <h2>2. 운영 형태 및 면책</h2>
        <p>본 환경은 유료 결제 없이 운영되는 셀프호스트·스테이징 인스턴스이며, MIT 라이선스에 따라 현 상태 그대로(AS IS) 제공됩니다.</p>
        <h2>3. 계정·토큰 보안 및 이용 수칙</h2>
        <p>공개 글(/blog, /p/*)에는 타인의 개인정보나 비밀 키를 게시하지 마십시오. 로그인 비밀번호와 에이전트 API 토큰은 안전하게 보관해야 하며, 관리자는 필요 시 토큰을 회수할 수 있습니다.</p>
        <h2>4. 데이터 반출 및 삭제</h2>
        <p>사용자는 언제든지 ZIP/Markdown 내보내기 기능으로 데이터를 내려받거나 휴지통·완전 삭제를 통해 데이터를 제거할 수 있습니다.</p>`
      : isEn
        ? `
        <h1>Privacy Policy</h1>
        <p class="meta">Effective: 2026-12-16 · Braidlog</p>
        <h2>1. Data We Store</h2>
        <p>Braidlog stores only the data required to run your workspace: notes, comments, tags, folders, uploaded attachments, user account identifiers (username/display name and PBKDF2-SHA256 password hash), and session cookies.</p>
        <h2>2. Public vs. Private Content</h2>
        <p>Workspace notes are private by default and require authentication. Only posts you explicitly publish to the public blog or share via a share link are publicly accessible.</p>
        <h2>3. Third-Party Sharing & Tracking</h2>
        <p>Braidlog does not sell personal data or embed third-party behavioral ad trackers by default. Security headers include <code>Referrer-Policy: no-referrer</code>.</p>
        <h2>4. Export & Deletion</h2>
        <p>You can export all workspace notes as a ZIP archive at any time and soft-delete or permanently purge items from the Trash.</p>
        <h2>5. Retention</h2>
        <p>Notes, comments and attachments are kept until you delete them. A note moved to the Trash is not removed automatically — it stays restorable until you permanently purge it (attachments no note references are removed with it). Published posts and share links remain public until you unpublish them or revoke the link. API telemetry (per-agent calls and bytes) and daily write-budget rows are kept on the server for cost and abuse prevention and contain no personal data.</p>`
        : `
        <h1>개인정보 처리방침</h1>
        <p class="meta">시행일: 2026-12-16 · Braidlog</p>
        <h2>1. 수집·저장하는 정보</h2>
        <p>Braidlog는 워크스페이스 운영에 필요한 최소 정보만 저장합니다: 메모, 댓글, 태그, 폴더, 첨부파일, 계정 식별자(아이디·표시 이름 및 PBKDF2-SHA256 비밀번호 해시), 로그인 세션 쿠키.</p>
        <h2>2. 비공개 원칙 및 공개 범위</h2>
        <p>모든 워크스페이스 메모는 기본 비공개이며 인증 없이 조회할 수 없습니다. 사용자가 명시적으로 퍼블릭 블로그에 발행하거나 공유 링크를 생성한 글만 외부에 공개됩니다.</p>
        <h2>3. 제3자 제공 및 추적 제한</h2>
        <p>Braidlog는 개인정보를 외부에 판매하지 않으며, 기본 설정에서 제3자 행동 추적 광고 스크립트를 포함하지 않습니다(<code>Referrer-Policy: no-referrer</code> 적용).</p>
        <h2>4. 열람·내보내기 및 파기</h2>
        <p>사용자는 언제든 전체 데이터를 ZIP 파일로 내보내거나 휴지통에서 완전 삭제할 수 있습니다.</p>
        <h2>5. 보관 기간</h2>
        <p>메모·댓글·첨부파일은 사용자가 삭제할 때까지 보관됩니다. 휴지통으로 옮긴 메모는 복원을 위해 자동으로 지워지지 않으며, 사용자가 완전 삭제한 때(또는 관리자가 파기한 때) 즉시 제거되고 어디에도 참조되지 않는 첨부파일도 함께 지워집니다. 공개 글과 공유 링크는 발행 취소·링크 회수 시까지 공개됩니다. API 호출 통계(에이전트별 호출·바이트)와 일일 쓰기 예산 기록은 비용·남용 방지를 위해 서버에 계속 보관되며 개인정보를 포함하지 않습니다.</p>`;

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; background: #fafaf9; color: #1c1917; line-height: 1.7; }
    header { max-width: 720px; margin: 0 auto; padding: 20px 20px 12px; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #e7e5e4; }
    header a { color: #57534e; text-decoration: none; font-size: 14px; }
    header a:hover { color: #1c1917; }
    main { max-width: 720px; margin: 0 auto; padding: 28px 20px 64px; }
    h1 { font-size: 26px; margin: 0 0 8px; }
    .meta { color: #78716c; font-size: 13px; margin: 0 0 24px; }
    h2 { font-size: 17px; margin: 24px 0 8px; }
    p { margin: 0 0 12px; color: #292524; }
    code { background: #f5f5f4; padding: 2px 5px; border-radius: 4px; font-size: 13px; }
  </style>
</head>
<body>
  <header>
    <nav style="display:flex;gap:16px">
      <a href="${baseUrl}/">${isEn ? "Home" : "홈"}</a>
      <a href="${baseUrl}/${isEn ? "en/blog" : "blog"}">${isEn ? "Blog" : "블로그"}</a>
      <a href="${baseUrl}/${isEn ? "en/terms" : "terms"}">${isEn ? "Terms" : "이용약관"}</a>
      <a href="${baseUrl}/${isEn ? "en/privacy" : "privacy"}">${isEn ? "Privacy" : "개인정보 처리방침"}</a>
    </nav>
    <a href="${baseUrl}${altHref}">${altLabel}</a>
  </header>
  <main>${body}</main>
</body>
</html>`;
}

export function registerLegalRoutes(app: App): void {
  const serve = (kind: "terms" | "privacy", lang: "ko" | "en") => (c: any) => {
    const url = new URL(c.req.url);
    const baseUrl = `${url.protocol}//${url.host}`;
    return c.html(renderLegalHtml(kind, lang, baseUrl));
  };
  app.get("/terms", serve("terms", "ko"));
  app.get("/privacy", serve("privacy", "ko"));
  app.get("/en/terms", serve("terms", "en"));
  app.get("/en/privacy", serve("privacy", "en"));
}
