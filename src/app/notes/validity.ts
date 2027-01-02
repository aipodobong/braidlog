import type { StorageAdapter } from "../../storage/adapter.js";
import { noteWebUrl } from "../http/note-url.js";
import type { MemoRow } from "../types.js";

// Stored timestamps are normalized to UTC with millisecond precision.
export const ACTIVE_NOTE = "(COALESCE(m.superseded_by, '') = '' AND (m.expired_at IS NULL OR m.expired_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')))";

export function parseExpiry(value: unknown) {
  if (value === undefined || value === null) return value;
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return false;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) return false;
  return date.toISOString();
}

export function validityState(row: Pick<MemoRow, "superseded_by" | "expired_at">, now = Date.now()) {
  return row.superseded_by ? "superseded" : row.expired_at && Date.parse(row.expired_at) <= now ? "expired" : "active";
}

type Validity = Pick<MemoRow, "superseded_by" | "superseded_at" | "expired_at">;

export function validityFields(row: Validity, title: string | null, now = Date.now()) {
  const validity_state = validityState(row, now);
  const id = row.superseded_by ?? null;
  const url = id ? noteWebUrl(id) : null;
  const hint = id ? `이 메모는 대체됨 — 최신: ${title ?? id} (${url})`
    : validity_state === "expired" ? `만료 시각: ${row.expired_at}` : undefined;
  return {
    validity_state, validity_hint: hint, expired_at: row.expired_at ?? null,
    superseded_at: row.superseded_at ?? null, superseded_by: id, superseded_by_title: title, superseded_by_url: url,
  };
}

export async function readValidity(storage: StorageAdapter, row: Validity) {
  const target = row.superseded_by
    ? await storage.first<{ title: string }>("SELECT title FROM memos WHERE id = ?", [row.superseded_by]).catch(() => null)
    : null;
  return validityFields(row, target?.title ?? null);
}
