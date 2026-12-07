export type Locale = "en" | "ko";

const EN: Record<string, string> = {
  "app.title": "Supernote v2",
  "app.subtitle": "Human + AI Agents Hub",
  "nav.notes": "Notes",
  "nav.stats": "Agent Telemetry",
  "nav.import": "Import Markdown",
  "nav.export": "Export Obsidian ZIP",
  "search.placeholder": "Search notes (FTS5 + Semantic)...",
  "composer.placeholder": "Write a markdown note... (#tag, [[wikilink]])",
  "composer.submit": "Save Note",
  "view.list": "List",
  "view.gallery": "Gallery",
  "note.expand": "Read full note",
  "note.back": "Back",
  "note.copy": "Copy all",
  "note.copied": "Copied!",
  "note.delete": "Delete",
  "note.deleteConfirm": "Move this note to trash?",
  "note.cancel": "Cancel",
  "note.insight": "AI Insight",
  "note.insightRun": "Generate Insight",
  "note.outline": "Outline",
  "note.noOutline": "No headings",
  "token.placeholder": "Bearer Token (optional for demo)",
  "import.title": "Import Markdown / Obsidian / Notion",
  "import.run": "Upload & Import",
  "stats.title": "Per-Agent Byte Tokenomics",
};

const KO: Partial<Record<keyof typeof EN, string>> = {
  "app.title": "슈퍼노트 v2",
  "app.subtitle": "인간과 AI 에이전트 협업 허브",
  "nav.notes": "전체 메모",
  "nav.stats": "에이전트 토큰 통계",
  "nav.import": "마크다운 가져오기",
  "nav.export": "옵시디언 ZIP 내보내기",
  "search.placeholder": "메모 검색 (FTS5 + 의미 검색)...",
  "composer.placeholder": "마크다운 메모를 입력하세요... (#태그, [[위키링크]])",
  "composer.submit": "메모 저장",
  "view.list": "리스트",
  "view.gallery": "갤러리",
  "note.expand": "전체 본문 보기",
  "note.back": "뒤로",
  "note.copy": "전체 복사",
  "note.copied": "복사됨!",
  "note.delete": "삭제",
  "note.deleteConfirm": "이 메모를 휴지통으로 옮길까요?",
  "note.cancel": "취소",
  "note.insight": "AI 인사이트",
  "note.insightRun": "인사이트 생성",
  "note.outline": "목차",
  "note.noOutline": "목차 없음",
  "token.placeholder": "에이전트 토큰 (데모는 생략 가능)",
  "import.title": "마크다운 · 옵시디언 · 노션 가져오기",
  "import.run": "일괄 가져오기",
  "stats.title": "에이전트별 바이트 통계",
};

export function createTranslator(locale: Locale) {
  return (key: keyof typeof EN): string => {
    if (locale === "ko" && KO[key]) return KO[key]!;
    return EN[key];
  };
}
