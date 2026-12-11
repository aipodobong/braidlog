// Reading a Workers AI answer, kept out of `worker.ts` so it can be tested without an isolate.
//
// The insight panel renders the answer as Markdown, so two things matter more than the wording:
// the text has to be found whichever shape the model answers in, and a fenced block has to stand
// on its own line. A fence glued to a `- ` bullet (`- ```js`) never closes where Markdown looks
// for it, and the block shows up as a run of inline code instead of a code block.

/**
 * The text of a Workers AI answer, whichever shape it arrives in.
 *
 * A chat model on the binding answers `{ response }`; the OpenAI-compatible route answers
 * `{ choices: [{ message: { content } }] }`, and a model with reasoning or vision can hand the
 * content back as parts. Reading all of them here keeps one shape from silently becoming "" — an
 * empty answer is not a summary, and the caller has to be able to tell the two apart.
 */
export function aiAnswerText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  const res = value as {
    response?: unknown;
    result?: { response?: unknown };
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  const direct = res.response ?? res.result?.response;
  if (typeof direct === "string" && direct.trim()) return direct;
  const content = res.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : String((part as { text?: unknown })?.text ?? "")))
      .join("");
  }
  return "";
}

/** A model answer that arrived wrapped in one fence (` ```markdown … ``` `) keeps only its body. */
export function unwrapFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```[a-zA-Z]*\n([\s\S]*?)\n?```$/.exec(trimmed);
  return (fenced ? fenced[1] : trimmed).trim();
}

/** `- ```js` becomes ```` ```js ````: the bullet goes, the block stands on its own line. */
export function liftFencesOutOfBullets(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/^(\s*)[-*+]\s+(```|~~~)/, "$1$2"))
    .join("\n");
}

const EMPTY_ACTION_LINE_RE = /^(?:[-*+]\s*)?(?:적혀 있는 다음 작업이 없습니다\.?|다음 작업이 없습니다\.?|없음\.?|\(없음\)|none\.?|no next actions?\.?|n\/a)$/i;

/** Drop `### 다음 액션` completely when it holds only a "no actions" placeholder or nothing at all. */
export function stripEmptyNextActions(text: string): string {
  return text.replace(/(?:^|\n{1,2})#{2,4}\s*다음\s*액션\s*\n([\s\S]*?)(?=\n#{1,4}\s|\s*$)/g, (full, body: string) => {
    const lines = body
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0 || lines.every((line) => EMPTY_ACTION_LINE_RE.test(line))) {
      return "";
    }
    return full;
  });
}

/** Everything the panel needs from one raw answer: no wrapping fence, no fence inside a bullet. */
export function normalizeInsightText(text: string): string {
  return stripEmptyNextActions(liftFencesOutOfBullets(unwrapFence(text))).trim();
}
