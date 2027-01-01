import type { StorageAdapter } from "../../storage/adapter.js";
import { classifyActor, extractHeadingsL1, markdownToBlocks } from "../../lib/note-utils.js";
import { parseTodos } from "../../lib/note-todos.js";
import { workFromRow, workToonCell } from "../../lib/note-work.js";
import type { MemoRow } from "../types.js";
import { noteVisibility, visibilityPosts } from "./visibility.js";

type VisibilityMemo = Pick<MemoRow, "id" | "status" | "version" | "updated_at">;
type ShareState = {
  shared: boolean | null;
  share_state: "public" | "private" | "unknown";
  visibility: ReturnType<typeof noteVisibility> | null;
};

// Reuse the read snapshot when available. Never select link credentials or post URLs.
export async function noteShareState(
  storage: StorageAdapter, memo: VisibilityMemo | string, now = Date.now(),
): Promise<ShareState> {
  const id = typeof memo === "string" ? memo : memo.id;
  try {
    const [link, posts, row] = await Promise.all([
      storage.first(
        "SELECT 1 AS present FROM public_shares WHERE memo_id = ? AND suspended_at IS NULL AND (expires_at IS NULL OR expires_at > ?)",
        [id, new Date(now).toISOString()],
      ),
      visibilityPosts(storage, [id]),
      typeof memo === "string"
        ? storage.first<VisibilityMemo>("SELECT id, status, version, updated_at FROM memos WHERE id = ?", [id]).catch(() => null)
        : memo,
    ]);
    const shared = Boolean(link);
    return {
      shared, share_state: shared ? "public" : "private",
      visibility: posts && row ? noteVisibility(row, shared, posts, now) : null,
    };
  } catch {
    return { shared: null, share_state: "unknown", visibility: null };
  }
}

export function noteTags(row: MemoRow): string[] {
  try {
    const tags: unknown = JSON.parse(row.tags_json || "[]");
    return Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export const cell = (value: unknown) => String(value ?? "").replace(/[\r\n|]+/g, " ").trim();

export function shareToon({ shared, share_state, visibility: v }: ShareState) {
  return `|shared=${v ? Number(shared) : ""}|share_state=${v ? share_state : "unknown"}|link=${v?.link ?? ""}|blog=${v?.blog ?? ""}|pub_ver=${v?.published_version ?? ""}|modified=${v?.modified ? 1 : 0}`;
}

export function buildNoteStatus(
  row: MemoRow, actors: ReadonlySet<string>, share: ShareState,
  tags = noteTags(row), contentBytes = new TextEncoder().encode(row.content).byteLength, work = workFromRow(row),
) {
  const body = {
    ok: true, mode: "status", id: row.id, title: row.title, version: row.version, status: row.status,
    folder: row.folder ?? "", pinned: Boolean(row.pinned), tags, locked: Boolean(row.locked),
    updated_at: row.updated_at, last_actor: row.last_actor, actor_kind: classifyActor(row.last_actor, actors),
    content_bytes: contentBytes, superseded_by: row.superseded_by ?? null, work, ...share,
  };
  const toon = () =>
    `OK|mode=page|view=status|id=${cell(body.id)}|version=${body.version}|title=${cell(body.title)}|status=${cell(body.status)}` +
    `|folder=${cell(body.folder)}|pinned=${Number(body.pinned)}|tags=${cell(tags.join(","))}|locked=${Number(body.locked)}` +
    `|updated_at=${cell(body.updated_at)}|bytes=${contentBytes}|actor=${cell(body.last_actor)}|actor_kind=${body.actor_kind}` +
    `${shareToon(share)}|superseded_by=${cell(body.superseded_by)}|work=${workToonCell(work)}`;
  return { body, toon };
}

// Only meta needs to walk the Markdown.
export function metaCounts(content: string, bytes: number) {
  const todos = parseTodos(content);
  return {
    blocks: markdownToBlocks(content).length, lines: content.split("\n").length,
    headings: extractHeadingsL1(content).length, chars: content.length, bytes,
    todos_open: todos.open, todos_done: todos.done,
  };
}
