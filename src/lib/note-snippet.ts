// Search match snippets: where in a note did the query hit, and how often.
//
// `/query` used to return only the note's L0 summary (its first 200 characters), so a match deep
// in a long body told the caller nothing about *where* it matched and forced an outline or full
// read. This computes, from the note's body, a short context window around the first match, the
// block id (`bN`) that holds it, and the number of occurrences — no FTS table required, so it
// behaves the same on D1 (FTS5) and the LIKE fallback.
import { markdownToBlocks } from "./note-utils.js";

export interface SearchSnippet {
  snippet: string | null;
  matched_block_id: string | null;
  match_count: number;
}

export function queryTokens(q: string): string[] {
  return String(q ?? "")
    .split(/\s+/)
    .map((t) => t.replace(/["'*()]/g, "").trim())
    .filter(Boolean);
}

function countOccurrences(haystackLower: string, needleLower: string): number {
  if (!needleLower) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystackLower.indexOf(needleLower, from);
    if (at === -1) break;
    count += 1;
    from = at + needleLower.length;
  }
  return count;
}

/**
 * Build the snippet for one note.
 *
 * The match term is the full query phrase when the body contains it, otherwise the longest query
 * token that occurs in the body. `snippet` is ~40 characters before and ~60 after the first hit
 * (whitespace collapsed, ellipses when clipped); `matched_block_id` is the `bN` block holding
 * that hit; `match_count` counts the term's occurrences in the whole body.
 */
export function buildSearchSnippet(
  content: string,
  q: string,
  opts?: { before?: number; after?: number },
): SearchSnippet {
  const before = opts?.before ?? 40;
  const after = opts?.after ?? 60;
  const body = String(content ?? "");
  if (!body) return { snippet: null, matched_block_id: null, match_count: 0 };
  const lower = body.toLowerCase();
  const tokens = queryTokens(q);
  const phrase = String(q ?? "").trim().toLowerCase();
  let term = "";
  if (phrase && lower.includes(phrase)) {
    term = phrase;
  } else {
    const byLength = [...tokens].sort((a, b) => b.length - a.length);
    term = byLength.find((t) => lower.includes(t.toLowerCase()))?.toLowerCase() ?? "";
  }
  if (!term) return { snippet: null, matched_block_id: null, match_count: 0 };

  const at = lower.indexOf(term);
  const matchCount = countOccurrences(lower, term);
  const start = Math.max(0, at - before);
  const end = Math.min(body.length, at + term.length + after);
  const raw = body.slice(start, end).replace(/\s+/g, " ").trim();
  const snippet = `${start > 0 ? "…" : ""}${raw}${end < body.length ? "…" : ""}`;

  let matchedBlockId: string | null = null;
  if (at >= 0) {
    const blocks = markdownToBlocks(body);
    let offset = 0;
    // Locate the block whose raw source covers the match offset (blocks are source order).
    for (const block of blocks) {
      const raw = block.raw ?? block.text;
      const found = body.indexOf(raw, offset);
      if (found === -1) continue;
      if (at >= found && at < found + raw.length) {
        matchedBlockId = block.id;
        break;
      }
      offset = found + raw.length;
    }
  }
  return { snippet, matched_block_id: matchedBlockId, match_count: matchCount };
}
