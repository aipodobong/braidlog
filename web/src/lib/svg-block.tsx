/**
 * A ` ```svg ` block drawn as a picture — safely, and with no server in the middle.
 *
 * A note is untrusted markup: it can be written by another agent, pasted from a model, or
 * imported from an old vault. The SVG profile of DOMPurify (already a dependency for the HTML
 * draft preview) removes scripts, event handlers and embedded HTML, and `hardenSvgMarkup` then
 * drops every reference that would leave the document: only `#id` fragments survive, so a
 * `<use>`, an `<image>` or a `url()` in CSS can never fetch a third-party host or phone home.
 *
 * The result is inserted into a Shadow DOM host, the way llama.cpp's web UI isolates model
 * output: the note's own CSS cannot restyle the diagram, the diagram's CSS cannot restyle the
 * note, and both still inherit the page's colour custom properties (`--text`, `--surface-2`).
 * `dangerouslySetInnerHTML` is deliberately not used — those nodes must stay outside React's tree.
 */
import { useEffect, useMemo, useRef } from "react";
import DOMPurify from "dompurify";

/** A pasted infographic is a few KB; anything past this is an attachment, not a diagram. */
export const MAX_SVG_CHARS = 256_000;

/** Attributes whose value is a link: only a same-document `#id` may stay. */
const LINK_ATTRS = ["href", "xlink:href", "src", "action", "formaction", "poster", "data"];
/**
 * Attributes that take a paint server or a filter: a plain colour (`red`, `#fff`) stays, and
 * `url(#gradient)` stays, but any `url()` that points at another document is dropped.
 */
const PAINT_ATTRS = [
  "fill",
  "stroke",
  "filter",
  "clip-path",
  "mask",
  "marker-start",
  "marker-mid",
  "marker-end",
  "cursor",
];

/**
 * Decode CSS escapes the way a browser does before the rules below run: `\75rl(` is `url(`.
 *
 * A backslash that is merely dropped leaves `75rl(` (inert, but still a URL in the text); decoding
 * turns it back into the keyword the parser would act on, so the `url()` rule can catch it.
 */
function decodeCssEscapes(text: string): string {
  return text
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/\\(.)/g, "$1");
}

/**
 * CSS that can reach the network: `@import`, `image-set()`, and any `url()` that is not a
 * same-document `#id`.
 *
 * Three bypasses are closed here. A CSS comment splits a keyword (`@im/**!/port`, `ur/**!/l(`),
 * a backslash escape spells one without its letters (`\75rl(` is `url(`), and `image-set()`
 * fetches a quoted URL that never mentions `url()` at all. Comments are removed and escapes are
 * decoded first, so what the rules see is the CSS the browser would resolve; `url()` is scrubbed
 * before `image-set()` so an `image-set(url(...))` leaves no partial argument behind.
 */
function scrubCss(text: string): string {
  const flat = decodeCssEscapes(text.replace(/\/\*[\s\S]*?\*\//g, ""));
  return flat
    .replace(/url\s*\(\s*(['"]?)\s*(?!#)[^)]*\)/gi, "none")
    .replace(/[-a-z0-9_]*image-set\s*\([^)]*\)/gi, "none")
    .replace(/@import[^;]*;?/gi, "");
}

/** True when a `fill`/`stroke`/`filter` style value still names another document. */
function hasForeignReference(value: string): boolean {
  const flat = decodeCssEscapes(value.replace(/\/\*[\s\S]*?\*\//g, ""));
  return /url\s*\(\s*(['"]?)\s*(?!#)/i.test(flat) || /image-set\s*\(/i.test(flat);
}

/**
 * Strip every external reference from sanitised SVG markup.
 *
 * DOMPurify already refuses `javascript:` URLs; this is the stricter rule this product needs:
 * rendering a note must not tell any other host that the note was opened. Without a DOM there is
 * nothing to inspect, so the markup is refused (fail-closed) instead of passed through unread.
 */
export function hardenSvgMarkup(clean: string): string {
  if (!clean.trim()) return "";
  if (typeof document === "undefined") return "";
  const template = document.createElement("template");
  template.innerHTML = clean;
  const root = template.content;
  const svg = root.querySelector("svg");
  if (!svg) return "";
  root.querySelectorAll("*").forEach((node) => {
    const element = node as Element;
    for (const name of LINK_ATTRS) {
      const value = element.getAttribute(name);
      if (value !== null && !value.trim().startsWith("#")) element.removeAttribute(name);
    }
    for (const name of PAINT_ATTRS) {
      const value = element.getAttribute(name);
      if (value === null) continue;
      if (hasForeignReference(value)) element.setAttribute(name, "none");
    }
    const style = element.getAttribute("style");
    if (style && /url\s*\(|@import|image-set|\\|\/\*/i.test(style)) {
      element.setAttribute("style", scrubCss(style));
    }
  });
  root.querySelectorAll("style").forEach((element) => {
    element.textContent = scrubCss(element.textContent ?? "");
  });
  return svg.outerHTML;
}

/** DOMPurify's SVG profile + the no-network rule. */
export function sanitizeSvgMarkup(markup: string): string {
  const source = markup.trim();
  if (!source || source.length > MAX_SVG_CHARS) return "";
  let clean: string;
  try {
    clean = DOMPurify.sanitize(source, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: [
        "script",
        "foreignObject",
        "iframe",
        "object",
        "embed",
        "audio",
        "video",
        "canvas",
        "form",
        "input",
        "button",
        "textarea",
      ],
      FORBID_ATTR: ["srcdoc"],
      KEEP_CONTENT: false,
    });
  } catch {
    return "";
  }
  return hardenSvgMarkup(clean);
}

const SHADOW_CSS = `
:host { display: block; }
.diagram {
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 4px;
  color: var(--text, inherit);
}
/* Both limits, and no upscaling: a 320x120 hand-written svg keeps its own size, and a tall
   D2 board shrinks to the card instead of growing a second scrollbar that clips its top. */
.diagram > svg {
  display: block;
  max-width: 100%;
  max-height: min(68vh, 520px);
  width: auto;
  height: auto;
}
.diagram text { font-family: inherit; }
`;

/** Sanitised SVG in its own shadow root. Shared by the ```svg and ```d2 renderers. */
export function ShadowSvg({ markup, label }: { markup: string; label: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = SHADOW_CSS;
    const canvas = document.createElement("div");
    canvas.className = "diagram";
    // Hardened here as well as in `SvgBlock`, so a caller that builds the markup itself (the D2
    // renderer does) goes through the same no-network rule instead of trusting its own pass.
    canvas.innerHTML = hardenSvgMarkup(markup);
    root.replaceChildren(style, canvas);
  }, [markup]);
  return (
    <div
      ref={hostRef}
      role="img"
      aria-label={label}
      className="my-1 overflow-hidden rounded-lg border p-1.5"
      style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)" }}
    />
  );
}

export function SvgBlock({
  markup,
  label,
  errorLabel,
}: {
  markup: string;
  label?: string;
  errorLabel?: string;
}) {
  const clean = useMemo(() => sanitizeSvgMarkup(markup), [markup]);
  if (!clean) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-xs" style={{ color: "var(--muted)" }}>
          {errorLabel ?? "SVG diagram could not be rendered"}
        </span>
        <pre
          className="stitch-font-mono max-h-80 overflow-auto rounded-lg border p-3 text-[12px] leading-relaxed"
          style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)" }}
        >
          <code>{markup}</code>
        </pre>
      </div>
    );
  }
  return <ShadowSvg markup={clean} label={label ?? "SVG diagram"} />;
}

export default SvgBlock;
