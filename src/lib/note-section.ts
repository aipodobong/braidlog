// Heading-addressed reads and writes (`?section=<heading>`, append/prepend/replace by heading).
//
// The block model (`markdownToBlocks`) only knows h1–h3 as block units; a section, however,
// exists at every heading level (h1–h6) and the boundaries are line-oriented. This module
// therefore works on the raw Markdown lines with the same fence rules as the block parser, so a
// `# fake heading` inside a ``` fence is never mistaken for a section and re-serialising an
// untouched section is byte-identical.
import { blocksToMarkdown, markdownToBlocks, publicBlocks, type BlockItem } from "./note-utils.js";

export interface HeadingLine {
  /** 0-based line index in the document. */
  line: number;
  level: number;
  text: string;
}

export interface BlockSpan {
  block: BlockItem;
  /** 0-based first line of the block's raw text. */
  start: number;
  /** 0-based exclusive end line (the block's own lines, not the blank separator). */
  end: number;
}

/** Scan ATX headings outside fenced code blocks. */
export function scanHeadings(md: string): HeadingLine[] {
  const out: HeadingLine[] = [];
  let inFence = false;
  let fenceMarker = "";
  const lines = md.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    const fence = /^(```+|~~~+)/.exec(trimmed);
    if (fence) {
      const marker = fence[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        inFence = false;
        fenceMarker = "";
      }
      continue;
    }
    if (inFence) continue;
    const m = /^(#{1,6})[ \t]+(.+?)[ \t]*$/.exec(trimmed);
    if (m) out.push({ line: i, level: m[1].length, text: m[2].trim() });
  }
  return out;
}

/** The block ids (`b0…`) whose raw text starts on each line, for mapping a heading line to a block. */
export function blockSpans(md: string): BlockSpan[] {
  const lines = md.split("\n");
  const blocks = markdownToBlocks(md);
  const spans: BlockSpan[] = [];
  let cursor = 0;
  for (const block of blocks) {
    while (cursor < lines.length && lines[cursor].trim() === "") cursor += 1;
    const rawLines = (block.raw ?? block.text ?? "").split("\n");
    const start = cursor;
    const end = Math.min(lines.length, start + rawLines.length);
    spans.push({ block, start, end });
    cursor = end;
  }
  return spans;
}

/** Normalise a heading query: trim and drop an optional leading `#… ` marker. */
export function normalizeHeadingQuery(raw: string): string {
  let text = String(raw ?? "").trim();
  const h = /^#{1,6}[ \t]+(.+)$/.exec(text);
  if (h) text = h[1].trim();
  return text;
}

function headingMatches(headings: HeadingLine[], query: string): HeadingLine[] {
  const q = normalizeHeadingQuery(query);
  if (!q) return [];
  const exact = headings.filter((h) => h.text === q);
  if (exact.length > 0) return exact;
  const lower = q.toLowerCase();
  return headings.filter((h) => h.text.toLowerCase() === lower);
}

export interface SectionSlice {
  found: true;
  level: number;
  text: string;
  /** Block id when the heading is a block unit (h1–h3); h4–h6 carry null. */
  block_id: string | null;
  /** 0-based line index of the heading line. */
  line_start: number;
  /** 0-based exclusive end line of the section. */
  line_end: number;
  /** Heading line + body, byte-identical to the source. */
  content_md: string;
  /** Body after the heading (no heading line), blank-trimmed at both ends. */
  body_md: string;
}

export type SectionLookup = SectionSlice | { found: false; available: Array<{ level: number; text: string; line: number }> };

/**
 * Slice one section by heading text.
 *
 * `occurrence` (1-based, default 1) picks among duplicate headings. `depth` (optional, 1..6)
 * limits how many heading levels below the section heading are included: a heading deeper than
 * `level + depth - 1` ends the slice. Without `depth` the section runs to the next heading of
 * the same or a higher level (the whole subtree).
 */
export function extractSection(
  md: string,
  opts: { heading: string; occurrence?: number; depth?: number | null },
): SectionLookup {
  const headings = scanHeadings(md);
  const matches = headingMatches(headings, opts.heading);
  const occurrence = Math.max(1, Math.trunc(opts.occurrence ?? 1));
  const target = matches[occurrence - 1];
  if (!target) {
    return {
      found: false,
      available: headings.map((h) => ({ level: h.level, text: h.text, line: h.line + 1 })),
    };
  }
  return sliceSectionAt(md, headings, target, opts.depth ?? null);
}

function sliceSectionAt(
  md: string,
  headings: HeadingLine[],
  target: HeadingLine,
  depth: number | null,
): SectionSlice {
  const lines = md.split("\n");
  const maxLevel = depth && depth > 0 ? Math.min(6, target.level + depth - 1) : null;
  let end = lines.length;
  for (const h of headings) {
    if (h.line <= target.line) continue;
    if (h.level <= target.level || (maxLevel !== null && h.level > maxLevel)) {
      end = h.line;
      break;
    }
  }
  // Trim trailing blank lines from the slice so the body ends on content.
  let contentEnd = end;
  while (contentEnd > target.line + 1 && lines[contentEnd - 1].trim() === "") contentEnd -= 1;
  const contentLines = lines.slice(target.line, contentEnd);
  const bodyLines = lines.slice(target.line + 1, contentEnd);
  while (bodyLines.length > 0 && bodyLines[0].trim() === "") bodyLines.shift();
  while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1].trim() === "") bodyLines.pop();
  const span = blockSpans(md).find(
    (s) => s.start === target.line && s.block.type === `h${target.level}`,
  );
  return {
    found: true,
    level: target.level,
    text: target.text,
    block_id: target.level <= 3 ? (span?.block.id ?? null) : null,
    line_start: target.line,
    line_end: contentEnd,
    content_md: contentLines.join("\n"),
    body_md: bodyLines.join("\n"),
  };
}

