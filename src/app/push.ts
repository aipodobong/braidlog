// Web Push dispatch: which subscription hears about which write.
//
// The alert filter lives on the subscription row, so the browser does not have to be trusted with
// it after sign-up:
//   - `all`      — every note and comment this person did not write themselves;
//   - `agents`   — only what an agent wrote (a person's own edits stay quiet);
//   - `comments` — only comments.
// A write never notifies its own author: the person who just pressed save already knows.
//
// Every D1 touch here is bookkeeping (a `last_status` column, a dead row's deletion), so it is
// the first thing the Phase 3 circuit breaker stops. The push request itself is not D1 and is
// always attempted while VAPID keys exist.
import { humanActorSet } from "../lib/note-utils.js";
import { notePushMessage, sendWebPush } from "../lib/web-push.js";
import type { ChangeEvent, ChangeEventType } from "../lib/change-feed.js";
import type { AppDeps } from "./types.js";

/** The event types a phone should hear about. `organized`/`locked` are UI state, not news. */
export const PUSH_EVENT_TYPES: ReadonlySet<ChangeEventType> = new Set<ChangeEventType>([
  "note.created",
  "note.updated",
  "note.deleted",
  "note.restored",
  "note.purged",
  "note.imported",
  "comment.created",
  "comment.updated",
  "comment.deleted",
]);

/** The three filters a subscription can carry. */
export const PUSH_FILTERS = ["all", "agents", "comments"] as const;
export type PushFilter = (typeof PUSH_FILTERS)[number];
export function isPushFilter(value: unknown): value is PushFilter {
  return typeof value === "string" && (PUSH_FILTERS as readonly string[]).includes(value);
}

export interface PushSubscriptionRow {
  id: string;
  owner: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  filter: string;
}

export interface PushDispatchResult {
  /** Why nothing was sent, when nothing was. */
  skipped?: "not_configured" | "not_notifiable" | "read_only";
  targets: number;
  sent: number;
  gone: number;
  failed: number;
}

export function createPushNotifier(deps: AppDeps) {
  // People are the configured owner words plus everyone with a login; cached for a minute so a
  // burst of notification sends does not re-read `human_users` once per subscription.
  let humans: { ids: Set<string>; at: number } | null = null;
  async function humanIds(): Promise<Set<string>> {
    const now = Date.now();
    if (humans && now - humans.at < 60_000) return humans.ids;
    const ids = new Set(humanActorSet(deps.humanActors));
    try {
      const rows = await deps.storage.query<{ agent_id: string }>("SELECT agent_id FROM human_users");
      for (const row of rows) {
        const id = String(row.agent_id ?? "").trim().toLowerCase();
        if (id) ids.add(id);
      }
    } catch {
      // pre-0005 schema: the configured names still count as people.
    }
    humans = { ids, at: now };
    return ids;
  }

  /** True when the actor is a person rather than an agent. */
  async function isHuman(actor: string): Promise<boolean> {
    const ids = await humanIds();
    return ids.has(actor.trim().toLowerCase());
  }

  function kindOf(type: ChangeEventType): "note" | "comment" {
    return type.startsWith("comment.") ? "comment" : "note";
  }

  /**
   * Send one change to every subscription it concerns.
   *
   * The caller has already committed the write; this is queued behind `waitUntil` where the
   * runtime has one. It never throws.
   */
  async function notify(event: ChangeEvent): Promise<PushDispatchResult> {
    const result: PushDispatchResult = { targets: 0, sent: 0, gone: 0, failed: 0 };
    if (deps.readOnlyDemo) {
      result.skipped = "read_only";
      return result;
    }
    if (!deps.webPush) {
      result.skipped = "not_configured";
      return result;
    }
    if (!PUSH_EVENT_TYPES.has(event.type)) {
      result.skipped = "not_notifiable";
      return result;
    }
    let rows: PushSubscriptionRow[];
    try {
      rows = await deps.storage.query<PushSubscriptionRow>(
        "SELECT id, owner, endpoint, p256dh, auth, filter FROM push_subscriptions WHERE enabled = 1",
      );
    } catch {
      // No push table (a database that never ran 0013): the feature is simply off.
      result.skipped = "not_configured";
      return result;
    }
    const kind = kindOf(event.type);
    const actorIsHuman = await isHuman(event.actor);
    const targets = rows.filter((row) => {
      // A person's own write is never news to them.
      if (row.owner === event.actor) return false;
      if (row.filter === "comments") return kind === "comment";
      if (row.filter === "agents") return !actorIsHuman;
      return true;
    });
    result.targets = targets.length;
    if (targets.length === 0) return result;

    const message = notePushMessage({
      kind,
      title: event.title ?? "",
      actor: event.actor,
      noteId: event.memo_id,
      excerpt: typeof event.data?.excerpt === "string" ? event.data.excerpt : undefined,
      eventType: event.type,
    });

    const today = new Date().toISOString();
    await Promise.all(
      targets.map(async (row) => {
        const sent = await sendWebPush(
          { endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth },
          message,
          deps.webPush!,
        );
        if (sent.ok) {
          result.sent += 1;
          return;
        }
        result.failed += 1;
        if (sent.gone) {
          result.gone += 1;
          // The browser says the subscription is gone: forget it instead of pushing forever.
          try {
            await deps.storage.execute("DELETE FROM push_subscriptions WHERE id = ?", [row.id]);
          } catch {
            // best effort
          }
          return;
        }
        // Only a failure is written back: a success is not worth a D1 row per notification.
        if (deps.writeBudget?.allowsNonEssential() !== false) {
          try {
            await deps.storage.execute(
              "UPDATE push_subscriptions SET last_status = ?, last_error = ?, updated_at = ? WHERE id = ?",
              [sent.status, sent.error ?? `http_${sent.status}`, today, row.id],
            );
          } catch {
            // bookkeeping must never fail the write that caused it
          }
        }
      }),
    );
    return result;
  }

  return { notify, isHuman };
}
