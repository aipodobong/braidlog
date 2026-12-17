/**
 * Web Push, from the browser's side.
 *
 * Four things have to line up for a phone to buzz, and this hook owns the first three:
 *  1. the service worker (which shows the notification) is registered and active;
 *  2. the person granted notification permission — asked on the press of a button, never on load;
 *  3. the subscription (endpoint + the two keys) reaches `POST /push/subscribe`;
 *  4. the Worker signs and encrypts the push (that half is `src/lib/web-push.ts`).
 *
 * The filter is stored on the server with the subscription, so it survives a browser restart and
 * applies to every device this account used.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type PushFilter = "all" | "agents" | "comments";

export interface PushSettings {
  configured: boolean;
  publicKey: string | null;
  subscriptions: Array<{ endpoint_hash: string; filter: PushFilter; enabled: boolean }>;
}

export interface UsePushSettings {
  /** The browser has `serviceWorker` and `PushManager`. */
  supported: boolean;
  /** The deployment has VAPID keys. */
  configured: boolean;
  /** This credential has at least one enabled subscription. */
  subscribed: boolean;
  filter: PushFilter;
  permission: NotificationPermission | "unsupported";
  busy: boolean;
  error: string | null;
  notice: string | null;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  setFilter: (filter: PushFilter) => Promise<void>;
  sendTest: () => Promise<void>;
  refresh: () => Promise<void>;
}

function urlBase64ToBytes(base64: string): Uint8Array {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** The browser's subscription as the three fields the Worker stores. */
function serializeSubscription(subscription: PushSubscription): { endpoint: string; p256dh: string; auth: string } | null {
  const json = subscription.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } } | null;
  if (!json?.endpoint || !json.keys?.p256dh || !json.keys.auth) return null;
  return { endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth };
}

export function usePushSettings(token: string, enabled = true): UsePushSettings {
  const supported = useMemo(
    () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window,
    [],
  );
  const [settings, setSettings] = useState<PushSettings>({ configured: false, publicKey: null, subscriptions: [] });
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(
    typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );
  const [filter, setFilterState] = useState<PushFilter>("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const registration = useRef<ServiceWorkerRegistration | null>(null);

  const authHeaders = useCallback(
    (json = false): HeadersInit => ({
      Authorization: `Bearer ${token}`,
      ...(json ? { "Content-Type": "application/json" } : {}),
    }),
    [token],
  );

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch("/api/v1/push/settings", { headers: authHeaders() });
      if (!res.ok) return;
      const body = (await res.json()) as {
        ok: boolean;
        configured?: boolean;
        public_key?: string | null;
        filters?: string[];
        subscriptions?: Array<{ endpoint_hash: string; filter: PushFilter; enabled: boolean }>;
      };
      setSettings({
        configured: Boolean(body.configured),
        publicKey: body.public_key ?? null,
        subscriptions: Array.isArray(body.subscriptions) ? body.subscriptions : [],
      });
      const first = body.subscriptions?.find((row) => row.enabled);
      if (first?.filter) setFilterState(first.filter);
    } catch {
      // The panel simply shows "not connected"; a failed read is not an error state here.
    }
  }, [authHeaders, token]);

  useEffect(() => {
    if (!enabled || !token) return;
    void refresh();
  }, [enabled, refresh, token]);

  const ensureWorker = useCallback(async (): Promise<ServiceWorkerRegistration | null> => {
    if (!supported) return null;
    if (registration.current) return registration.current;
    const reg = await navigator.serviceWorker.ready;
    registration.current = reg;
    return reg;
  }, [supported]);

  const enable = useCallback(async () => {
    setError(null);
    setNotice(null);
    if (!supported) {
      setError("unsupported");
      return;
    }
    if (!settings.configured || !settings.publicKey) {
      setError("notConfigured");
      return;
    }
    setBusy(true);
    try {
      const permissionResult = await Notification.requestPermission();
      setPermission(permissionResult);
      if (permissionResult !== "granted") {
        setError("denied");
        return;
      }
      const reg = await ensureWorker();
      if (!reg) {
        setError("unsupported");
        return;
      }
      const existing = await reg.pushManager.getSubscription();
      const subscription =
        existing ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToBytes(settings.publicKey) as unknown as BufferSource,
        }));
      const payload = serializeSubscription(subscription);
      if (!payload) {
        setError("unsupported");
        return;
      }
      // The wire shape is the standard one (`PushSubscription.toJSON()`): the two keys belong
      // inside `keys`. Sending them flattened at the top level once made a real phone's `켜기`
      // press answer `400 ERR|invalid_push_keys` (batch 9-D); the server now reads both shapes,
      // and this side stays on the spec shape so any other client's parser agrees.
      const res = await fetch("/api/v1/push/subscribe", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({
          endpoint: payload.endpoint,
          keys: { p256dh: payload.p256dh, auth: payload.auth },
          filter,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? "subscribe_failed");
        return;
      }
      setNotice("subscribed");
      await refresh();
    } catch {
      setError("subscribe_failed");
    } finally {
      setBusy(false);
    }
  }, [authHeaders, ensureWorker, filter, refresh, settings.configured, settings.publicKey, supported]);

  const disable = useCallback(async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const reg = await ensureWorker();
      const subscription = await reg?.pushManager.getSubscription();
      if (subscription?.endpoint) {
        await fetch("/api/v1/push/subscribe", {
          method: "DELETE",
          headers: authHeaders(true),
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        }).catch(() => undefined);
        await subscription.unsubscribe().catch(() => undefined);
      }
      // Anything left (another device, a browser that forgot its subscription) goes with one call.
      await fetch("/api/v1/push/subscribe", { method: "DELETE", headers: authHeaders(true) }).catch(() => undefined);
      setNotice("unsubscribed");
      await refresh();
    } finally {
      setBusy(false);
    }
  }, [authHeaders, ensureWorker, refresh]);

  const setFilter = useCallback(
    async (next: PushFilter) => {
      setFilterState(next);
      setError(null);
      try {
        const res = await fetch("/api/v1/push/settings", {
          method: "PUT",
          headers: authHeaders(true),
          body: JSON.stringify({ filter: next }),
        });
        if (!res.ok) setError("filter_failed");
        await refresh();
      } catch {
        setError("filter_failed");
      }
    },
    [authHeaders, refresh],
  );

  const sendTest = useCallback(async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch("/api/v1/push/test", { method: "POST", headers: authHeaders(true) });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !body?.ok) setError(body?.error ?? "test_failed");
      else setNotice("testSent");
    } catch {
      setError("test_failed");
    } finally {
      setBusy(false);
    }
  }, [authHeaders]);

  const subscribed = settings.subscriptions.some((row) => row.enabled);

  return {
    supported,
    configured: settings.configured,
    subscribed,
    filter,
    permission,
    busy,
    error,
    notice,
    enable,
    disable,
    setFilter,
    sendTest,
    refresh,
  };
}
