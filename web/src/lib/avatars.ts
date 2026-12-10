/**
 * The faces a workspace has set, kept in one place the whole shell can read.
 *
 * An avatar appears in the feed, the note header, comments, the sidebar and the stats screen —
 * components that never see the workspace state and have no reason to carry it. So the map lives
 * beside them in a tiny subscribable store: `useAvatars()` re-renders every `<Avatar />` when a
 * save lands, without threading a prop through five layers.
 *
 * The value is one of three shapes the server accepts (`emoji:`, `https://`, `data:image/…`);
 * `safeAvatarValue()` is the client's second look, so a corrupted answer can never become a
 * `javascript:` source in an `<img>`.
 */
import { useSyncExternalStore } from "react";

export type AvatarMap = Record<string, string>;
export interface AvatarFetch {
  (input: string, init?: RequestInit): Promise<Response>;
}

const EMPTY: AvatarMap = {};

let snapshot: AvatarMap = EMPTY;
/** Lower-cased key → value, so `Rina`, `rina` and `OWNER-bootstrap` are one face. */
let byLower: AvatarMap = {};
const listeners = new Set<() => void>();

function publish(next: AvatarMap): void {
  snapshot = next;
  byLower = {};
  for (const [key, value] of Object.entries(next)) {
    const lower = key.trim().toLowerCase();
    if (lower) byLower[lower] = value;
  }
  for (const listener of listeners) listener();
}

export function getAvatarSnapshot(): AvatarMap {
  return snapshot;
}

export function subscribeAvatars(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The reactive read every `<Avatar />` uses. */
export function useAvatars(): AvatarMap {
  return useSyncExternalStore(subscribeAvatars, getAvatarSnapshot, getAvatarSnapshot);
}

export function setAvatarMap(next: AvatarMap): void {
  const clean: AvatarMap = {};
  for (const [key, value] of Object.entries(next)) {
    if (typeof value === "string" && safeAvatarValue(value)) clean[key] = value;
  }
  publish(clean);
}

/** Sign-out drops the faces with the rest of the session's surfaces. */
export function clearAvatarMap(): void {
  if (snapshot === EMPTY) return;
  publish(EMPTY);
}

export function avatarValueFor(actor: string | null | undefined): string | null {
  const key = String(actor ?? "").trim().toLowerCase();
  if (!key) return null;
  return byLower[key] ?? null;
}

/**
 * What may be drawn: the three shapes the server stores. Anything else (including a `data:` SVG,
 * which is a document and not a picture) is dropped by the client too.
 */
export function safeAvatarValue(value: string | null | undefined): string | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (text.startsWith("emoji:")) {
    const glyph = text.slice(6).trim();
    return glyph && glyph.length <= 32 ? `emoji:${glyph}` : null;
  }
  if (/^https:\/\/[^\s"'<>]+$/i.test(text)) return text;
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(text)) return text;
  return null;
}

/** The picture's kind, for the renderer: an emoji is text, the rest is an image source. */
export function avatarSourceType(value: string): "emoji" | "image" {
  return value.startsWith("emoji:") ? "emoji" : "image";
}

function headersWithToken(token: string): Record<string, string> {
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    "Content-Type": "application/json",
  };
}

/** Reads the whole map. Failure leaves the deterministic faces in place — never a broken screen. */
export async function loadAvatars(token: string, fetchImpl: AvatarFetch = (...args) => fetch(...args)): Promise<boolean> {
  try {
    const res = await fetchImpl("/api/v1/avatars", { headers: headersWithToken(token) });
    if (!res.ok) return false;
    const body = (await res.json()) as { avatars?: Record<string, unknown> } | null;
    const incoming = body?.avatars;
    if (!incoming || typeof incoming !== "object") return false;
    const clean: AvatarMap = {};
    for (const [actor, value] of Object.entries(incoming)) {
      if (typeof value === "string" && actor.trim()) clean[actor] = value;
    }
    setAvatarMap(clean);
    return true;
  } catch {
    return false;
  }
}

export type AvatarWriteResult = { ok: true; value: string | null } | { ok: false; code: string; status: number };

async function readErrorCode(res: Response): Promise<string> {
  try {
    const text = await res.text();
    const match = /^ERR\|([a-z_]+)$/.exec(text.trim());
    return match?.[1] ?? "avatar_failed";
  } catch {
    return "avatar_failed";
  }
}

export async function saveAvatar(
  token: string,
  actor: string,
  value: string,
  fetchImpl: AvatarFetch = (...args) => fetch(...args),
): Promise<AvatarWriteResult> {
  try {
    const res = await fetchImpl(`/api/v1/avatars/${encodeURIComponent(actor)}`, {
      method: "PUT",
      headers: headersWithToken(token),
      body: JSON.stringify({ avatar_value: value }),
    });
    if (!res.ok) return { ok: false, code: await readErrorCode(res), status: res.status };
    const body = (await res.json()) as { avatar_value?: unknown } | null;
    const stored = typeof body?.avatar_value === "string" ? body.avatar_value : value;
    publish({ ...snapshot, [actor]: stored });
    return { ok: true, value: stored };
  } catch {
    return { ok: false, code: "avatar_failed", status: 0 };
  }
}

export async function resetAvatar(
  token: string,
  actor: string,
  fetchImpl: AvatarFetch = (...args) => fetch(...args),
): Promise<AvatarWriteResult> {
  try {
    const res = await fetchImpl(`/api/v1/avatars/${encodeURIComponent(actor)}`, {
      method: "DELETE",
      headers: headersWithToken(token),
    });
    if (!res.ok) return { ok: false, code: await readErrorCode(res), status: res.status };
    const next: AvatarMap = { ...snapshot };
    for (const key of Object.keys(next)) {
      if (key.trim().toLowerCase() === actor.trim().toLowerCase()) delete next[key];
    }
    publish(next);
    return { ok: true, value: null };
  } catch {
    return { ok: false, code: "avatar_failed", status: 0 };
  }
}
