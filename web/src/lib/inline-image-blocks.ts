/**
 * Block model behind the inline-image editor: a note body split into plain text chunks and
 * standalone `![alt](url)` image lines, so the editor can paint a real picture where the line
 * actually sits while the saved Markdown stays byte-for-byte what the writer typed.
 *
 * Kept free of DOM and React so the round-trip rules run under Node in the contract suite.
 *
 * Invariants:
 * - `joinBlocks(parseBlocks(content)) === content` for every input (CRLF, trailing newlines,
 *   blank lines, an empty body included);
 * - a fenced code block (``` / ~~~) never yields an image block, however much it looks like one;
 * - an image line only becomes an image block when the note view would actually draw it: the
 *   whole trimmed line is one Markdown image, the target is a safe URL (`isSafeUrl` — http(s) or
 *   a same-origin relative path; `javascript:`/`data:` stay plain text), and the target is not a
 *   document the note view opens in the file viewer (`![report](…pdf)` is a document, not a photo).
 */

import { isPreviewableDocument } from "./doc-kinds";
import { isSafeUrl } from "./safe-url";

export interface TextBlock {
  type: "text";
  text: string;
  /** Offsets of `text` in the whole body (for mapping a caret between block and body). */
  start: number;
  end: number;
}

export interface ImageBlock {
  type: "image";
  /** The exact source line, no line terminator (`![alt](url)`, original whitespace kept). */
  raw: string;
  alt: string;
  src: string;
  /** Line breaks between the previous block and this line — kept here, not in a textarea. */
  before: string;
  /** Line breaks between this line and the next block. */
  after: string;
  /** Offsets of `raw` in the whole body. */
  start: number;
  end: number;
}

export type InlineBlock = TextBlock | ImageBlock;

/** Same shape the note view's block parser uses for a line that is one Markdown image. */
export const IMAGE_LINE_RE = /^!\[([^\]\n]*)\]\(((?:[^()\s]|\([^()\s]*\))+)\)$/;

/** Would the note view draw this target as a picture (and not as text or a document card)? */
export function isRenderableImageSrc(src: string): boolean {
  const raw = (src ?? "").trim();
  if (!raw) return false;
  if (!isSafeUrl(raw)) return false;
  if (isPreviewableDocument(raw)) return false;
  return true;
}

interface ImageLineSpan {
  /** Start of the line's first character (may carry leading spaces before `![`). */
  lineStart: number;
  /** End of the line, before the `\r?\n` terminator. */
  lineEnd: number;
  raw: string;
  alt: string;
  src: string;
}

