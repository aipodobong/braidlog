/**
 * A server-side sanitiser for author HTML.
 *
 * A published post can be baked ahead of time by an agent (Phase 4) — and that HTML is served to
 * every anonymous reader of `/p/:slug`. It is therefore treated as *untrusted input from a
 * logged-in person*: an allowlist of elements and attributes, no inline event handlers, no
 * `javascript:`/`data:` (except images), no `<script>`, `<style>`, `<iframe>`, `<object>`,
 * `<form>` or `<meta>`.
 *
 * Why not DOMPurify: the Worker has no DOM, and pulling a 294 KB library into the server bundle
 * for one write path is the kind of weight Batch 8 spent its time removing. A token walk over the
 * markup is small enough to read, which matters more for a security boundary.
 *
 * What it deliberately does *not* do: rewrite Markdown, balance a broken document or pretty-print.
 * It removes what is dangerous and keeps the rest byte-for-byte, so a baked page looks exactly
 * like the one the author previewed.
 */

/** Elements a post may contain. Anything else loses its tag and keeps its text. */
const ALLOWED_TAGS = new Set([
  "a", "abbr", "article", "aside", "b", "blockquote", "br", "caption", "cite", "code", "col",
  "colgroup", "dd", "del", "details", "div", "dl", "dt", "em", "figcaption", "figure", "h1", "h2",
  "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd", "li", "main", "mark", "ol", "p", "pre",
  "q", "s", "samp", "section", "small", "span", "strong", "sub", "summary", "sup", "table", "tbody",
  "td", "tfoot", "th", "thead", "tr", "u", "ul", "var",
]);

/** Attributes that carry no behaviour and are useful for a post. */
const ALLOWED_ATTRS = new Set([
  "href", "src", "alt", "title", "class", "id", "lang", "dir", "colspan", "rowspan", "start",
  "datetime", "cite", "width", "height", "loading", "decoding", "target", "rel", "scope",
]);

/** Elements removed with their content: keeping their text would be misleading or unsafe. */
const DROP_WITH_CONTENT = ["script", "style", "template", "noscript", "iframe", "object", "embed", "svg", "math", "form"];

/** A URL an author may link to or load: http(s), mailto, a fragment, or an inline image. */
export function isSafeUrl(raw: string, opts: { allowData?: boolean } = {}): boolean {
  const value = raw.trim();
  if (!value) return false;
  // A control character can hide a scheme (`java\nscript:`); browsers strip them, so do we.
  const normalised = value.replace(/[\u0000-\u001f\u007f]/g, "");
  if (normalised.startsWith("#") || normalised.startsWith("/") || normalised.startsWith("./") || normalised.startsWith("../")) {
    return true;
  }
  const lower = normalised.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://") || lower.startsWith("mailto:") || lower.startsWith("tel:")) {
    return true;
  }
  if (opts.allowData && /^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(normalised)) {
    return true;
  }
  return false;
}

export interface SanitizeResult {
  html: string;
  /** How many tags or attributes were removed — reported to the author, never silently dropped. */
  removed: number;
}

/**
 * Sanitise one block of author HTML.
 *
 * `removed` counts what was taken out so the route can answer `sanitized: N` and the author knows
 * their bake was not stored verbatim.
 */
export function sanitizeAuthorHtml(input: string): SanitizeResult {
  let removed = 0;
  let html = String(input ?? "");

  // 1. Whole elements that must not survive, content included. The non-greedy body stops at the
  //    first close tag; a nested pair is cleaned by the loop below on the next pass.
  for (const tag of DROP_WITH_CONTENT) {
    const paired = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi");
    const selfClosing = new RegExp(`<${tag}\\b[^>]*\\/>`, "gi");
    html = html.replace(paired, () => {
      removed += 1;
      return "";
    });
    html = html.replace(selfClosing, () => {
      removed += 1;
      return "";
    });
  }
  // A stray opening tag whose close was stripped above.
  for (const tag of DROP_WITH_CONTENT) {
    const stray = new RegExp(`<\\/?${tag}\\b[^>]*>`, "gi");
    html = html.replace(stray, () => {
      removed += 1;
      return "";
    });
  }

  // 2. Comments go: an unterminated one can swallow the rest of the page.
  html = html.replace(/<!--[\s\S]*?-->/g, () => {
    removed += 1;
    return "";
  });

  // 3. Every remaining tag is checked: allowed name, allowed attributes, safe URLs.
  html = html.replace(/<\/?([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g, (match, rawName: string, rawAttrs: string) => {
    const name = rawName.toLowerCase();
    const closing = match.startsWith("</");
    if (!ALLOWED_TAGS.has(name)) {
      removed += 1;
      return "";
    }
    if (closing) return `</${name}>`;

    const attrs: string[] = [];
    const attrPattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
    let attr: RegExpExecArray | null;
    while ((attr = attrPattern.exec(rawAttrs)) !== null) {
      const attrName = attr[1].toLowerCase();
      const rawValue = attr[2] ?? "";
      if (!ALLOWED_ATTRS.has(attrName)) {
        // `on*` handlers, `srcdoc`, `style`, `formaction` — anything not listed.
        removed += 1;
        continue;
      }
      const value = rawValue.replace(/^["']|["']$/g, "");
      if ((attrName === "href" || attrName === "src" || attrName === "cite") && !isSafeUrl(value, { allowData: attrName === "src" })) {
        removed += 1;
        continue;
      }
      if (attrName === "target") {
        attrs.push('target="_blank"');
        continue;
      }
      // The value is re-quoted, so a quote inside it cannot break out of the attribute.
      attrs.push(`${attrName}="${value.replace(/"/g, "&quot;")}"`);
    }
    if (name === "a") {
      // Every outbound link is `noopener noreferrer` whatever the author asked for.
      const kept = attrs.filter((entry) => !entry.startsWith("rel="));
      kept.push('rel="noopener noreferrer"');
      return `<a ${kept.join(" ")}>`;
    }
    return attrs.length > 0 ? `<${name} ${attrs.join(" ")}>` : `<${name}>`;
  });

  return { html, removed };
}

/** Does this look like a complete HTML document (as opposed to a fragment)? */
export function isFullHtmlDocument(html: string): boolean {
  return /<html[\s>]/i.test(html) || /<!doctype\s+html/i.test(html);
}

/**
 * Wrap an author fragment in the post's own document shape.
 *
 * A baked page is stored as the *inner article HTML*, not a whole document: the server still owns
 * the `<head>` (SEO, canonical, AdSense) and the page's chrome, so a re-publish does not lose them.
 */
export function extractArticleHtml(html: string): string {
  const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  if (body) return body[1].trim();
  return String(html ?? "").trim();
}
