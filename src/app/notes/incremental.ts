import { diffBlocks, markdownToBlocks, publicBlocks } from "../../lib/note-utils.js";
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

type ReadRow = Pick<MemoRow, "id" | "title" | "content" | "headings_json" | "version">;
type Body = Record<string, unknown>;

export const byteLimits = { minimum: 128, maximum: 200000 };
export function validMaxBytes(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value)
    && value >= byteLimits.minimum && value <= byteLimits.maximum;
}

export interface IncrementalInput {
  sinceVersion: number;
  fallback?: "full" | "outline" | null;
}

interface DiffBody extends Body {
  mode: "diff";
  changed_blocks: ReturnType<typeof publicBlocks>;
  removed_block_ids: string[];
  unchanged_count: number;
}

interface OutlineBody extends Body {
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

const encoder = new TextEncoder();
const bytes = (s: string) => encoder.encode(s).byteLength;
const fullHint = "Full body exceeds max_bytes; use ?section=<heading> or ?from=bN&count=M.";

// Measure the actual wire representation, including delimiters, escaping and omission counts.
// null means even the mandatory header (including every deletion) would exceed the limit.
function fitPrefix(max: number, count: number, render: (n: number) => string): string | null {
  let best = render(0);
  if (bytes(best) > max) return null;
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = render(mid);
    if (bytes(candidate) <= max) {
      best = candidate;
      low = mid;
    } else high = mid - 1;
  }
  return best;
}

export function readJson(row: ReadRow, body: Body, max?: number, share?: Body, view?: "status" | "meta"): string | null {
  if (share) body = { ...body, ...share };
  const wire = JSON.stringify(body);
  if (max === undefined || bytes(wire) <= max) return wire;
  // Status must never fall back to parsing the Markdown for an outline, even after projection.
  if (view === "status") {
    const compact = JSON.stringify({ mode: "status", id: row.id, version: row.version, truncated: true, max_bytes_exceeded: true });
    return bytes(compact) <= max ? compact : null;
  }
  if (body.mode === "diff") {
    const { changed_blocks: blocks, ...header } = body as DiffBody;
    if (!blocks.length) {
      delete header.ignored_params;
      delete header.hint;
      const minimal = JSON.stringify({ ...header, changed_blocks: [] });
      return bytes(minimal) <= max ? minimal : null;
    }
    const extra: Body = {
      ...header, truncated: true,
      changed_block_ids: blocks.map(b => b.id),
      hint: "Read omitted blocks with ?from=bN&count=M or ?section=<heading>.",
    };
    const render = (n: number) => JSON.stringify({
      ...extra, changed_blocks: blocks.slice(0, n), omitted_changed_blocks: blocks.length - n,
    });
    for (const key of ["ignored_params", "hint", "changed_block_ids", "id"]) {
      if (bytes(render(0)) <= max) break;
      delete extra[key];
    }
    return fitPrefix(max, blocks.length, render);
  }

  const headings = Array.isArray(body.headings) ? body.headings : outlineHeadings(row);
  const header: Body = body.mode === "outline"
    ? { ...body }
    : {
        id: row.id, title: row.title, version: row.version, truncated: true,
        max_bytes_exceeded: true, content_bytes: bytes(row.content), hint: fullHint,
        diff_fallback: body.diff_fallback, ...share,
      };
  delete header.headings;
  const render = (n: number) => JSON.stringify({
    ...header, headings: headings.slice(0, n),
    ...(n < headings.length && { headings_truncated: true, total_headings: headings.length }),
  });
  // All headings can cost less than a partial list plus the truncation markers.
  for (const key of ["ignored_params", "hint", "title", "unchanged_count", "content_bytes", "id"]) {
    const all = render(headings.length);
    if (bytes(all) <= max) return all;
    if (bytes(render(0)) <= max) break;
    delete header[key];
  }
  return fitPrefix(max, headings.length, render);
}

const cell = (value: unknown) => String(value ?? "").replace(/[\r\n|]+/g, " ").trim();

export function diffToon(body: DiffBody, max?: number): string | null {
  const removed = body.removed_block_ids;
  const header = `OK|mode=diff|id=${body.id}|version=${body.version}|since_version=${body.since_version}|unchanged=${body.unchanged_count}`
    + (body.since_version_ahead ? "|ahead=1" : "");
  const deletions = removed.length ? "\nREMOVED|" + removed.join("|") : "";
  const lines = body.changed_blocks.map(b => `\n${cell(b.id)}|${cell(b.type)}|${cell(b.text)}`);
  const wire = header + deletions + lines.join("");
  if (max === undefined || bytes(wire) <= max) return wire;
  return fitPrefix(max, lines.length, n =>
    header + `|truncated=1|omitted=${lines.length - n}` + deletions + lines.slice(0, n).join(""));
}

export function outlineToon(row: ReadRow, max?: number, fallback?: Partial<OutlineBody>): string | null {
  const headings = fallback?.headings ?? outlineHeadings(row);
  const lines = headings.map(h => `\n${h.level}|${cell(h.text)}|${h.block_id ?? ""}`);
  let header = `OK|mode=outline|id=${row.id}|version=${row.version}`;
  if (fallback?.since_version) header += `|since_version=${fallback.since_version}`;
  if (fallback?.diff_fallback) header += "|diff_fallback=snapshot_not_found";
  if (!fallback?.since_version) header += "|truncated=1|max_bytes_exceeded=1";
  const details = [
    fallback?.since_version ? `|unchanged=${fallback.unchanged_count}` : `|content_bytes=${bytes(row.content)}`,
    `|title=${cell(row.title)}`, `|hint=${cell(fallback?.hint ?? fullHint)}`,
  ];
  const render = (n: number) => header + details.join("")
    + (n < lines.length ? `|headings_truncated=1|total_headings=${lines.length}` : "")
    + lines.slice(0, n).join("");
  if (max === undefined) return render(lines.length);
  while (true) {
    const all = render(lines.length);
    if (bytes(all) <= max) return all;
    if (!details.length || bytes(render(0)) <= max) break;
    details.pop();
  }
  return fitPrefix(max, lines.length, render);
}

export function readToon(row: ReadRow, wire: string, max?: number, diffFallback?: string, view?: "status" | "meta"): string | null {
  if (max === undefined || bytes(wire) <= max) return wire;
  if (view === "status") {
    const compact = `OK|mode=page|view=status|id=${row.id}|version=${row.version}|truncated=1|max_bytes_exceeded=1`;
    return bytes(compact) <= max ? compact : null;
  }
  return outlineToon(row, max, { diff_fallback: diffFallback });
}
