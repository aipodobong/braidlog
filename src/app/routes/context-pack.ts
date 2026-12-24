// One-click context pack (`GET /api/v1/context-pack`).
//
// A new agent session (or a person) gets the latest decisions and open items of the anchoring
// notes (pinned, or a tag such as `#anchor`) folded into one Markdown pack ≤ `max_chars`
// (default 1,500) — one call instead of reading 40–70 KB of pinned notes. Deterministic, no
// LLM tokens. The same builder backs the MCP `context_pack` tool.
//
//   GET /api/v1/context-pack                         (pinned notes)
//   GET /api/v1/context-pack?tags=anchor             (notes tagged anchor)
//   GET /api/v1/context-pack?tags=anchor,brief&pinned=1&max_chars=1500&limit=12
//
// ETag is computed over the stable content (not `generated_at`), so repeating the call costs a 304.
import { errText, errWithHint, hintsWanted } from "../errors.js";
import { etagMatches, weakEtagOf } from "../http/respond.js";
import { readContextPack } from "../notes/context-pack.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

const CONTEXT_PACK_PARAMS = ["tags", "pinned", "max_chars", "limit"];

export function registerContextPackRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { authenticate } = ctx;

  app.get(`${prefix}/context-pack`, async (c) => {
    const authErr = await authenticate(c, false);
    if (authErr) return authErr;
    const outcome = await readContextPack(ctx, {
      tags: c.req.query("tags"),
      pinned: c.req.query("pinned"),
      max_chars: c.req.query("max_chars"),
      limit: c.req.query("limit"),
    });
    if (!outcome.ok) {
      if (hintsWanted(c)) {
        return errWithHint(c, outcome.error, 400, outcome.hint, { allowed_params: CONTEXT_PACK_PARAMS, allowed_tags_param: "tags=anchor,brief" });
      }
      return c.text(errText(outcome.error, 400).body, 400);
    }
    const result = outcome.result;
    const body: Record<string, unknown> = {
      ok: true,
      generated_at: new Date().toISOString(),
      ...result,
    };
    // `generated_at` is the one field that changes on every call; the ETag names the content.
    const stable = JSON.stringify({
      selection: result.selection,
      max_chars: result.max_chars,
      limit: result.limit,
      pack: result.pack,
      notes: result.notes.map((note) => [note.id, note.updated_at, note.work?.state ?? null, note.work?.until ?? null]),
    });
    const etag = weakEtagOf(stable);
    const headers: Record<string, string> = {
      ETag: etag,
      "Cache-Control": "private, no-cache",
      Vary: "Authorization, If-None-Match, Accept-Encoding",
    };
    if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304, headers);
    return c.json(body, 200, headers);
  });
}