export interface SectionEditOptions {
  heading: string;
  occurrence?: number;
  op: "append" | "prepend" | "replace";
  contentMd?: string;
  createIfMissing?: boolean;
  /** Heading level used when `createIfMissing` creates a missing heading (1..6, default 2). */
  level?: number;
}

export interface SectionInfo {
  level: number;
  text: string;
  block_id: string | null;
  line_start: number;
  line_end: number;
  created?: true;
}

export type SectionEditResult =
  | { ok: true; content: string; section: SectionInfo }
  | { ok: false; code: "section_not_found"; available: Array<{ level: number; text: string; line: number }> };

function trimBlankEdges(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start += 1;
  while (end > start && lines[end - 1].trim() === "") end -= 1;
  return lines.slice(start, end);
}

function sectionInfoOf(md: string, target: HeadingLine, depth: number | null): SectionInfo {
  const slice = sliceSectionAt(md, scanHeadings(md), scanHeadings(md).find((h) => h.line === target.line) ?? target, depth);
  return {
    level: slice.level,
    text: slice.text,
    block_id: slice.block_id,
    line_start: slice.line_start,
    line_end: slice.line_end,
  };
}

/**
 * Append, prepend or replace around a heading section.
 *
 * - `append`: insert the content right after the section's last body line (before the next
 *   same-or-higher heading), separated by one blank line.
 * - `prepend`: insert right after the heading line (top of the section body).
 * - `replace`: replace the section body, keeping the heading line (an empty body clears it).
 * - `createIfMissing`: when no heading matches, append `## <heading>` (or `#`×level) and the
 *   content at the end of the document.
 */
export function applySectionEdit(md: string, opts: SectionEditOptions): SectionEditResult {
  const headings = scanHeadings(md);
  const matches = headingMatches(headings, opts.heading);
  const occurrence = Math.max(1, Math.trunc(opts.occurrence ?? 1));
  const target = matches[occurrence - 1];
  const contentLines = trimBlankEdges((opts.contentMd ?? "").replace(/\r\n/g, "\n").split("\n"));

  if (!target) {
    if (!opts.createIfMissing) {
      return {
        ok: false,
        code: "section_not_found",
        available: headings.map((h) => ({ level: h.level, text: h.text, line: h.line + 1 })),
      };
    }
    const level = Math.min(6, Math.max(1, Math.trunc(opts.level ?? 2)));
    const headingLine = `${"#".repeat(level)} ${normalizeHeadingQuery(opts.heading)}`;
    const base = md.replace(/\s+$/, "");
    const parts: string[] = [];
    if (base) parts.push(base, "");
    parts.push(headingLine);
    if (opts.op !== "replace" && contentLines.length > 0) parts.push("", ...contentLines);
    const content = parts.join("\n").replace(/\s+$/, "");
    const newLines = content.split("\n");
    const lineStart = newLines.findIndex((line) => line.startsWith(`${"#".repeat(level)} `));
    return {
      ok: true,
      content,
      section: {
        level,
        text: normalizeHeadingQuery(opts.heading),
        block_id: null,
        line_start: lineStart,
        line_end: newLines.length,
        created: true,
      },
    };
  }

  const lines = md.split("\n");
  const maxEnd = (() => {
    for (const h of headings) {
      if (h.line > target.line && h.level <= target.level) return h.line;
    }
    return lines.length;
  })();

  let newLines: string[];
  if (opts.op === "replace") {
    const head = lines.slice(0, target.line + 1);
    const after = trimBlankEdges(lines.slice(maxEnd));
    const body = contentLines.length > 0 ? ["", ...contentLines] : [];
    const tail = after.length > 0 ? ["", ...after] : [];
    newLines = [...head, ...body, ...tail];
  } else if (opts.op === "prepend") {
    if (contentLines.length === 0) return { ok: true, content: md, section: sectionInfoOf(md, target, null) };
    const head = lines.slice(0, target.line + 1);
    const rest = trimBlankEdges(lines.slice(target.line + 1, maxEnd));
    const after = lines.slice(maxEnd);
    const body = [...contentLines];
    if (rest.length > 0) body.push("", ...rest);
    newLines = [...head, "", ...body, ...(after.length > 0 ? ["", ...after] : [])];
  } else {
    // append: right after the last non-blank body line inside the section
    if (contentLines.length === 0) return { ok: true, content: md, section: sectionInfoOf(md, target, null) };
    let insertAt = target.line + 1;
    for (let i = maxEnd - 1; i > target.line; i -= 1) {
      if (lines[i].trim() !== "") {
        insertAt = i + 1;
        break;
      }
    }
    const before = lines.slice(0, insertAt);
    const after = lines.slice(maxEnd);
    newLines = [...before, "", ...contentLines, ...(after.length > 0 ? ["", ...after] : [])];
  }

  const content = newLines.join("\n").replace(/\s+$/, "");
  const newHeadings = scanHeadings(content);
  const newTarget = newHeadings.find((h) => h.line === target.line) ?? newHeadings[0];
  const slice = newTarget
    ? sliceSectionAt(content, newHeadings, newTarget, null)
    : { block_id: null as string | null, line_end: target.line + 1 };
  return {
    ok: true,
    content,
    section: {
      level: target.level,
      text: target.text,
      block_id: slice.block_id ?? null,
      line_start: target.line,
      line_end: slice.line_end,
    },
  };
}

