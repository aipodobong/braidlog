// Health & build metadata (`GET /{prefix}/health`).
//
// Phase 3 (9-A) added the D1 write budget to this answer: the daily row count, the ceiling and
// the circuit breaker's state (`ok` / `warn` at 70% / `blocked` at 85%). It is public on purpose
// — percentages and a state word, never a token or a note — because the sidebar badge and an
// uptime check both need to read it without a credential.
import { createRoute, z } from "@hono/zod-openapi";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

export function registerHealthRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, writeBudget } = ctx;

    // 1. Health
    const healthRoute = createRoute({
      method: "get",
      path: `${prefix}/health`,
      responses: {
        200: {
          description: "Health & build metadata",
          content: {
            "application/json": {
              schema: z.object({
                ok: z.boolean(),
                build_sha: z.string(),
                deployed_at: z.string(),
                read_only_demo: z.boolean(),
                blob_enabled: z.boolean(),
                push_enabled: z.boolean(),
                write_budget: z.object({
                  day: z.string(),
                  day_timezone: z.literal("UTC"),
                  resets_at: z.string(),
                  used: z.number(),
                  budget: z.number(),
                  pct: z.number(),
                  state: z.enum(["ok", "warn", "blocked"]),
                  remaining: z.number(),
                }),
              }),
            },
          },
        },
      },
    });
    app.openapi(healthRoute, async (c) => {
      // Adopt today's stored count before answering: a fresh isolate used to report `used: 0`
      // until its first telemetry flush hydrated the budget (the "write budget used 0" question
      // from the 2026-12-23 launch gate).
      await ctx.ensureBudgetHydrated();
      const budget = writeBudget.snapshot();
      return c.json({
        ok: true,
        build_sha: deps.buildSha ?? "dev",
        deployed_at: deps.deployedAt ?? new Date().toISOString(),
        read_only_demo: Boolean(deps.readOnlyDemo),
        blob_enabled: Boolean(deps.blob),
        push_enabled: Boolean(deps.webPush),
        write_budget: {
          day: budget.day,
          day_timezone: budget.day_timezone,
          resets_at: budget.resets_at,
          used: budget.used,
          budget: budget.budget,
          pct: budget.pct,
          state: budget.state,
          remaining: budget.remaining,
        },
      });
    });

}
