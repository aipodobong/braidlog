/**
 * GFM autolink literals: a bare `http(s)://…` written in prose becomes a clickable link without
 * the writer having to wrap it in `[text](url)`.
 *
 * Both markdown renderers share these rules — the React `MarkdownView` (note body, share page,
 * comments, editor preview) and the SSR `markdownToHtml` (`/p/:slug`, `/blog/:slug`, RSS) — so a
 * URL links the same way everywhere.
 *
 * The character set is RFC 3986's ASCII URL characters only. That keeps a Korean particle glued
 * to the end of a link (`…/item를`) out of the href, and quotes/angle brackets never enter a URL,
 * so a link target can never carry HTML of its own.
 */
export const AUTOLINK_URL_SOURCE = String.raw`[Hh][Tt][Tt][Pp][Ss]?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&()*+,;=%]+`;

/**
 * Trim what follows a URL in ordinary prose — sentence punctuation, a closing parenthesis the URL
 * did not open, and the `;` of an HTML entity — and return the part that is really the link.
 * Returns an empty string when nothing link-shaped is left (`https://.`).
 */
export function trimAutolinkUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const before = url;
    // GFM drops trailing punctuation from the link: `see https://a.example/x.` links `…/x`.
    url = url.replace(/[?!.,:;*_~]+$/, "");
    // A closing parenthesis belongs to the URL only when the URL opened it: `Foo_(bar)` keeps
    // its `)`, while the `)` in `(https://a.example/x)` is the sentence's.
    // S-12 (2026-12-29): count once and cut the excess run in one slice — re-scanning the whole
    // string for every removed `)` was quadratic on a long trailing run.
    if (url.endsWith(")")) {
      let open = 0;
      let close = 0;
      for (let i = 0; i < url.length; i++) {
        const ch = url[i];
        if (ch === "(") open += 1;
        else if (ch === ")") close += 1;
      }
      const excess = close - open;
      if (excess > 0) {
        let end = url.length;
        let cut = 0;
        while (cut < excess && end > 0 && url[end - 1] === ")") {
          end -= 1;
          cut += 1;
        }
        if (cut > 0) url = url.slice(0, end);
      }
    }
    if (url === before) break;
  }
  return /^[Hh][Tt][Tt][Pp][Ss]?:\/\/.+/.test(url) ? url : "";
}

const SKIP_TAGS = new Set(["a", "code", "pre", "script", "style", "svg", "textarea"]);

/**
 * Autolink text nodes of an HTML fragment, leaving tags alone.
 *
 * Text inside an existing `<a>` (a markdown `[label](url)` link's label or href), inline `<code>`
 * or a fenced `<pre>` is never touched, so code samples stay literal and a markdown link is not
 * wrapped twice. The fragment is expected to be HTML-escaped already, as both SSR callers keep
 * it; the URL set excludes quotes and angle brackets, so the generated anchor adds no new markup
 * surface.
 */
export function autolinkHtmlText(html: string): string {
  const tokens = html.split(/(<[^>]*>)/g);
  const skip: string[] = [];
  const urlRe = new RegExp(AUTOLINK_URL_SOURCE, "g");
  let out = "";
  for (const token of tokens) {
    if (!token) continue;
    if (token.startsWith("<") && token.endsWith(">")) {
      const tag = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)/.exec(token);
      if (tag) {
        const name = tag[2].toLowerCase();
        if (SKIP_TAGS.has(name)) {
          if (tag[1] === "/") {
            const at = skip.lastIndexOf(name);
            if (at >= 0) skip.length = at;
          } else if (!/\/>$/.test(token)) {
            skip.push(name);
          }
        }
      }
      out += token;
      continue;
    }
    if (skip.length > 0) {
      out += token;
      continue;
    }
    out += token.replace(urlRe, (raw) => {
      const url = trimAutolinkUrl(raw);
      if (!url) return raw;
      const tail = raw.slice(url.length);
      return `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>${tail}`;
    });
  }
  return out;
}
