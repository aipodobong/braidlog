/**
 * How much a comment's photos may weigh.
 *
 * A comment is one text column — prose and pictures in the order they were written — and each
 * photo is a `data:image/…` URI inside it, because there is no attachment store behind a comment.
 * That makes the server's own cap (`MAX_COMMENT_BYTES`, 384 KB) the real budget: one picture
 * re-encoded to ~280 KB fits, two of them do not. The client should say so before a send comes
 * back as `comment_too_large`, and it must build the same string the send builds, or the two
 * numbers disagree.
 */

/** The server refuses a comment body above this (`MAX_COMMENT_BYTES` in `src/app/constants.ts`). */
export const COMMENT_CONTENT_LIMIT = 393_216;
/** What the client allows itself, so the last few bytes of a label never decide a send. */
export const COMMENT_CONTENT_BUDGET = 384_000;

/** The photo's Markdown, exactly as a posted comment carries it. */
export function commentPhotoMarkdown(src: string): string {
  return `![사진](${src})`;
}

/** The comment body a send would produce: the text, then one line per photo. */
export function commentContent(text: string, images: string[]): string {
  return [text.trim(), ...images.map((src) => commentPhotoMarkdown(src))].filter(Boolean).join("\n");
}

/** UTF-8 byte length — what the server measures. */
export function commentContentBytes(text: string, images: string[]): number {
  return new TextEncoder().encode(commentContent(text, images)).byteLength;
}

/** True when the comment (text plus every photo) still fits the server's cap. */
export function fitsCommentContent(text: string, images: string[]): boolean {
  return commentContentBytes(text, images) <= COMMENT_CONTENT_BUDGET;
}
