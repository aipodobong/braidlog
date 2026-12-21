// Keep these helpers scoped to the simple Markdown image form used by clips.
const MARKDOWN_IMAGE = /!\[([^\]\n]*)\]\(([^)\s]+)\)/g;

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function supportsImageSrc(src: string): boolean {
  return /^(?:https?:\/\/|blob:|data:image\/(?:png|jpe?g|gif|webp|avif);base64,)/i.test(src);
}

export function proxyImageUrl(src: string): string {
  return `/api/v1/proxy/image?url=${encodeURIComponent(src)}`;
}

/**
 * Decode a `data:` image URI into a Blob without `fetch`.
 *
 * The worker's CSP lets `img` tags load `data:` images but keeps `connect-src` without `data:`,
 * so `fetch("data:…")` is refused in the deployed app; a data URI pasted or dropped in HTML still
 * has to become an attachment, and base64 decoding needs no network.
 */
export function dataUrlToBlob(src: string): Blob {
  const match = /^data:([^,]*?)(;base64)?,([\s\S]*)$/.exec(src);
  if (!match) throw new Error("invalid_data_url");
  const type = (match[1] || "application/octet-stream").split(";")[0] || "application/octet-stream";
  const payload = match[3] ?? "";
  if (!match[2]) return new Blob([decodeURIComponent(payload)], { type });
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

export function imagePlaceholder(jobId: string, alt: string, _index: number, _total: number): string {
  return `![${alt.trim() || "image"}](pending://${jobId})`;
}

export function rewriteExternalImagesToProxy(markdown: string): string {
  return markdown.replace(MARKDOWN_IMAGE, (_match, alt: string, src: string) => {
    if (!/^https?:\/\//i.test(src)) return `![${alt}](${src})`;
    return `![${alt}](${proxyImageUrl(src)})`;
  });
}

export function dropDataImages(markdown: string): string {
  return markdown.replace(MARKDOWN_IMAGE, (_match, alt: string, src: string) => {
    return /^data:/i.test(src) ? alt.trim() || "image" : `![${alt}](${src})`;
  });
}

export function replacePendingToken(markdown: string, jobId: string, replacement: string): string {
  const token = new RegExp(`!\\[([^\\]\\n]*)\\]\\(pending://${escapeRegExp(jobId)}\\)`, "g");
  return markdown.replace(token, () => replacement);
}

export function collectPendingTokens(markdown: string): string[] {
  const tokens = new Set<string>();
  const pendingImage = /!\[[^\]\n]*\]\(pending:\/\/([^) \t\r\n]+)\)/g;
  for (const match of markdown.matchAll(pendingImage)) tokens.add(match[1]);
  return [...tokens];
}
