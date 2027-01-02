import { extractHeadingsL1, diffBlocks, markdownToBlocks, publicBlocks } from "../../lib/note-utils.js";
import type { AppContext } from "../context.js";
import type { MemoRow } from "../types.js";

/**
 * The stored outline with each heading's block id (`b0`, `b1`, …), so a reader that picked a
 * heading can immediately PATCH that block with `PATCH /pages/:id/blocks` instead of re-reading
 * the body to count blocks. Headings past level 3 have no block unit and carry `block_id: null`.
 */
export function outlineHeadings(
  row: Pick<MemoRow, "content" | "headings_json">,
): Array<{ level: number; text: string; block_id: string | null }> {
  let stored: Array<{ level?: unknown; text?: unknown }> = [];
  try {
    const parsed = JSON.parse(row.headings_json || "[]") as unknown;
    if (Array.isArray(parsed)) stored = parsed as Array<{ level?: unknown; text?: unknown }>;
  } catch {
    stored = [];
  }
  if (row.content === undefined) {
    return stored.map(h => ({
      level: Number(h.level) || 1, text: String(h.text ?? ""),
      block_id: "block_id" in h && typeof h.block_id === "string" ? h.block_id : null,
    }));
  }
  const headingBlocks = markdownToBlocks(row.content).filter(
    (block) => block.type === "h1" || block.type === "h2" || block.type === "h3",
  );
  let cursor = 0;
  return stored.map((heading) => {
    const level = Number(heading.level) || 1;
    const text = String(heading.text ?? "");
    let blockId: string | null = null;
    for (let i = cursor; i < headingBlocks.length; i += 1) {
      const block = headingBlocks[i];
      if (block.type !== `h${level}` || block.text.trim() !== text.trim()) continue;
      blockId = block.id;
      cursor = i + 1;
      break;
    }
    return { level, text, block_id: blockId };
  });
}

export function indexedHeadings(content: string) {
  return outlineHeadings({ content, headings_json: JSON.stringify(extractHeadingsL1(content)) });
}

export type ReadRow = Pick<MemoRow, "id" | "title" | "content" | "headings_json" | "version" | "content_bytes">;
export type Body = Record<string, unknown>;

export interface IncrementalInput {
  sinceVersion: number;
  fallback?: "full" | "outline" | null;
}

export interface DiffBody extends Body {
  mode: "diff";
  changed_blocks: ReturnType<typeof publicBlocks>;
  removed_block_ids: string[];
  unchanged_count: number;
}

export interface OutlineBody extends Body {
  mode: "outline";
  headings: ReturnType<typeof outlineHeadings>;
}

export type IncrementalResult =
  | { kind: "diff"; body: DiffBody }
  | { kind: "outline"; body: OutlineBody }
  | { kind: "fallback_full" };

export async function computeIncrementalRead(
  storage: AppContext["deps"]["storage"],
  row: ReadRow,
  { sinceVersion, fallback }: IncrementalInput,
): Promise<IncrementalResult> {
  const base = { id: row.id, version: row.version, since_version: sinceVersion };
  if (sinceVersion >= row.version) {
    return { kind: "diff", body: {
      ...base, mode: "diff", changed_blocks: [], removed_block_ids: [],
      unchanged_count: markdownToBlocks(row.content).length,
      ...(sinceVersion > row.version && {
        since_version_ahead: true,
        hint: "Requested since_version is newer than the note's current version.",
      }),
    } };
  }
  const snapshot = await storage.first<{ content: string }>(
    "SELECT content FROM memo_snapshots WHERE memo_id = ? AND version = ? ORDER BY created_at DESC LIMIT 1",
    [row.id, sinceVersion],
  );
  if (snapshot) {
    const diff = diffBlocks(snapshot.content, row.content);
    return { kind: "diff", body: {
      ...base, mode: "diff", ...diff, changed_blocks: publicBlocks(diff.changed_blocks),
    } };
  }
  if (fallback !== "outline") return { kind: "fallback_full" };
  return { kind: "outline", body: {
    ...base, title: row.title, mode: "outline", diff_fallback: "snapshot_not_found",
    headings: outlineHeadings(row), unchanged_count: markdownToBlocks(row.content).length,
    hint: "Snapshot for this version is gone. Follow up with ?section=<heading> or ?view=full.",
  } };
}
