// Per-note agent work status (`doing` / `done`) — the coordination marker a multi-agent
// workspace needs so two agents do not start the same note, and a finished job says so.
//
//   GET    /pages/:id/work   read the marker
//   PUT    /pages/:id/work   { state: "doing" | "done" | "clear", until?, note? }
//   DELETE /pages/:id/work   clear the marker
//
// The marker lives on the memos row (`work_state`, `work_actor`, `work_until`, `work_at`,
// `work_note`) but never bumps `version` or `updated_at`: claiming a note is not an edit, so
// an agent holding `expected_version` for a content write is not pushed into a conflict.
// The page read's ETag includes the marker (see notes.ts), so a cached reader still sees it.
import { errText, errWithHint, hintsWanted } from "../errors.js";
import { readJsonBody } from "../http/body.js";
import { noteWebUrl } from "../http/note-url.js";
import { checkNoteScope, type GuardFailure } from "../notes/guardrails.js";
import { parseWorkInput, workFromRow, type WorkColumns } from "../../lib/note-work.js";
import { resolveMemoId } from "./notes.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, AuthIdentity, MemoRow } from "../types.js";

type WorkGuardContext = {
  get: (key: "auth") => AuthIdentity;
  text: (body: string, status: 403 | 423) => Response;
  json: (body: Record<string, unknown>, status: 403 | 423) => Response;
};

function guardResponse(
  c: { json: (body: Record<string, unknown>, status: 403 | 423) => Response; text: (body: string, status: 403 | 423) => Response },
  failure: GuardFailure | null,
): Response | null {
  if (!failure) return null;
  return failure.json ? (c.json(failure.json, failure.status) as Response) : (c.text(failure.body, failure.status) as Response);
}

export function registerNoteWorkRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate } = ctx;

  const readLive = async (rawId: string | undefined) => {
    const resolved = await resolveMemoId(deps.storage, rawId ?? "");
    const row = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ?", [resolved.id]);
    return { id: resolved.id, row };
  };

  app.get(`${prefix}/pages/:id/work`, async (c) => {
    const authErr = await authenticate(c, false);
    if (authErr) return authErr;
    const { id, row } = await readLive(c.req.param("id"));
    if (!row) return c.text(errText("page_not_found", 404).body, 404);
    if (row.status === "trashed") return c.text(errText("page_trashed", 404).body, 404);
    return c.json({ ok: true, id, work: workFromRow(row as WorkColumns) });
  });

  /** The write guard shared by PUT and DELETE: role, comment-only, folder scope — not the lock. */
  const guardWorkWrite = (c: WorkGuardContext, row: MemoRow): Response | null => {
    const auth = c.get("auth");
    if (deps.readOnlyDemo) return c.text("ERR|demo_read_only", 403);
    if (auth.role === "read") return c.text(errText("forbidden_read_only_token", 403).body, 403);
    if (auth.commentOnly) return c.text(errText("comment_only_token", 403).body, 403);
    // A human lock freezes the text, not the coordination marker: an agent still has to be able
    // to say "I am working on this" / "done" on a locked note (it may not edit the body).
    return guardResponse(c, checkNoteScope(auth, row.folder ?? ""));
  };

  app.put(`${prefix}/pages/:id/work`, async (c) => {
    const authErr = await authenticate(c, true);
    if (authErr) return authErr;
    const { id, row } = await readLive(c.req.param("id"));
    if (!row) return c.text(errText("page_not_found", 404).body, 404);
    if (row.status === "trashed") return c.text(errText("page_trashed", 404).body, 404);
    const refused = guardWorkWrite(c, row as MemoRow);
    if (refused) return refused;

    const read = await readJsonBody(c, 16_384);
    if (read.tooLarge) return c.text("ERR|payload_too_large", 413);
    const parsed = parseWorkInput(read.value, Date.now());
    if (!parsed.ok) {
      if (hintsWanted(c)) return errWithHint(c, parsed.error, 400, parsed.hint, { allowed_states: ["doing", "done", "clear"] });
      return c.text(errText(parsed.error, 400).body, 400);
    }
    const auth = c.get("auth");
    const now = new Date().toISOString();
    if (parsed.state === null) {
      await deps.storage.execute(
        "UPDATE memos SET work_state = NULL, work_actor = NULL, work_until = NULL, work_at = NULL, work_note = NULL WHERE id = ?",
        [id],
      );
      return c.json({ ok: true, id, work: null, cleared: true, url: noteWebUrl(id) });
    }
    await deps.storage.execute(
      "UPDATE memos SET work_state = ?, work_actor = ?, work_until = ?, work_at = ?, work_note = ? WHERE id = ?",
      [parsed.state, auth.agentId, parsed.until, now, parsed.note, id],
    );
    const work = workFromRow({ work_state: parsed.state, work_actor: auth.agentId, work_until: parsed.until, work_at: now, work_note: parsed.note });
    return c.json({ ok: true, id, work, url: noteWebUrl(id), caller: auth.agentId });
  });

  app.delete(`${prefix}/pages/:id/work`, async (c) => {
    const authErr = await authenticate(c, true);
    if (authErr) return authErr;
    const { id, row } = await readLive(c.req.param("id"));
    if (!row) return c.text(errText("page_not_found", 404).body, 404);
    if (row.status === "trashed") return c.text(errText("page_trashed", 404).body, 404);
    const refused = guardWorkWrite(c, row as MemoRow);
    if (refused) return refused;
    await deps.storage.execute(
      "UPDATE memos SET work_state = NULL, work_actor = NULL, work_until = NULL, work_at = NULL, work_note = NULL WHERE id = ?",
      [id],
    );
    return c.json({ ok: true, id, work: null, cleared: true, url: noteWebUrl(id) });
  });
}
