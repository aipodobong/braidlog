/**
 * Per-note agent work status (`doing` / `done`).
 *
 * Several agents (rina, rina2, vooy, a human) read and write the same note. Before this marker,
 * two agents could start the same job because nothing on the note said "someone is on it",
 * and a finished job left no trace except a version bump. The marker is a tiny piece of
 * coordination metadata on the note row itself (`work_state`, `work_actor`, `work_until`,
 * `work_at`, `work_note`):
 *
 * - `doing`  — an agent (or a person) claimed the note; `by` is the token-derived actor and
 *              `until` is the claim's expiry (a `doing` marker past its `until` reads as
 *              `expired: true` so a stale claim never blocks the next agent forever).
 * - `done`   — the job the note was about finished; `by` / `at` say who and when.
 * - null     — cleared (all five columns NULL).
 *
 * The marker never bumps the note's `version`: claiming is not an edit, so an agent holding
 * `expected_version` for a content write is not thrown into a conflict by a claim. It does
 * change the page read's ETag (see the read route), so a cached reader sees the new marker.
 */

export const WORK_STATES = ["doing", "done"] as const;
export type WorkState = (typeof WORK_STATES)[number];

/** A claim without an explicit `until` lasts two hours before it reads as expired. */
export const DEFAULT_WORK_TTL_MS = 2 * 60 * 60 * 1000;
/** The free-text reason beside the marker is one short line, not a summary. */
export const MAX_WORK_NOTE_LEN = 120;

/** The columns the marker lives in (all NULL on a note nobody claimed). */
export interface WorkColumns {
  work_state?: string | null;
  work_actor?: string | null;
  work_until?: string | null;
  work_at?: string | null;
  work_note?: string | null;
}

export interface WorkInfo {
  state: WorkState;
  by: string | null;
  until: string | null;
  at: string | null;
  note: string | null;
  /** `doing` whose `until` is in the past: the claim is stale and no longer active. */
  expired: boolean;
}

function isWorkState(value: unknown): value is WorkState {
  return value === "doing" || value === "done";
}

/** Read the stored columns into the wire shape, or null when the note carries no marker. */
export function workFromRow(row: WorkColumns, now = Date.now()): WorkInfo | null {
  if (!isWorkState(row.work_state)) return null;
  const until = typeof row.work_until === "string" && row.work_until ? row.work_until : null;
  const untilMs = until ? Date.parse(until) : NaN;
  const expired = row.work_state === "doing" && until !== null && Number.isFinite(untilMs) && untilMs <= now;
  return {
    state: row.work_state,
    by: typeof row.work_actor === "string" && row.work_actor ? row.work_actor : null,
    until,
    at: typeof row.work_at === "string" && row.work_at ? row.work_at : null,
    note: typeof row.work_note === "string" && row.work_note ? row.work_note : null,
    expired,
  };
}

export type WorkInput =
  | { ok: true; state: WorkState | null; until: string | null; note: string | null }
  | { ok: false; error: string; hint: string };

/**
 * Validate the body of `PUT /pages/:id/work` (or the MCP `set_work_status` arguments):
 * `{ state: "doing" | "done" | "clear", until?, note? }`.
 *
 * - `doing`: `until` defaults to now + 2 h; an explicit `null`/"" means no expiry; any other
 *   value must be an ISO instant in the future. `note` is an optional one-line reason (≤ 120).
 * - `done`: only `state` + optional `note` matter (`until` is always cleared).
 * - `clear` (also `null`/""): clears every column.
 */
export function parseWorkInput(body: unknown, now = Date.now()): WorkInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "invalid_work_payload", hint: "Send a JSON object { state: 'doing' | 'done' | 'clear', until?, note? }." };
  }
  const record = body as { state?: unknown; until?: unknown; note?: unknown };
  const rawState = record.state;
  if (rawState === null || rawState === undefined || rawState === "" || rawState === "clear") {
    return { ok: true, state: null, until: null, note: null };
  }
  if (!isWorkState(rawState)) {
    return { ok: false, error: "invalid_work_state", hint: "state must be 'doing', 'done' or 'clear'." };
  }
  let note: string | null = null;
  if (record.note !== undefined && record.note !== null) {
    if (typeof record.note !== "string") {
      return { ok: false, error: "invalid_work_note", hint: "note must be a string (one line, ≤ 120 characters)." };
    }
    note = record.note.replace(/\s+/g, " ").trim();
    if (note.length > MAX_WORK_NOTE_LEN) {
      return { ok: false, error: "invalid_work_note", hint: `note must be at most ${MAX_WORK_NOTE_LEN} characters.` };
    }
    if (!note) note = null;
  }
  if (rawState === "done") {
    return { ok: true, state: "done", until: null, note };
  }
  // doing: resolve the expiry.
  if (record.until === undefined) {
    return { ok: true, state: "doing", until: new Date(now + DEFAULT_WORK_TTL_MS).toISOString(), note };
  }
  if (record.until === null || record.until === "") {
    return { ok: true, state: "doing", until: null, note };
  }
  if (typeof record.until !== "string") {
    return { ok: false, error: "invalid_work_until", hint: "until must be an ISO-8601 instant, null (no expiry) or omitted (now + 2 h)." };
  }
  const parsed = Date.parse(record.until);
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: "invalid_work_until", hint: "until must be an ISO-8601 instant, null (no expiry) or omitted (now + 2 h)." };
  }
  if (parsed <= now) {
    return { ok: false, error: "invalid_work_until", hint: "until must be in the future for a 'doing' claim." };
  }
  return { ok: true, state: "doing", until: new Date(parsed).toISOString(), note };
}

export type WorkFilter = { sql: string; params: string[] } | { error: string };

/**
 * The `?work=` filter for `/query`:
 * - `doing`  — active claims only (a `doing` marker past its `until` is not active);
 * - `done`   — finished notes;
 * - `any`    — any marker at all;
 * - anything else → `400 ERR|invalid_work`.
 */
export function workFilterClause(raw: string | null | undefined, nowIso: string): WorkFilter | null {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) return null;
  if (value === "doing") {
    return { sql: "(m.work_state = 'doing' AND (m.work_until IS NULL OR m.work_until = '' OR m.work_until > ?))", params: [nowIso] };
  }
  if (value === "done") return { sql: "m.work_state = 'done'", params: [] };
  if (value === "any" || value === "all") return { sql: "m.work_state IS NOT NULL", params: [] };
  return { error: "invalid_work" };
}

/** A tiny one-line label for TOON headers: `doing:rina:2026-12-25T09:00:00.000Z` or empty. */
export function workToonCell(work: WorkInfo | null): string {
  if (!work) return "";
  if (work.state === "done") return "done";
  return work.expired ? "doing:expired" : "doing";
}
