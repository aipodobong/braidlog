/**
 * What may be drawn: the three shapes the server stores. Anything else (including a `data:` SVG,
 * which is a document and not a picture) is dropped by the client too.
 */
export function safeAvatarValue(value: string | null | undefined): string | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (text.startsWith("emoji:")) {
    const glyph = text.slice(6).trim();
    return glyph && glyph.length <= 32 ? `emoji:${glyph}` : null;
  }
  if (/^https:\/\/[^\s"'<>]+$/i.test(text)) return text;
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(text)) return text;
  return null;
}
