/**
 * Pure helpers for the "paste an image and see it at once" surfaces.
 *
 * The editor's textarea only holds Markdown (`![alt](/api/v1/files/…)`), so a pasted picture is
 * invisible until save or preview. These helpers read the image references out of a draft so the
 * strip under the editor can paint them, and they hold the clipboard / drag-and-drop rules shared
 * by the read view and the two editors. No DOM or React here, so the contract tests run under Node.
 */

export type DraftImageKind = "attachment" | "local" | "external" | "pending" | "blocked";

export interface DraftImage {
  /** Stable per position, so two images with the same src still get distinct keys. */
  key: string;
  alt: string;
  src: string;
  kind: DraftImageKind;
  /** Set for `pending://<jobId>` placeholders while an upload is on the wire. */
  pendingId?: string;
}

const MARKDOWN_IMAGE = /!\[([^\]\n]*)\]\(([^)\s]+)\)/g;
const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|avif|bmp)(?:[?#]|$)/i;

/**
 * How a Markdown image target may be shown in the draft preview strip.
 *
 * - `attachment`: same-origin `/api/v1/files/…` (or another root-relative path) — safe to load.
 * - `local`: `blob:` — an object URL for a file that is still uploading.
 * - `external`: another host. The note renderer only loads those after a click (#18), so the
 *   strip does not fetch them either; it draws a chip instead.
 * - `pending`: the placeholder an in-flight upload left in the text.
 * - `blocked`: `data:`, `javascript:` and anything else the note body refuses to render.
 */
export function classifyDraftImageSrc(src: string): DraftImageKind {
  const raw = (src ?? "").trim();
  if (!raw) return "blocked";
  if (raw.startsWith("pending://")) return "pending";
  if (raw.startsWith("blob:")) return "local";
  if (raw.startsWith("/") && !raw.startsWith("//")) return "attachment";
  if (/^\.\.?\//.test(raw)) return "local";
  if (/^https?:\/\//i.test(raw)) return "external";
  return "blocked";
}

/** Every image reference in a draft, in document order, with `pending://` split into its id. */
export function extractDraftImages(markdown: string, limit = 40): DraftImage[] {
  if (!markdown || !markdown.includes("![")) return [];
  const images: DraftImage[] = [];
  MARKDOWN_IMAGE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MARKDOWN_IMAGE.exec(markdown)) !== null && images.length < limit) {
    const alt = match[1] ?? "";
    const src = (match[2] ?? "").trim();
    if (!src) continue;
    const kind = classifyDraftImageSrc(src);
    if (kind === "blocked") continue;
    const pendingId = kind === "pending" ? src.slice("pending://".length) : undefined;
    images.push({ key: `${images.length}:${src}`, alt, src, kind, pendingId });
  }
  return images;
}

/**
 * Add uploaded image Markdown at the end of a note body, on its own paragraph.
 * The existing body is never rewritten — only the separator before the new block is chosen.
 */
export function appendMarkdownImages(content: string, markdowns: string[]): string {
  const blocks = markdowns.map((block) => block.trim()).filter(Boolean);
  if (blocks.length === 0) return content;
  const joined = blocks.join("\n\n");
  if (!content) return joined;
  if (content.endsWith("\n\n")) return `${content}${joined}`;
  if (content.endsWith("\n")) return `${content}\n${joined}`;
  return `${content}\n\n${joined}`;
}

/** A file the browser handed us looks like a picture (some OS drags leave `type` empty). */
export function isImageFile(file: { type?: string; name?: string } | null | undefined): boolean {
  if (!file) return false;
  const type = (file.type ?? "").toLowerCase();
  if (type.startsWith("image/")) return true;
  if (type && type !== "application/octet-stream") return false;
  return IMAGE_EXT.test(file.name ?? "");
}

export interface ImageFileLike {
  type?: string;
  name?: string;
  size?: number;
  lastModified?: number;
}

/**
 * Image files carried by a clipboard or drop `DataTransfer`.
 *
 * Some browsers list a copied screenshot only under `items` (with `getAsFile()`), others only
 * under `files`, and Chrome's image drag can expose the same picture in both as two different
 * File objects. Both sources are read before anything is awaited (a DataTransfer is emptied once
 * the event loop turns) and de-duplicated by type/name/size/lastModified so one paste never
 * becomes two uploads.
 */
export function imageFilesFromDataTransfer<T extends ImageFileLike = File>(
  data: {
    files?: ArrayLike<T> | null;
    items?: ArrayLike<{ kind?: string; type?: string; getAsFile?: () => T | null }> | null;
  } | null | undefined,
): T[] {
  if (!data) return [];
  const picked: T[] = [];
  const seen = new Set<string>();
  // Not `lastModified`: Chromium stamps a fresh timestamp each time `item.getAsFile()` builds a
  // File for the clipboard, so the same copied picture listed in both `items` and `files` got
  // two different signatures and was pasted twice. Type + name + size identifies the bytes.
  const signature = (file: T) => `${file.type ?? ""}|${file.name ?? ""}|${file.size ?? ""}`;
  const add = (file: T | null | undefined) => {
    if (!file) return;
    const sig = signature(file);
    if (seen.has(sig)) return;
    seen.add(sig);
    picked.push(file);
  };
  const items = data.items ? Array.from(data.items) : [];
  for (const item of items) {
    if (item.kind !== "file" || !(item.type ?? "").toLowerCase().startsWith("image/")) continue;
    add(typeof item.getAsFile === "function" ? item.getAsFile() : null);
  }
  const files = data.files ? Array.from(data.files) : [];
  for (const file of files) {
    if (isImageFile(file)) add(file);
  }
  return picked;
}

/** Image-looking URLs from a `text/uri-list` drag payload (comments skipped, unique, capped). */
export function imageUrlsFromUriList(text: string, limit = 20): string[] {
  if (!text) return [];
  const urls: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const raw = line.trim();
    if (!raw || raw.startsWith("#")) continue;
    if (!/^https?:\/\//i.test(raw)) continue;
    if (!IMAGE_EXT.test(raw)) continue;
    if (!urls.includes(raw)) urls.push(raw);
    if (urls.length >= limit) break;
  }
  return urls;
}

/**
 * Whether a drag is likely to carry a picture, judged from its types during dragover.
 *
 * A picture dragged from another web page or from a folder arrives as a file (`Files`) or as a
 * URL list (`text/uri-list`). Selected text also advertises `text/html`, so that type alone does
 * not light up the drop zone.
 */
export function dragCarriesImages(types: ArrayLike<string> | null | undefined): boolean {
  if (!types) return false;
  const list = Array.from(types);
  return list.includes("Files") || list.includes("text/uri-list");
}

export function htmlHasImage(html: string): boolean {
  return /<img\b/i.test(html);
}

/**
 * Does an HTML clip carry any readable prose (vs. nothing but picture tags)?
 *
 * A copied picture arrives as an `text/html` fragment that is just `<img src>` (Chrome does this
 * for "Copy image", along with the bitmap). That is not a text clip, so the bitmap should win;
 * a copied paragraph with a picture in it still needs the rich-clip conversion.
 */
export function htmlHasProse(html: string): boolean {
  if (!html) return false;
  const text = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;|&#x?[aA]0;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 0;
}

/** A readable file/alt name from an image URL (`…/photo%201.jpg?w=800` -> `photo 1.jpg`). */
export function imageNameFromUrl(src: string, fallback = "image"): string {
  const raw = (src ?? "").trim();
  if (!raw || /^data:/i.test(raw)) return fallback;
  try {
    let path = raw.split(/[?#]/)[0];
    if (/^https?:\/\//i.test(raw)) {
      try {
        path = new URL(raw).pathname;
      } catch {
        // Fall back to the simple split below.
      }
    }
    const base = path.split("/").filter(Boolean).pop() ?? "";
    const decoded = decodeURIComponent(base).replace(/[[\]\n\r]/g, "");
    return decoded || fallback;
  } catch {
    return fallback;
  }
}

/**
 * True when the event target is a text field (or contenteditable): a paste/drop there belongs to
 * that field (the comment box, the search box, the editor), never to the read-only note body.
 * Duck-typed so the guard can be unit-tested without a DOM.
 */
export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; closest?: (selector: string) => unknown };
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === "function") {
    try {
      if (el.closest("[contenteditable='true']")) return true;
    } catch {
      // A stub object without a real DOM behind closest(): not editable.
    }
  }
  return false;
}