/** Standalone image lines outside fenced code blocks, with their offsets in `content`. */
function findImageLines(content: string): ImageLineSpan[] {
  const spans: ImageLineSpan[] = [];
  let pos = 0;
  let inFence = false;
  while (pos <= content.length) {
    const nl = content.indexOf("\n", pos);
    let lineEnd = nl === -1 ? content.length : nl;
    if (lineEnd > pos && content[lineEnd - 1] === "\r") lineEnd -= 1;
    const line = content.slice(pos, lineEnd);
    const trimmed = line.trim();
    if (inFence) {
      if (/^(```|~~~)/.test(trimmed)) inFence = false;
    } else if (/^(```|~~~)/.test(trimmed)) {
      inFence = true;
    } else {
      const m = IMAGE_LINE_RE.exec(trimmed);
      if (m) {
        const alt = m[1] ?? "";
        const src = m[2] ?? "";
        if (isRenderableImageSrc(src)) {
          spans.push({ lineStart: pos, lineEnd, raw: line, alt, src });
        }
      }
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return spans;
}

/**
 * Split a body into text and image blocks. Every character of `content` lands in exactly one
 * block: text blocks own their characters, image blocks own their line plus the adjacent line
 * breaks (`before` / `after`), which are trimmed off the neighbouring text so an image between
 * two paragraphs does not leave blank textareas above and below its card.
 */
export function parseBlocks(content: string): InlineBlock[] {
  if (!content) return [{ type: "text", text: "", start: 0, end: 0 }];
  const spans = findImageLines(content);
  if (spans.length === 0) return [{ type: "text", text: content, start: 0, end: content.length }];

  const blocks: InlineBlock[] = [];
  let cursor = 0;
  for (const span of spans) {
    let chunk = content.slice(cursor, span.lineStart);
    let chunkStart = cursor;
    const prev = blocks[blocks.length - 1];
    if (prev?.type === "image") {
      const lead = /^[\r\n]+/.exec(chunk);
      if (lead) {
        prev.after += lead[0];
        chunk = chunk.slice(lead[0].length);
        chunkStart += lead[0].length;
      }
    }
    const trail = /[\r\n]+$/.exec(chunk);
    let sep = "";
    if (trail) {
      sep = trail[0];
      chunk = chunk.slice(0, chunk.length - sep.length);
    }
    if (chunk !== "") {
      blocks.push({ type: "text", text: chunk, start: chunkStart, end: chunkStart + chunk.length });
      blocks.push({
        type: "image",
        raw: span.raw,
        alt: span.alt,
        src: span.src,
        before: sep,
        after: "",
        start: span.lineStart,
        end: span.lineEnd,
      });
    } else if (blocks[blocks.length - 1]?.type === "image") {
      // Two image lines back to back: the newline run between them rides on the first one.
      (blocks[blocks.length - 1] as ImageBlock).after += sep;
      blocks.push({
        type: "image",
        raw: span.raw,
        alt: span.alt,
        src: span.src,
        before: "",
        after: "",
        start: span.lineStart,
        end: span.lineEnd,
      });
    } else {
      blocks.push({
        type: "image",
        raw: span.raw,
        alt: span.alt,
        src: span.src,
        before: sep,
        after: "",
        start: span.lineStart,
        end: span.lineEnd,
      });
    }
    cursor = span.lineEnd;
  }

  let tail = content.slice(cursor);
  const prev = blocks[blocks.length - 1];
  if (prev?.type === "image") {
    const lead = /^[\r\n]+/.exec(tail);
    if (lead) {
      prev.after = lead[0];
      tail = tail.slice(lead[0].length);
      cursor += lead[0].length;
    }
  }
  if (tail !== "") {
    blocks.push({ type: "text", text: tail, start: cursor, end: content.length });
  }
  return blocks;
}

/** Reassemble the blocks into the exact Markdown body. */
export function joinBlocks(blocks: InlineBlock[]): string {
  let out = "";
  for (const block of blocks) {
    out += block.type === "text" ? block.text : block.before + block.raw + block.after;
  }
  return out;
}

export function blocksHaveImages(blocks: InlineBlock[]): boolean {
  return blocks.some((block) => block.type === "image");
}

/** An alt/caption the Markdown image syntax can carry: no closing bracket, no newline. */
export function sanitizeAltText(alt: string): string {
  return (alt ?? "").replace(/[\r\n\]]/g, "");
}

function imageRaw(alt: string, src: string): string {
  return `![${sanitizeAltText(alt)}](${src})`;
}

/** Replace one text block's contents (the textarea's onChange). */
export function replaceTextBlock(blocks: InlineBlock[], index: number, text: string): InlineBlock[] {
  const block = blocks[index];
  if (!block || block.type !== "text") return blocks;
  const next = blocks.slice();
  next[index] = { ...block, text, end: block.start + text.length };
  return next;
}

/** Edit a caption: rewrites the line's `![alt](url)` with the same target. */
export function replaceImageCaption(blocks: InlineBlock[], index: number, alt: string): InlineBlock[] {
  const block = blocks[index];
  if (!block || block.type !== "image") return blocks;
  const next = blocks.slice();
  next[index] = { ...block, alt: sanitizeAltText(alt), raw: imageRaw(alt, block.src) };
  return next;
}

/** Swap the picture behind an image line (after a replacement upload), keeping the caption. */
export function replaceImageSrc(blocks: InlineBlock[], index: number, src: string): InlineBlock[] {
  const block = blocks[index];
  if (!block || block.type !== "image") return blocks;
  const next = blocks.slice();
  next[index] = { ...block, src, raw: imageRaw(block.alt, src) };
  return next;
}

/** The `원문` toggle: write the block's source line directly (it may stop being an image line). */
export function replaceImageRaw(blocks: InlineBlock[], index: number, raw: string): InlineBlock[] {
  const block = blocks[index];
  if (!block || block.type !== "image") return blocks;
  const next = blocks.slice();
  next[index] = { ...block, raw };
  return next;
}

/**
 * Delete an image block (the trash button). The surrounding text stays readable: a paragraph
 * before and after the picture are rejoined with one blank line (one newline if the image was
 * wedged between two adjacent source lines), and a picture at either end drops its line breaks.
 */
export function removeImageBlock(blocks: InlineBlock[], index: number): InlineBlock[] {
  const img = blocks[index];
  if (!img || img.type !== "image") return blocks;
  const prev = blocks[index - 1];
  const next = blocks[index + 1];
  const prevText = prev?.type === "text" ? prev : null;
  const nextText = next?.type === "text" ? next : null;
  const breaks = (img.before + img.after).split("\n").length - 1;
  // A picture on its own paragraph (blank line before and after = 4 line breaks) leaves one
  // blank line behind; a picture wedged between two adjacent source lines leaves one newline.
  const sep = prevText && nextText ? (breaks >= 3 ? "\n\n" : breaks >= 1 ? "\n" : "") : "";
  const out: InlineBlock[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    if (i === index) continue;
    if (i === index - 1 && prevText) {
      out.push({
        ...prevText,
        text: prevText.text + sep + (nextText?.text ?? ""),
        end: prevText.end + sep.length + (nextText?.text.length ?? 0),
      });
      continue;
    }
    if (i === index + 1 && nextText && prevText) continue;
    out.push(blocks[i]);
  }
  return out;
}

/**
 * Where a caret at `offset` in the whole body belongs: the text block holding it (clamped to
 * the end of the text before it, or the start of the text after it when the offset lands on an
 * image line or in the line breaks around it). Returns null when the body has no text block.
 */
export function locateCaret(
  blocks: InlineBlock[],
  offset: number,
): { blockIndex: number; local: number } | null {
  let best: { blockIndex: number; local: number } | null = null;
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (block.type !== "text") continue;
    if (offset < block.start) return best ?? { blockIndex: i, local: 0 };
    if (offset <= block.end) return { blockIndex: i, local: Math.max(0, offset - block.start) };
    best = { blockIndex: i, local: block.text.length };
  }
  return best;
}

/**
 * #18: a picture whose target is another host is not fetched until the reader asks for it, so
 * opening a note never tells a third-party host who is reading. Same rule as the note view.
 */
export function isExternalImageSrc(src: string, origin?: string): boolean {
  const compact = (src ?? "").trim().replace(/[\u0000-\u0020\u007f]/g, "");
  if (compact.startsWith("//") || compact.startsWith("/\\") || compact.startsWith("\\\\")) return true;
  if (!/^https?:\/\//i.test(compact)) return false;
  // `globalThis.location` keeps this module typechecking in the Worker/Node program too (no DOM lib).
  const loc = (globalThis as { location?: { origin?: string } }).location;
  const base = origin ?? loc?.origin ?? "";
  if (!base) return true;
  try {
    return new URL(compact, base).origin !== new URL(base).origin;
  } catch {
    return true;
  }
}
