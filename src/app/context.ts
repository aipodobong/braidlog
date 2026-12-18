// The composition of one app instance: the per-app state and every helper a route
// module can ask for. Route modules receive this object and never build their own.
import { createAuthHelpers } from "./auth.js";
import { createWikilinkSync } from "./notes/graph.js";
import { createMarkdownLint } from "./notes/lint.js";
import { createNoteWriteHelpers } from "./notes/write.js";
import { createRealtime } from "./realtime.js";
import { createAppState } from "./state.js";
import { createTelemetry } from "./telemetry.js";
import { WriteBudget, writeBudgetUpsertSql } from "../lib/write-budget.js";
import { CountingStorage } from "../storage/write-counter.js";
import { D1BlobAdapter } from "../storage/d1-blob-adapter.js";
import type { AppDeps } from "./types.js";

export function createAppContext(rawDeps: AppDeps) {
  // Phase 3 (9-A): every write is counted here, once, whatever the host. The budget's own row is
  // written through the raw adapter, so the counter does not count itself on every flush.
  const budget =
    rawDeps.writeBudget ??
    new WriteBudget({
      budget: rawDeps.dailyWriteBudget,
      flush: async (row) => {
        await rawDeps.storage.execute(writeBudgetUpsertSql(), [row.day, row.rows, row.budget, row.updated_at]);
      },
    });
  const storage =
    rawDeps.storage instanceof CountingStorage ? rawDeps.storage : new CountingStorage(rawDeps.storage, budget);
  // R2 (`rawDeps.blob`) wins when bound; otherwise attachments fall back to the D1 `files`
  // table so photos work on a deployment that has no R2 subscription.
  const blob = rawDeps.blob ?? new D1BlobAdapter(storage, rawDeps.ensureFilesSchema);
  const deps: AppDeps = { ...rawDeps, storage, writeBudget: budget, blob };

  const state = createAppState(deps);
  const wikilinks = createWikilinkSync(deps);
  const markdownLint = createMarkdownLint(deps, () => state.actorSet());
  const noteWrite = createNoteWriteHelpers(deps);
  const auth = createAuthHelpers(deps, { forgetHumanActorCache: state.forgetHumanActorCache });
  const realtime = createRealtime(deps);
  const telemetry = createTelemetry(deps);
  return {
    deps,
    ...state,
    ...wikilinks,
    ...markdownLint,
    ...noteWrite,
    ...auth,
    ...realtime,
    ...telemetry,
  };
}

export type AppContext = ReturnType<typeof createAppContext>;