export type DocumentAppendResult =
  | { ok: true; content: string; section?: SectionInfo }
  | { ok: false; code: "section_not_found"; available: Array<{ level: number; text: string; line: number }> };

export interface DocumentAppendOptions {
  contentMd: string;
  position?: "end" | "start";
  heading?: string;
  occurrence?: number;
  createIfMissing?: boolean;
  level?: number;
}

/**
 * The one-call append/prepend heart: add Markdown at the document edge, or inside a section
 * when `heading` is given. The join puts exactly one blank line between the existing text and
 * the new blocks (an existing trailing blank line is kept, never collapsed), and an empty note
 * takes the snippet as its whole body.
 */
export function applyDocumentEdge(md: string, opts: DocumentAppendOptions): DocumentAppendResult {
  const position = opts.position === "start" ? "start" : "end";
  const addition = (opts.contentMd ?? "").replace(/\r\n/g, "\n").replace(/^\s+|\s+$/g, "");
  if (opts.heading !== undefined && opts.heading !== null && String(opts.heading).trim() !== "") {
    return applySectionEdit(md, {
      heading: opts.heading,
      occurrence: opts.occurrence,
      op: position === "start" ? "prepend" : "append",
      contentMd: opts.contentMd,
      createIfMissing: opts.createIfMissing,
      level: opts.level,
    });
  }
  const base = md ?? "";
  if (!base.trim()) return { ok: true, content: addition };
  let content: string;
  if (position === "start") {
    content = addition ? `${addition}\n\n${base}` : base;
  } else if (base.endsWith("\n\n")) {
    content = `${base}${addition}`;
  } else if (base.endsWith("\n")) {
    content = `${base}\n${addition}`;
  } else {
    content = addition ? `${base}\n\n${addition}` : base;
  }
  return { ok: true, content };
}

export interface BlockWindowResult {
  found: boolean;
  total_blocks: number;
  from_block_id: string | null;
  next_block_id: string | null;
  blocks: Array<{ id: string; type: string; text: string }>;
  content_md: string;
}

/**
 * Read a window of blocks starting at `from` (`?from=b12&count=20`).
 *
 * The window is the block-level answer to "only this part of a long note": `outline` gives the
 * heading `block_id`s, and this returns exactly those blocks without the rest of the body.
 */
export function blockWindow(md: string, from: string | null, count: number): BlockWindowResult {
  const blocks = markdownToBlocks(md);
  const n = Math.max(1, Math.min(200, Math.trunc(count) || 20));
  if (!from) {
    const slice = blocks.slice(0, n);
    return {
      found: true,
      total_blocks: blocks.length,
      from_block_id: blocks[0]?.id ?? null,
      next_block_id: blocks[n]?.id ?? null,
      blocks: publicBlocks(slice),
      content_md: blocksToMarkdown(slice).replace(/\s+$/, ""),
    };
  }
  const idx = blocks.findIndex((b) => b.id === from.trim());
  if (idx === -1) {
    return { found: false, total_blocks: blocks.length, from_block_id: null, next_block_id: null, blocks: [], content_md: "" };
  }
  const slice = blocks.slice(idx, idx + n);
  return {
    found: true,
    total_blocks: blocks.length,
    from_block_id: blocks[idx].id,
    next_block_id: blocks[idx + n]?.id ?? null,
    blocks: publicBlocks(slice),
    content_md: blocksToMarkdown(slice).replace(/\s+$/, ""),
  };
}
