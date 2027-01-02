import { ACTIVE_NOTE } from "./validity.js";
// The database half of the one-click context pack: select the anchoring notes and hand them
// to the pure `buildContextPack` (src/lib/context-pack.ts). Shared by REST
// `GET /api/v1/context-pack` and the MCP `context_pack` tool so both return the same pack.
import {
  buildContextPack,
  CONTEXT_PACK_DEFAULT_LIMIT,
  CONTEXT_PACK_DEFAULT_MAX_CHARS,
  CONTEXT_PACK_MAX_CHARS,
  CONTEXT_PACK_MAX_LIMIT,
  CONTEXT_PACK_MIN_MAX_CHARS,
  type ContextPackNote,
  type ContextPackResult,
} from "../../lib/context-pack.js";
import { workFromRow, type WorkColumns } from "../../lib/note-work.js";
import type { AppContext } from "../context.js";

export interface ContextPackRequest {
  /** Comma-separated string or array; leading `#` is accepted and stripped. */
  tags?: string | string[] | null;
  pinned?: string | boolean | number | null;
  max_chars?: string | number | null;
  limit?: string | number | null;
}

export type ContextPackOutcome =
  | { ok: true; result: ContextPackResult & { limit: number } }
  | { ok: false; status: 400; error: string; hint: string };

const MAX_TAG_ITEMS = 20;

function parseTagsInput(raw: ContextPackRequest["tags"]): string[] {
  const list = Array.isArray(raw) ? raw : String(raw ?? "").split(",");
  const out: string[] = [];
  for (const item of list) {
    const tag = String(item ?? "").trim().replace(/^#+/, "").trim();
    if (tag && !out.includes(tag) && tag.length <= 200) out.push(tag);
    if (out.length >= MAX_TAG_ITEMS) break;
  }
  return out;
}

function parseBoolFlag(raw: ContextPackRequest["pinned"]): boolean | null {
  if (raw === undefined || raw === null) return null;
  const value = String(raw).trim().toLowerCase();
  if (value === "1" || value === "true" || value === "yes") return true;
  if (value === "0" || value === "false" || value === "no") return false;
  return null;
}

function parseIntClamped(raw: string | number | null | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

interface PackRow extends WorkColumns {
  id: string;
  title: string;
  summary_l0: string;
  content: string;
  tags_json: string;
  pinned: number;
  updated_at: string;
}

function tagsOfRow(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export async function readContextPack(ctx: AppContext, request: ContextPackRequest, now = new Date()): Promise<ContextPackOutcome> {
  const { deps } = ctx;
  const tags = parseTagsInput(request.tags);
  const pinnedFlag = parseBoolFlag(request.pinned);
  // The default selection (nothing given) is the pinned notes: those are the workspace's anchors.
  const pinned = pinnedFlag === null ? tags.length === 0 : pinnedFlag;
  if (!pinned && tags.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "invalid_context_pack",
      hint: "Give `tags=anchor` (comma list) or `pinned=1` — or omit both to receive the pinned notes.",
    };
  }
  const maxChars = parseIntClamped(request.max_chars, CONTEXT_PACK_DEFAULT_MAX_CHARS, CONTEXT_PACK_MIN_MAX_CHARS, CONTEXT_PACK_MAX_CHARS);
  const limit = parseIntClamped(request.limit, CONTEXT_PACK_DEFAULT_LIMIT, 1, CONTEXT_PACK_MAX_LIMIT);

  const clauses: string[] = [ACTIVE_NOTE, "m.status = 'normal'"];
  const params: Array<string | number> = [];
  if (pinned && tags.length > 0) {
    const marks = tags.map(() => "?").join(",");
    clauses.push(`(m.pinned = 1 OR EXISTS (SELECT 1 FROM json_each(m.tags_json) WHERE json_each.value IN (${marks})))`);
    params.push(...tags);
  } else if (pinned) {
    clauses.push("m.pinned = 1");
  } else {
    const marks = tags.map(() => "?").join(",");
    clauses.push(`EXISTS (SELECT 1 FROM json_each(m.tags_json) WHERE json_each.value IN (${marks}))`);
    params.push(...tags);
  }
  const rows = await deps.storage.query<PackRow>(
    `SELECT m.id, m.title, m.summary_l0, m.content, m.tags_json, m.pinned, m.updated_at,
            m.work_state, m.work_actor, m.work_until, m.work_at, m.work_note
       FROM memos m
      WHERE ${clauses.join(" AND ")}
      ORDER BY m.pinned DESC, m.updated_at DESC, m.id DESC
      LIMIT ?`,
    [...params, limit],
  );
  const nowMs = now.getTime();
  const notes: ContextPackNote[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    summary_l0: row.summary_l0 ?? "",
    content: row.content ?? "",
    tags: tagsOfRow(row.tags_json),
    pinned: Boolean(row.pinned),
    updated_at: row.updated_at,
    work: workFromRow(row, nowMs),
  }));
  const result = buildContextPack(notes, { tags, pinned, maxChars, now });
  return { ok: true, result: { ...result, limit } };
}
