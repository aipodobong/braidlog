import { ACTIVE_NOTE } from "../notes/validity.js";
// The workspace's own totals, in one round trip (`GET /{prefix}/summary`).
//
// The sidebar used to count what it had: the first 40 notes decided the tag and actor numbers
// until `/tags` and `/folders` answered, so the chrome read "폴더 0 / 태그 66 / 에이전트 5" for a few
// hundred milliseconds and then jumped to "9 / 105 / 7". A number that is wrong first and right
// later is worse than no number. This endpoint answers all of them at once, from the database that
// owns them, in a single batched read.
import { classifyActor } from "../../lib/note-utils.js";
import { respondJsonWithEtag } from "../http/respond.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

/**
 * The totals body `/summary` answers, shared with `GET /api/v1/agent/bootstrap` so the two
 * surfaces cannot disagree about a number. `ok` is added by the caller that shapes the response.
 */
export async function readWorkspaceSummary(ctx: AppContext): Promise<Record<string, unknown>> {
  const { deps, actorSet, writeBudget } = ctx;

  const [noteRows, tagRows, actorRows, trashRows] = (await deps.storage.batch([
    {
      // `notes` is what pressing "All notes" lists (`/query` defaults to `status=normal`), so the
      // chrome and the list cannot disagree by the archive's five notes.
      sql: `SELECT SUM(CASE WHEN status = 'normal' THEN 1 ELSE 0 END) AS notes,
                   SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived,
                   SUM(CASE WHEN status = 'normal' AND pinned = 1 THEN 1 ELSE 0 END) AS pinned
              FROM memos m
             WHERE ${ACTIVE_NOTE} AND status IN ('normal', 'archived')`,
      params: [],
    },
    {
      // `json_each` compares the stored label itself, the same way the tag filter does, so the
      // count here is the count pressing that tag lists.
      sql: `SELECT json_each.value AS tag, COUNT(*) AS count
              FROM memos m, json_each(m.tags_json)
             WHERE ${ACTIVE_NOTE} AND m.status = 'normal'
             GROUP BY json_each.value
             ORDER BY COUNT(*) DESC, json_each.value ASC`,
      params: [],
    },
    {
      sql: `SELECT last_actor AS actor, COUNT(*) AS count
              FROM memos m
             WHERE ${ACTIVE_NOTE} AND status = 'normal' AND last_actor IS NOT NULL AND last_actor != ''
             GROUP BY last_actor`,
      params: [],
    },
    {
      // The trash row's badge: one more statement in the same batch (no extra round trip).
      sql: `SELECT COUNT(*) AS cnt FROM memos WHERE status = 'trashed'`,
      params: [],
    },
  ])) as [
    Array<{ notes: number; archived: number | null; pinned: number | null }>,
    Array<{ tag: unknown; count: number }>,
    Array<{ actor: unknown; count: number }>,
    Array<{ cnt: number | null }>,
  ];

  const humans = await actorSet();
  const tags = tagRows
    .map((row) => ({ tag: String(row.tag ?? ""), count: Number(row.count ?? 0) }))
    .filter((row) => row.tag.length > 0);
  const actors = actorRows
    .map((row) => {
      const name = String(row.actor ?? "");
      return { name, count: Number(row.count ?? 0), kind: classifyActor(name, humans) };
    })
    .filter((row) => row.name.length > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  // Phase 3: the chrome also carries the day's write budget, so the person sees the breaker
  // before a bookkeeping write is skipped rather than after. Adopt today's stored row first:
  // an isolate that just woke up used to answer `used: 0` until its first telemetry flush.
  await ctx.ensureBudgetHydrated();
  const budget = writeBudget.snapshot();
  return {
    notes: Number(noteRows[0]?.notes ?? 0),
    archived: Number(noteRows[0]?.archived ?? 0),
    pinned: Number(noteRows[0]?.pinned ?? 0),
    trashed: Number(trashRows[0]?.cnt ?? 0),
    tags,
    actors,
    humans: actors.filter((row) => row.kind === "human").length,
    agents: actors.filter((row) => row.kind === "agent").length,
    write_budget: {
      day: budget.day,
      used: budget.used,
      budget: budget.budget,
      pct: budget.pct,
      state: budget.state,
      remaining: budget.remaining,
    },
  };
}

export function registerSummaryRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { authenticate } = ctx;

  app.get(`${prefix}/summary`, async (c) => {
    const authErr = await authenticate(c, false);
    if (authErr) return authErr;
    return respondJsonWithEtag(c, { ok: true, ...(await readWorkspaceSummary(ctx)) });
  });
}
