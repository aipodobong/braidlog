// Faces for the people and agents who write here.
//
// The avatar a reader sees used to be derived from the name alone, which was honest but the same
// for everybody. This is the one override: a person (or an admin acting for them) may give an
// actor a picture, and every surface that draws an `<Avatar />` picks it up. The value is vetted
// in `src/lib/avatar-value.ts` — emoji, https URL or a ≤150 KiB png/jpeg/webp data URI — so this
// route only decides who may write and keeps the row.
import { AVATAR_ACTOR_RE, checkAvatarValue, normalizeAvatarActor } from "../../lib/avatar-value.js";
import { errText } from "../errors.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

interface AvatarRow {
  actor: string;
  avatar_value: string;
  updated_at: string;
}

/** The shape `authenticate` reads and writes on a Hono context (see `src/app/auth.ts`). */
type AuthContext = Parameters<AppContext["authenticate"]>[0];

export function registerAvatarRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate, ensureExtraTables } = ctx;

  /**
   * A face is a presentation choice about a workspace, not a note: an agent token, even one with
   * write access, cannot repaint the team. People (their session) and admins may.
   */
  const requireAvatarWrite = async (c: AuthContext & { get: (k: "auth") => { role: string; kind?: string }; text: (body: string, status: 403) => Response }) => {
    const authErr = await authenticate(c, true);
    if (authErr) return authErr;
    const auth = c.get("auth");
    const human = auth.kind === "human";
    if (!human && auth.role !== "admin") return c.text(errText("avatar_forbidden", 403).body, 403);
    return null;
  };

  // 2d. The whole map in one read: every screen draws avatars, so one call serves all of them.
  // A read token sees the same pictures a writer does — they are shown on every card anyway.
  app.get(`${prefix}/avatars`, async (c) => {
    const authErr = await authenticate(c, false);
    if (authErr) return authErr;
    const readyErr = await ensureExtraTables();
    if (readyErr) return readyErr;
    let rows: AvatarRow[] = [];
    try {
      rows = await deps.storage.query<AvatarRow>("SELECT actor, avatar_value, updated_at FROM actor_avatars ORDER BY actor ASC");
    } catch {
      // A database that has not run 0010 yet answers the empty map instead of failing a screen.
      rows = [];
    }
    const avatars: Record<string, string> = {};
    for (const row of rows) avatars[row.actor] = row.avatar_value;
    return c.json({ ok: true, total: rows.length, avatars });
  });

  // 2d.2 Set (or replace) one actor's picture. `avatar_value` must be one of the three shapes.
  app.put(`${prefix}/avatars/:actor`, async (c) => {
    const writeErr = await requireAvatarWrite(c);
    if (writeErr) return writeErr;
    const readyErr = await ensureExtraTables();
    if (readyErr) return readyErr;
    const actor = normalizeAvatarActor(c.req.param("actor"));
    if (!actor || !AVATAR_ACTOR_RE.test(actor)) return c.text(errText("invalid_actor", 400).body, 400);
    const body = (await c.req.json().catch(() => null)) as { avatar_value?: unknown } | null;
    const checked = checkAvatarValue(body?.avatar_value);
    if (!checked.ok) return c.text(errText(checked.code, checked.code === "avatar_too_large" ? 413 : 400).body, checked.code === "avatar_too_large" ? 413 : 400);
    const now = new Date().toISOString();
    await deps.storage.execute(
      `INSERT INTO actor_avatars (actor, avatar_value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(actor) DO UPDATE SET avatar_value = excluded.avatar_value, updated_at = excluded.updated_at`,
      [actor, checked.value, now],
    );
    return c.json({ ok: true, actor, avatar_value: checked.value, avatar_value_kind: checked.kind, updated_at: now });
  });

  // 2d.3 Back to the deterministic picture: the same answer a workspace that never set one gives.
  app.delete(`${prefix}/avatars/:actor`, async (c) => {
    const writeErr = await requireAvatarWrite(c);
    if (writeErr) return writeErr;
    const readyErr = await ensureExtraTables();
    if (readyErr) return readyErr;
    const actor = normalizeAvatarActor(c.req.param("actor"));
    if (!actor) return c.text(errText("invalid_actor", 400).body, 400);
    const res = await deps.storage.execute("DELETE FROM actor_avatars WHERE actor = ?", [actor]);
    return c.json({ ok: true, actor, deleted: (res.changes ?? 0) > 0 });
  });
}
