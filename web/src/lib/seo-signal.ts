// 0원 SEO 신호등 — publishing a note to the public blog costs nothing, but the page's search
// signals are decided by the note itself. These checks run in the browser on the text that is
// about to be published, so a person sees the gaps before the post goes out rather than in a
// search console two weeks later. No service, no key, no network: the same numbers an editor
// would count by hand.
//
// Targets follow what a Korean/English blog title and description can actually show:
// a title of 25–30 characters, a description of 70–80, a body long enough to answer a query
// (1,500+ characters), at least two H2 sections, and an alt text on every image.

export interface SeoCheck {
  id: "title" | "description" | "body" | "headings" | "alt" | "slug";
  ok: boolean;
  /** The measured number or word, already formatted for the badge. */
  value: number | string;
}

export interface SeoSignal {
  checks: SeoCheck[];
  passed: number;
  total: number;
  grade: "green" | "amber" | "red";
}

/** The first paragraph that reads like prose — what an `og:description` would quote. */
export function firstParagraph(markdown: string): string {
  const body = markdown
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/^#{1,6}\s.*$/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim();
  for (const block of body.split(/\n\s*\n/)) {
    const text = block.replace(/\s+/g, " ").trim();
    if (text.length >= 40 && !text.startsWith("|")) return text;
  }
  return body.replace(/\s+/g, " ").trim();
}

export function countHeadings(markdown: string, level = 2): number {
  const re = new RegExp(`^#{${level}}\\s+\\S`, "gm");
  return (markdown.match(re) ?? []).length;
}

/** `![alt](src)` and `<img alt="...">`: how many images, and how many carry a real alt text. */
export function imageAltStats(markdown: string): { images: number; missing: number } {
  let images = 0;
  let missing = 0;
  for (const match of markdown.matchAll(/!\[([^\]]*)\]\([^)]*\)/g)) {
    images += 1;
    if (!(match[1] ?? "").trim()) missing += 1;
  }
  for (const match of markdown.matchAll(/<img\b[^>]*>/gi)) {
    images += 1;
    if (!/\balt=(['"])(.*?)\1/i.test(match[0]) || !/\balt=(['"])(.*?)\1/i.exec(match[0])?.[2].trim()) missing += 1;
  }
  return { images, missing };
}

export function seoSignals(input: { title: string; content: string }): SeoSignal {
  const title = input.title.trim();
  const content = input.content ?? "";
  const description = firstParagraph(content);
  const headings = countHeadings(content);
  const alt = imageAltStats(content);

  const checks: SeoCheck[] = [
    { id: "title", ok: title.length >= 25 && title.length <= 30, value: title.length },
    { id: "description", ok: description.length >= 70 && description.length <= 80, value: description.length },
    { id: "body", ok: content.trim().length >= 1500, value: content.trim().length },
    { id: "headings", ok: headings >= 2, value: headings },
    { id: "alt", ok: alt.missing === 0, value: alt.images === 0 ? 0 : alt.missing },
  ];

  const passed = checks.filter((check) => check.ok).length;
  const grade: SeoSignal["grade"] = passed >= 5 ? "green" : passed >= 3 ? "amber" : "red";
  return { checks, passed, total: checks.length, grade };
}

/**
 * The prompt a person can hand to their own agent (Braidlog's agent token, or any assistant) to
 * tighten the post. It states the targets and asks for JSON only, so the answer can be pasted
 * back into the editor without a second round of "please reformat".
 */
export function seoRefinePrompt(input: { title: string; content: string }): string {
  const excerpt = input.content.slice(0, 1200);
  return [
    "다음 블로그 글의 SEO를 다듬어줘. 글의 사실과 주장은 바꾸지 말고, 검색에서 읽히도록만 고쳐.",
    "",
    "목표:",
    "- 제목: 25~30자, 핵심 키워드를 앞쪽에",
    "- 메타 설명: 70~80자, 첫 문단에서 뽑아 한 문장으로",
    "- 본문: 1,500자 이상 유지, H2 소제목 2개 이상",
    "- 이미지가 있으면 모든 이미지에 alt 텍스트",
    "- 과장·낚시·이모지 남발 금지, 원문의 코드·고유명사·숫자는 그대로",
    "",
    "출력은 아래 JSON 하나만:",
    '{"title": "...", "excerpt": "...", "content_md": "..."}',
    "",
    "제목:",
    input.title,
    "",
    "본문:",
    excerpt,
  ].join("\n");
}
