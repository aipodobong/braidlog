// `POST /{prefix}/lint` — check a draft without storing it (batch 9-D).
//
// The editor's save already answers with `warnings`; this route is for the two moments a save is
// not the right shape of question: an agent writing an essay it wants checked before it posts, and
// a person who wants to see the problem before pressing save. It reads the note titles (to resolve
// `[[links]]`) and writes nothing at all, so it is safe to call as often as a keystroke policy
// allows.
import { MAX_INGEST_BYTES } from "../constants.js";
import { errText } from "../errors.js";
import { readJsonBody } from "../http/body.js";
import { extractTitle, stripFrontmatter } from "../../lib/note-utils.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

export function registerLintRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { lintNote, authenticate } = ctx;

  app.post(`${prefix}/lint`, async (c) => {
    // Read is enough: linting stores nothing and every title it resolves is one `/query` shows a
    // read token already.
    const authErr = await authenticate(c, false);
    if (authErr) return authErr;
    const body = await readJsonBody(c, MAX_INGEST_BYTES);
    if (body.tooLarge) return c.text("ERR|payload_too_large", 413);
    const parsed = body.value as { content?: unknown; content_md?: unknown } | null;
    const raw = parsed?.content_md ?? parsed?.content;
    if (typeof raw !== "string" || !raw.trim()) return c.text(errText("empty_content", 400).body, 400);
    const content = stripFrontmatter(raw);
    if (!content.trim()) return c.text(errText("empty_content", 400).body, 400);
    const lint = await lintNote(content, extractTitle(content));
    return c.json({ ok: true, warnings: lint.warnings, counts: lint.counts });
  });
}
