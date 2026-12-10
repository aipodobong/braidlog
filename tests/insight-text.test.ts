// The insight panel renders the model's answer as Markdown, so these helpers are read for the
// shape that actually reaches the panel: which field carried the text, and where a fence sits.
import { describe, expect, it } from "vitest";
import { aiAnswerText, liftFencesOutOfBullets, normalizeInsightText, unwrapFence } from "../src/lib/insight-text.js";

describe("aiAnswerText", () => {
  it("reads the Workers AI binding shape", () => {
    expect(aiAnswerText({ response: "### 핵심 요약\n본문" })).toBe("### 핵심 요약\n본문");
  });

  it("reads the OpenAI-compatible shape and its parts", () => {
    expect(aiAnswerText({ choices: [{ message: { content: "가" } }] })).toBe("가");
    expect(aiAnswerText({ choices: [{ message: { content: [{ text: "가" }, "나"] } }] })).toBe("가나");
    expect(aiAnswerText({ result: { response: "다" } })).toBe("다");
  });

  it("answers empty for a shape it does not know, instead of a made-up string", () => {
    expect(aiAnswerText({ output: "x" })).toBe("");
    expect(aiAnswerText(null)).toBe("");
    expect(aiAnswerText({ response: "   " })).toBe("");
    // A reasoning field alone is not the answer: its text is the thinking, not the summary.
    expect(aiAnswerText({ reasoning: "생각" })).toBe("");
  });
});

describe("unwrapFence", () => {
  it("drops one wrapping fence and keeps the body", () => {
    expect(unwrapFence("```markdown\n### 핵심 요약\n본문\n```")).toBe("### 핵심 요약\n본문");
    expect(unwrapFence("```\n본문\n```")).toBe("본문");
  });

  it("leaves a plain answer and a fence in the middle alone", () => {
    expect(unwrapFence("### 핵심 요약\n본문")).toBe("### 핵심 요약\n본문");
    const mixed = "### 핵심 요약\n본문\n\n```js\nconst a = 1;\n```";
    expect(unwrapFence(mixed)).toBe(mixed);
  });
});

describe("liftFencesOutOfBullets", () => {
  it("takes the bullet off a fence so the block stands on its own line", () => {
    const answer = [
      "### 주요 포인트",
      "- 충전기 ID는 `11-0823`이다.",
      "- ```js",
      "const chargeCard = { id: \"11-0823\" };",
      "```",
      "",
      "### 다음 액션",
      "- 앱에서 새 카드 등록",
    ].join("\n");
    const out = liftFencesOutOfBullets(answer);
    expect(out).not.toContain("- ```");
    expect(out).toContain("\n```js\nconst chargeCard");
    // The bullets and the code survive as written.
    expect(out).toContain("- 충전기 ID는 `11-0823`이다.");
    expect(out.split("\n").filter((line) => line.startsWith("```")).length).toBe(2);
  });

  it("keeps an inline code span in a bullet and a fence that already stands alone", () => {
    const answer = "- `card_expiry_month`가 09로 남아 있다.\n\n```js\nconst a = 1;\n```";
    expect(liftFencesOutOfBullets(answer)).toBe(answer);
  });
});

describe("normalizeInsightText", () => {
  it("unwraps first, then lifts the bulleted fence, and trims", () => {
    const raw = "```markdown\n### 주요 포인트\n- ```bash\nnpm test\n```\n```";
    expect(normalizeInsightText(raw)).toBe("### 주요 포인트\n```bash\nnpm test\n```");
  });
});
