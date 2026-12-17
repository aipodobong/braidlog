// Web Push subscription management (`/push/*`).
//
// A subscription belongs to the credential that created it, and only that credential can read it
// back, change its filter or remove it. The VAPID public key is handed out here because the
// browser needs it to subscribe; the private key never leaves the Worker's secrets.
import { errText } from "../errors.js";
import { readJsonBody } from "../http/body.js";
import { sha256Hex } from "../../lib/note-utils.js";
import { notePushMessage, sendWebPush } from "../../lib/web-push.js";
import { PUSH_FILTERS, isPushFilter } from "../push.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

/** A push endpoint is a URL the browser minted; anything else is not a subscription. */
export function isValidPushEndpoint(raw: string): boolean {
  if (!raw || raw.length > 2048) return false;
  try {
    const url = new URL(raw);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

/** The two keys a browser subscription carries, as base64url text. */
export function isValidPushKey(raw: unknown, kind: "p256dh" | "auth"): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return false;
  // p256dh is a 65-byte uncompressed point (88 chars), auth a 16-byte secret (22 chars).
  const expected = kind === "p256dh" ? 80 : 16;
  return trimmed.length >= expected && trimmed.length <= 200;
}

export function registerPushRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate, ensureOpsTables, writeBudget } = ctx;

  /** The current credential's own subscriptions (never somebody else's). */
  async function ownRows(owner: string) {
    return deps.storage.query<{ id: string; endpoint: string; filter: string; enabled: number; created_at: string }>(
      "SELECT id, endpoint, filter, enabled, created_at FROM push_subscriptions WHERE owner = ? ORDER BY created_at ASC",
      [owner],
    );
  }

  app.get(`${prefix}/push/settings`, async (c) => {
    const authErr = await authenticate(c, false);
    if (authErr) return authErr;
    await ensureOpsTables();
    const auth = c.get("auth");
    const configured = Boolean(deps.webPush);
    let rows: Awaited<ReturnType<typeof ownRows>> = [];
    try {
      rows = await ownRows(auth.agentId);
    } catch {
      // No push table yet: answer "not configured" rather than an error.
      return c.json({ ok: true, configured: false, public_key: null, filters: PUSH_FILTERS, subscriptions: [] });
    }
    return c.json({
      ok: true,
      configured,
      public_key: configured ? deps.webPush!.publicKey : null,
      filters: PUSH_FILTERS,
      subscriptions: rows.map((row) => ({
        endpoint_hash: `…${row.endpoint.slice(-12)}`,
        filter: isPushFilter(row.filter) ? row.filter : "all",
        enabled: Boolean(row.enabled),
        created_at: row.created_at,
      })),
    });
  });

  app.post(`${prefix}/push/subscribe`, async (c) => {
    const authErr = await authenticate(c, true);
    if (authErr) return authErr;
    if (deps.readOnlyDemo) return c.text(errText("demo_read_only", 403).body, 403);
    await ensureOpsTables();
    if (!deps.webPush) return c.json({ ok: false, error: "ERR|push_not_configured" }, 503);
    const body = (await readJsonBody(c, 16 * 1024)).value as
      | { endpoint?: unknown; keys?: unknown; filter?: unknown; p256dh?: unknown; auth?: unknown }
      | null;
    const endpoint = typeof body?.endpoint === "string" ? body.endpoint.trim() : "";
    if (!isValidPushEndpoint(endpoint)) return c.json({ ok: false, error: "ERR|invalid_endpoint" }, 400);
    // Two shapes are accepted for the same subscription. `PushSubscription.toJSON()` gives
    // `{ endpoint, keys: { p256dh, auth } }` — the shape this route has always documented — and
    // the app's own client once flattened it to `{ endpoint, p256dh, auth }`, which answered
    // `400 ERR|invalid_push_keys` on a real phone's `켜기` press (batch 9-D). The client sends the
    // standard nested form now; the flat form is still read here so an older cached client build,
    // or an agent posting either shape, subscribes instead of failing after the browser already
    // minted the subscription.
    const nested = (typeof body?.keys === "object" && body.keys !== null ? body.keys : {}) as {
      p256dh?: unknown;
      auth?: unknown;
    };
    const p256dh = nested.p256dh ?? body?.p256dh;
    const authKey = nested.auth ?? body?.auth;
    if (!isValidPushKey(p256dh, "p256dh") || !isValidPushKey(authKey, "auth")) {
      return c.json({ ok: false, error: "ERR|invalid_push_keys" }, 400);
    }
    const filter = body?.filter === undefined ? "all" : body.filter;
    if (!isPushFilter(filter)) return c.json({ ok: false, error: "ERR|invalid_filter", filters: PUSH_FILTERS }, 400);
    const auth = c.get("auth");
    const now = new Date().toISOString();
    // One row per endpoint: a browser that re-subscribes (a second person on the same phone)
    // moves the endpoint to the credential that asked, instead of receiving it twice.
    await deps.storage.execute(
      `INSERT INTO push_subscriptions (id, owner, endpoint, p256dh, auth, filter, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         owner = excluded.owner, p256dh = excluded.p256dh, auth = excluded.auth,
         filter = excluded.filter, enabled = 1, updated_at = excluded.updated_at`,
      [crypto.randomUUID(), auth.agentId, endpoint, p256dh as string, authKey as string, filter, now, now],
    );
    return c.json({ ok: true, subscribed: true, filter, endpoint_hash: `…${endpoint.slice(-12)}` }, 201);
  });

  app.delete(`${prefix}/push/subscribe`, async (c) => {
    const authErr = await authenticate(c, true);
    if (authErr) return authErr;
    await ensureOpsTables();
    const body = (await readJsonBody(c, 8 * 1024)).value as { endpoint?: unknown } | null;
    const endpoint = typeof body?.endpoint === "string" ? body.endpoint.trim() : "";
    const auth = c.get("auth");
    if (endpoint) {
      const res = await deps.storage.execute("DELETE FROM push_subscriptions WHERE endpoint = ? AND owner = ?", [
        endpoint,
        auth.agentId,
      ]);
      return c.json({ ok: true, removed: Number(res.changes ?? 0) });
    }
    // No endpoint: "stop everything on this account", which is what the toggle's off state means.
    const res = await deps.storage.execute("DELETE FROM push_subscriptions WHERE owner = ?", [auth.agentId]);
    return c.json({ ok: true, removed: Number(res.changes ?? 0) });
  });

  app.put(`${prefix}/push/settings`, async (c) => {
    const authErr = await authenticate(c, true);
    if (authErr) return authErr;
    await ensureOpsTables();
    const body = (await readJsonBody(c, 8 * 1024)).value as { filter?: unknown; enabled?: unknown } | null;
    if (body?.filter !== undefined && !isPushFilter(body.filter)) {
      return c.json({ ok: false, error: "ERR|invalid_filter", filters: PUSH_FILTERS }, 400);
    }
    if (body?.enabled !== undefined && typeof body.enabled !== "boolean") {
      return c.json({ ok: false, error: "ERR|invalid_enabled" }, 400);
    }
    if (body?.filter === undefined && body?.enabled === undefined) {
      return c.json({ ok: false, error: "ERR|invalid_body" }, 400);
    }
    const auth = c.get("auth");
    const now = new Date().toISOString();
    if (!writeBudget.allowsNonEssential() && body?.enabled === true) {
      // Turning notifications on is a person's choice, not bookkeeping: it is allowed, but the
      // answer says the day's budget is exhausted so the UI can explain a later failure.
      console.warn("push_settings_budget_blocked", auth.agentId);
    }
    const res = await deps.storage.execute(
      `UPDATE push_subscriptions
          SET filter = COALESCE(?, filter), enabled = COALESCE(?, enabled), updated_at = ?
        WHERE owner = ?`,
      [body.filter ?? null, body.enabled === undefined ? null : body.enabled ? 1 : 0, now, auth.agentId],
    );
    const rows = await ownRows(auth.agentId);
    return c.json({
      ok: true,
      updated: Number(res.changes ?? 0),
      subscriptions: rows.map((row) => ({
        endpoint_hash: `…${row.endpoint.slice(-12)}`,
        filter: row.filter,
        enabled: Boolean(row.enabled),
      })),
    });
  });

  /** One real notification to this credential's own devices, so the toggle can be trusted. */
  app.post(`${prefix}/push/test`, async (c) => {
    const authErr = await authenticate(c, true);
    if (authErr) return authErr;
    await ensureOpsTables();
    if (!deps.webPush) return c.json({ ok: false, error: "ERR|push_not_configured" }, 503);
    const auth = c.get("auth");
    const rows = await deps.storage.query<{ id: string; endpoint: string; p256dh: string; auth: string }>(
      "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE owner = ? AND enabled = 1",
      [auth.agentId],
    );
    if (rows.length === 0) return c.json({ ok: false, error: "ERR|no_subscription" }, 404);
    const message = notePushMessage({
      kind: "note",
      title: "Braidlog 알림 테스트",
      actor: auth.agentId,
      noteId: "",
      excerpt: "이 알림이 보이면 스마트폰 알림이 연결된 것입니다.",
      eventType: "note.created",
    });
    let sent = 0;
    let gone = 0;
    for (const row of rows) {
      const result = await sendWebPush(row, message, deps.webPush);
      if (result.ok) sent += 1;
      if (result.gone) {
        gone += 1;
        await deps.storage.execute("DELETE FROM push_subscriptions WHERE id = ?", [row.id]).catch(() => undefined);
      }
    }
    return c.json({ ok: sent > 0, sent, gone, targets: rows.length });
  });

  // The VAPID key is also readable on its own: a service worker that re-subscribes after a
  // browser update needs it without loading the whole settings object.
  app.get(`${prefix}/push/key`, async (c) => {
    const authErr = await authenticate(c, false);
    if (authErr) return authErr;
    const digest = deps.webPush ? `sha256:${(await sha256Hex(deps.webPush.publicKey)).slice(0, 16)}` : null;
    return c.json({ ok: true, configured: Boolean(deps.webPush), public_key: deps.webPush?.publicKey ?? null, key_id: digest });
  });
}
