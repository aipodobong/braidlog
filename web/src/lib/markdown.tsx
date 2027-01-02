import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { isTableDelimiterRow, parseInlineLink, splitTableRow } from "./markdown-inline";
import { isSafeUrl as isSafeMarkdownUrl } from "./safe-url";
import { AUTOLINK_URL_SOURCE, trimAutolinkUrl } from "../../../src/lib/autolink.js";
import { proxiedImageSrc } from "./image-src";
import { isPreviewableDocument } from "./doc-kinds";
import { looksLikeHtml } from "./html-sandbox-core";
import { ResizableTable } from "../components/ResizableTable";
import type { TableAlign } from "./table-layout";

// Heavy renderers (Mermaid, D2, DOMPurify for SVG/HTML) are lazy-loaded so the initial feed
// bundle stays small and only loads them when a note actually renders such a block.
const MermaidBlock = lazy(() => import("./mermaid").then((m) => ({ default: m.MermaidBlock })));
const SvgBlock = lazy(() => import("./svg-block").then((m) => ({ default: m.SvgBlock })));
const D2Block = lazy(() => import("./d2-block").then((m) => ({ default: m.D2Block })));
const HtmlSandbox = lazy(() => import("./html-sandbox").then((m) => ({ default: m.HtmlSandbox })));

type Block =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[]; tasks: Array<number | null> }
  | { type: "quote"; text: string }
  | { type: "code"; lang: string; code: string }
  | { type: "table"; header: string[]; rows: string[][]; align: TableAlign[] }
  | { type: "image"; alt: string; src: string }
  | { type: "hr" }
  | { type: "spacer" };

/** FNV-1a over a body: the id a table's remembered shape uses when the caller has no note id. */
function hashContent(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** Group lines into block-level elements (fences, tables, lists, headings). */
function parseBlocks(content: string): Block[] {
  const lines = content.split(/\r?\n/);
  const blocks: Block[] = [];
  let taskCount = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) {
      if (blocks[blocks.length - 1]?.type !== "spacer") blocks.push({ type: "spacer" });
      i++;
      continue;
    }

    const fence = /^(```|~~~)\s*([\w-]*)/.exec(line);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^(```|~~~)/.test(lines[i].trim())) {
        code.push(lines[i]);
        i++;
      }
      i++; // closing fence
      blocks.push({ type: "code", lang: fence[2] ?? "", code: code.join("\n") });
      continue;
    }

    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2].trim() });
      i++;
      continue;
    }

    if (/^\|.*\|$/.test(line) && i + 1 < lines.length && isTableDelimiterRow(splitTableRow(lines[i + 1].trim()))) {
      const header = splitTableRow(line);
      // The delimiter row is the only place markdown records alignment (`:---:` / `---:`); read
      // it here so the table can honour it and skip its own guessing for that column.
      const align: TableAlign[] = splitTableRow(lines[i + 1].trim()).map((cell) => {
        const left = cell.startsWith(":");
        const right = cell.endsWith(":");
        if (left && right) return "center";
        if (right) return "right";
        if (left) return "left";
        return "";
      });
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\|.*\|$/.test(lines[i].trim())) {
        rows.push(splitTableRow(lines[i].trim()));
        i++;
      }
      blocks.push({ type: "table", header, rows, align });
      continue;
    }

    if (/^>\s?/.test(line)) {
      const parts: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        parts.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "quote", text: parts.join(" ") });
      continue;
    }

    if (/^([-*+])\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      const ordered = /^\d+\.\s+/.test(line);
      const items: string[] = [];
      const re = ordered ? /^\d+\.\s+/ : /^[-*+]\s+/;
      while (i < lines.length && re.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(re, ""));
        i++;
      }
      // Task items (`- [ ] done?`) are numbered across the whole document so a click can be
      // mapped back to the right source line in the original markdown.
      const tasks = items.map((item) => {
        if (!/^\[[ xX]\]\s+/.test(item)) return null;
        const index = taskCount++;
        return index;
      });
      blocks.push({ type: "list", ordered, items, tasks });
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    const image = /^!\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)\)$/.exec(line);
    if (image) {
      blocks.push({ type: "image", alt: image[1], src: image[2] });
      i++;
      continue;
    }

    blocks.push({ type: "paragraph", text: line });
    i++;
  }
  return blocks;
}

/**
 * M5: only http(s) (and mailto for links) or same-origin relative targets may become live URLs.
 * `javascript:`, `data:`, `vbscript:` and friends render as plain text instead.
 */
function isSafeUrl(raw: string, opts?: { mailto?: boolean }): boolean {
  return isSafeMarkdownUrl(raw, opts);
}

/**
 * A comment's photo is a `data:image/…;base64,…` URI the composer wrote into the text, so the
 * discussion needs one narrow exception to the "no data: URLs" rule: an inline raster image with
 * a real base64 payload, and nothing else (no `data:text/html`, no `svg+xml`). The note body keeps
 * the strict rule; only surfaces that pass `allowInlineDataImages` open this door.
 */
function isInlineDataImage(raw: string): boolean {
  const compact = raw.trim().replace(/[\u0000-\u0020\u007f]/g, "");
  return /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/]+=*$/i.test(compact);
}

function isAllowedImageTarget(raw: string, allowDataImages?: boolean): boolean {
  return isSafeUrl(raw) || (Boolean(allowDataImages) && isInlineDataImage(raw));
}

/**
 * #18: an image written into a note belongs to whoever wrote the note, and a third-party URL
 * would tell that host the visitor's IP and reading time the moment the note opens. Only
 * same-origin images (attachments under `/api/v1/files/`, `/logo.png`, relative paths) load on
 * their own; an external `https://` image renders as a click-to-load placeholder instead.
 */
function isExternalImage(src: string): boolean {
  const compact = src.trim().replace(/[\u0000-\u0020\u007f]/g, "");
  if (compact.startsWith("//") || compact.startsWith("/\\") || compact.startsWith("\\\\")) return true;
  if (!/^https?:\/\//i.test(compact)) return false;
  if (typeof window === "undefined") return true;
  try {
    return new URL(compact, window.location.href).origin !== window.location.origin;
  } catch {
    return true;
  }
}

/** An image that only fetches a third-party host after an explicit click. */
function MarkdownImage({
  src,
  alt,
  onClick,
  className,
  style,
  label,
}: {
  src: string;
  alt: string;
  onClick?: () => void;
  className: string;
  style?: CSSProperties;
  label: string;
}) {
  const [allowed, setAllowed] = useState(() => !isExternalImage(src));
  if (!allowed) {
    return (
      <button
        type="button"
        onClick={() => setAllowed(true)}
        className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-dashed px-2.5 py-1.5 text-left text-xs"
        style={{ borderColor: "var(--border)", color: "var(--muted)", backgroundColor: "var(--surface-2)" }}
        title={src}
      >
        <span aria-hidden="true">🖼</span>
        <span className="min-w-0 truncate">{alt || label}</span>
        <span className="shrink-0 opacity-70">· {label}</span>
      </button>
    );
  }
  // A third-party picture may answer 200 and still be refused to this page by
  // `Cross-Origin-Resource-Policy: same-origin` (muse.ai sends it), which paints a broken image.
  // The same-origin proxy re-serves it, so the click really shows the picture.
  const shown = proxiedImageSrc(src);
  return (
    <img
      src={shown}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onClick={onClick}
      className={className}
      style={style}
    />
  );
}

function renderInline(
  text: string,
  onWikiClick?: (title: string) => void,
  keyPrefix = "i",
  onImageClick?: (src: string, alt: string) => void,
  imageLabel = "Load external image",
  onFileClick?: (url: string, name: string) => void,
  allowDataImages = false,
): ReactNode[] {
  const parts: ReactNode[] = [];
  // Link/image targets may contain balanced parentheses (`.../Foo_(bar)`), so the URL part is
  // matched as one level of nesting instead of `[^)]+`, which stopped at the first `)`.
  // A wikilink target may contain `[`/`]` (titles like `[아이디어] …`, `[리나] …` are the
  // norm here), so the link alternative is lazy and stops at the first `]]` on the line rather
  // than refusing every bracket inside the title.
  // `<br>`, `<br/>` and `<br />` are the one raw HTML tag a table cell may carry: a table is
  // where a writer needs a line break inside a cell, and GFM has no other spelling for it.
  // A bare `http(s)://…` in prose is the last alternative: it only fires on text none of the
  // earlier tokens claimed, so an inline code span, a `[label](url)` link or a wikilink keeps
  // its own handling and the URL inside it is not autolinked a second time.
  const re = new RegExp(
    String.raw`(\[\[[^\n]+?\]\]|!\[[^\]]*\]\(((?:[^()]|\([^()]*\))*)\)|\[[^\]]+\]\(((?:[^()]|\([^()]*\))*)\)|\*\*[^*]+\*\*|` +
      "`[^`]+`" +
      String.raw`|<[Bb][Rr]\s*\/?>|` +
      AUTOLINK_URL_SOURCE +
      ")",
    "g",
  );
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) parts.push(text.slice(last, idx));
    const tok = m[0];
    const k = `${keyPrefix}-${key++}`;
    if (tok.startsWith("[[") && tok.endsWith("]]")) {
      const target = tok.slice(2, -2).trim();
      parts.push(
        <button
          key={k}
          type="button"
          onClick={() => onWikiClick?.(target)}
          className="rounded px-1 font-medium underline decoration-dotted underline-offset-2"
          style={{ color: "var(--accent-soft-text)", backgroundColor: "var(--surface-2)" }}
        >
          [[{target}]]
        </button>,
      );
    } else if (tok.startsWith("![") && tok.endsWith(")")) {
      const link = parseInlineLink(tok);
      const mm = link ? [tok, link.label, link.url] : null;
      if (mm) {
        // Safety first: `isPreviewableDocument` only looks at the extension, so a
        // `javascript:` or protocol-relative URL ending in `.pdf` would otherwise skip the URL
        // check entirely and reach the viewer.
        if (isSafeUrl(mm[2]) && onFileClick && isPreviewableDocument(mm[2])) {
          // `![report](...pdf)` is a document, not an image: open it in the viewer.
          parts.push(
            <button
              key={k}
              type="button"
              onClick={() => onFileClick(mm[2], mm[1] || mm[2])}
              className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-dashed px-2.5 py-1.5 text-left text-xs"
              style={{ borderColor: "var(--border)", color: "var(--accent-soft-text)", backgroundColor: "var(--surface-2)" }}
              title={mm[2]}
            >
              <span aria-hidden="true">📄</span>
              <span className="min-w-0 truncate">{mm[1] || mm[2]}</span>
            </button>,
          );
        } else if (isAllowedImageTarget(mm[2], allowDataImages)) {
          parts.push(
            <MarkdownImage
              key={k}
              src={mm[2]}
              alt={mm[1]}
              label={imageLabel}
              onClick={() => onImageClick?.(mm[2], mm[1])}
              className={`my-1 inline-block max-h-64 max-w-full rounded-lg border ${onImageClick ? "cursor-zoom-in" : ""}`}
              style={{ borderColor: "var(--border)" }}
            />,
          );
        } else {
          // Unsafe image target: show what was written, without fetching or executing it.
          parts.push(
            <span key={k} className="text-xs" style={{ color: "var(--muted)" }}>
              {mm[1] || mm[2]}
            </span>,
          );
        }
      }
    } else if (tok.startsWith("[") && tok.endsWith(")")) {
      const link = parseInlineLink(tok);
      const mm = link && !link.image ? [tok, link.label, link.url] : null;
      if (mm) {
        if (isSafeUrl(mm[2], { mailto: true })) {
          // C1: a link to an office/PDF attachment opens the in-browser viewer instead of
          // downloading the file; everything else stays an ordinary link.
          if (onFileClick && isPreviewableDocument(mm[2])) {
            parts.push(
              <button
                key={k}
                type="button"
                onClick={() => onFileClick(mm[2], mm[1] || mm[2])}
                className="inline-flex max-w-full items-center gap-1 rounded px-1 font-medium underline underline-offset-2"
                style={{ color: "var(--accent-soft-text)" }}
                title={mm[2]}
              >
                <span aria-hidden="true">📄</span>
                <span className="min-w-0 truncate">{mm[1]}</span>
              </button>,
            );
          } else {
            parts.push(
              <a
                key={k}
                href={mm[2]}
                target="_blank"
                rel="noreferrer noopener"
                className="font-medium underline underline-offset-2"
                style={{ color: "var(--accent-soft-text)" }}
              >
                {mm[1]}
              </a>,
            );
          }
        } else {
          parts.push(
            <span key={k} className="underline decoration-dotted underline-offset-2" style={{ color: "var(--muted)" }}>
              {mm[1]}
            </span>,
          );
        }
      }
    } else if (/^[Hh][Tt][Tt][Pp][Ss]?:\/\//.test(tok)) {
      // GFM autolink literal: the URL is the link text, and whatever prose followed it (a
      // sentence period, a closing parenthesis, a Korean particle) stays outside the anchor.
      const url = trimAutolinkUrl(tok);
      if (url && isSafeUrl(url)) {
        parts.push(
          <a
            key={k}
            href={url}
            target="_blank"
            rel="noreferrer noopener"
            className="font-medium underline underline-offset-2"
            style={{ color: "var(--accent-soft-text)" }}
          >
            {url}
          </a>,
        );
        const tail = tok.slice(url.length);
        if (tail) parts.push(tail);
      } else {
        parts.push(tok);
      }
    } else if (/^<[Bb][Rr]\s*\/?>$/.test(tok)) {
      parts.push(<br key={k} />);
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      parts.push(<strong key={k}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("`") && tok.endsWith("`")) {
      parts.push(
        <code
          key={k}
          className="rounded px-1 py-0.5 text-[12px]"
          style={{ backgroundColor: "var(--surface-2)" }}
        >
          {tok.slice(1, -1)}
        </code>,
      );
    }
    last = idx + tok.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function copyWithExecCommand(text: string): boolean {
  try {
    if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/** Clipboard API first; the legacy selection copy is the fallback for a plain-HTTP page. */
async function writeClipboardText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied or an insecure context: try the selection-based copy.
  }
  return copyWithExecCommand(text);
}

/** A fenced code block with a one-press copy button in its top-right corner. */
function CodeBlock({
  code,
  lang,
  copyLabel,
  copiedLabel,
  failedLabel,
}: {
  code: string;
  lang: string;
  copyLabel: string;
  copiedLabel: string;
  failedLabel: string;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  const copy = async () => {
    const ok = await writeClipboardText(code);
    setStatus(ok ? "copied" : "failed");
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setStatus("idle"), 1600);
  };
  const label = status === "copied" ? copiedLabel : status === "failed" ? failedLabel : copyLabel;
  return (
    <div className="relative my-1" data-sn2="code-block">
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={label}
        aria-live="polite"
        className="stitch-btn absolute right-1.5 top-1.5 z-10 h-11 gap-1 px-2 text-[11px]"
        style={{ backgroundColor: "var(--surface)", color: "var(--text)", border: "1px solid var(--border)" }}
      >
        {status === "copied" ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
        {label}
      </button>
      <pre
        role="region"
        aria-label={lang || "Code"}
        tabIndex={0}
        className="stitch-font-mono overflow-x-auto rounded-lg border p-3 pr-20 min-h-14 text-[12px] leading-relaxed"
        style={{ backgroundColor: "var(--surface-2)", borderColor: "var(--border)" }}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownView({
  content,
  onWikiClick,
  onToggleTask,
  onImageClick,
  onFileClick,
  taskLabel,
  externalImageLabel,
  mermaidErrorLabel,
  svgErrorLabel,
  d2ErrorLabel,
  d2LoadingLabel,
  htmlLabels,
  codeLabels,
  allowInlineDataImages,
  compact,
  tableLabel,
  tableColumnResizeLabel,
  tableRowResizeLabel,
  tableScope,
}: {
  content: string;
  onWikiClick?: (title: string) => void;
  /** Clicking a `- [ ]` / `- [x]` checkbox reports its ordinal among task items. */
  onToggleTask?: (taskIndex: number) => void;
  /** Clicking an image opens the lightbox. */
  onImageClick?: (src: string, alt: string) => void;
  /** Clicking a document link opens the in-browser file viewer (C1). */
  onFileClick?: (url: string, name: string) => void;
  /** Localised accessible name for a checklist toggle. */
  taskLabel?: string;
  /** Localised call to action on a third-party image that has not been loaded yet. */
  externalImageLabel?: string;
  /** Localised fallback when a ```mermaid block cannot be rendered. */
  mermaidErrorLabel?: string;
  /** Localised fallback when a ```svg block cannot be drawn. */
  svgErrorLabel?: string;
  /** Localised fallback when a ```d2 block cannot be drawn. */
  d2ErrorLabel?: string;
  /** Localised note while the D2 engine chunk loads and lays the diagram out. */
  d2LoadingLabel?: string;
  /** Labels for the HTML draft preview (`Copy HTML`, `Preview`, …). */
  htmlLabels?: { label: string; copy: string; copied: string; preview: string; source: string };
  /** Labels for the copy button on every fenced code block. */
  codeLabels?: { copy: string; copied: string; failed?: string };
  /** Comments keep their photos inline as `data:` URIs; the note body never does. */
  allowInlineDataImages?: boolean;
  /** A discussion card reads at 13px with tighter blocks than a note body. */
  compact?: boolean;
  /** Localised accessible name for a table that scrolls inside its own box. */
  tableLabel?: string;
  /** Localised accessible name for a column drag handle; `{n}` becomes the column number. */
  tableColumnResizeLabel?: string;
  /** Localised accessible name for a row drag handle; `{n}` becomes the row number. */
  tableRowResizeLabel?: string;
  /**
   * What a resized table is remembered by, per table: the note's id where the caller has one. A
   * share page or a composer preview passes none and gets the body's own hash, so the same note
   * keeps its shape even before it is saved.
   */
  tableScope?: string;
}) {
  const blocks = parseBlocks(content);
  const scope = useMemo(() => tableScope ?? `h${hashContent(content)}`, [content, tableScope]);
  const imageLabel = externalImageLabel ?? "Load external image";
  // Every inline run gets the same label, so a paragraph image is gated the same way as a list one.
  const ri = (text: string, key: string) =>
    renderInline(text, onWikiClick, key, onImageClick, imageLabel, onFileClick, Boolean(allowInlineDataImages));
  return (
    <div
      className={
        compact
          ? "flex flex-col gap-1 break-words text-[13px] leading-relaxed"
          : "flex flex-col gap-1.5 break-words text-sm leading-relaxed"
      }
    >
      {blocks.map((block, i) => {
        switch (block.type) {
          case "heading": {
            const inline = ri(block.text, `h${i}`);
            if (block.level === 1) {
              return (
                <h1 key={i} className="mt-1 text-xl font-bold">
                  {inline}
                </h1>
              );
            }
            if (block.level === 2) {
              return (
                <h2 key={i} className="mt-3 text-lg font-bold">
                  {inline}
                </h2>
              );
            }
            if (block.level === 3) {
              return (
                <h3 key={i} className="mt-2 text-base font-semibold">
                  {inline}
                </h3>
              );
            }
            return (
              <h4 key={i} className="mt-2 text-sm font-semibold">
                {inline}
              </h4>
            );
          }
          case "paragraph":
            return <p key={i}>{ri(block.text, `p${i}`)}</p>;
          case "list":
            return block.ordered ? (
              <ol key={i} className="ml-5 flex list-decimal flex-col gap-1">
                {block.items.map((item, j) => (
                  <li key={j}>{ri(item, `o${i}-${j}`)}</li>
                ))}
              </ol>
            ) : (
              <ul key={i} className="ml-1 flex flex-col gap-1">
                {block.items.map((item, j) => {
                  const task = block.tasks[j];
                  const taskMatch = /^\[([ xX])\]\s+([\s\S]*)$/.exec(item);
                  if (taskMatch && task !== null) {
                    const done = taskMatch[1].trim().length > 0;
                    return (
                      <li key={j} className="flex items-center gap-2">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={done}
                          aria-label={taskLabel ?? "Toggle checklist item"}
                          disabled={!onToggleTask}
                          onClick={() => onToggleTask?.(task)}
                          className={`flex size-11 shrink-0 items-center justify-center ${onToggleTask ? "cursor-pointer" : "cursor-default"}`}
                        >
                          <span className="grid size-4 place-items-center rounded border" style={{
                            borderColor: done ? "var(--accent)" : "var(--border)",
                            backgroundColor: done ? "var(--accent)" : "transparent",
                            color: "var(--bg)",
                          }}>
                            {done && <span className="text-[12px] font-bold leading-none">✓</span>}
                          </span>
                        </button>
                        <span
                          className={`min-w-0 ${done ? "line-through opacity-60" : ""}`}
                        >
                          {ri(taskMatch[2], `u${i}-${j}`)}
                        </span>
                      </li>
                    );
                  }
                  return (
                    <li key={j} className="flex gap-2">
                      <span style={{ color: "var(--accent-soft-text)" }}>•</span>
                      <span className="min-w-0">{ri(item, `u${i}-${j}`)}</span>
                    </li>
                  );
                })}
              </ul>
            );
          case "quote":
            return (
              <blockquote
                key={i}
                className="border-l-2 pl-3 text-[13px] italic"
                style={{ borderColor: "var(--accent)", color: "var(--muted)" }}
              >
                {ri(block.text, `q${i}`)}
              </blockquote>
            );
          case "code": {
            const lang = block.lang.toLowerCase();
            if (lang === "mermaid") {
              return (
                <Suspense key={i} fallback={<div className="my-1 h-24 animate-pulse rounded-lg" style={{ backgroundColor: "var(--surface-2)" }} />}>
                  <MermaidBlock
                    code={block.code}
                    errorLabel={mermaidErrorLabel}
                  />
                </Suspense>
              );
            }
            // A ```svg block is a picture, not source to scroll: sanitised with DOMPurify's SVG
            // profile and drawn inside a shadow root, with every external reference removed.
            if (lang === "svg") {
              return (
                <Suspense key={i} fallback={<div className="my-1 h-24 animate-pulse rounded-lg" style={{ backgroundColor: "var(--surface-2)" }} />}>
                  <SvgBlock markup={block.code} errorLabel={svgErrorLabel} />
                </Suspense>
              );
            }
            // ```d2 draws a flowchart with D2's browser WASM, lazy-loaded on the first such
            // block: `d2-elk` picks the ELK layout, `d2-sketch` the hand-drawn style.
            if (lang === "d2" || lang === "d2-elk" || lang === "d2-sketch") {
              return (
                <Suspense key={i} fallback={<div className="my-1 h-24 animate-pulse rounded-lg" style={{ backgroundColor: "var(--surface-2)" }} />}>
                  <D2Block
                    code={block.code}
                    errorLabel={d2ErrorLabel}
                    loadingLabel={d2LoadingLabel}
                    layout={lang === "d2-elk" ? "elk" : "dagre"}
                    sketch={lang === "d2-sketch"}
                  />
                </Suspense>
              );
            }
            // A ```html block is a draft to look at, not source to scroll: render it in the
            // sandboxed frame with a one-press "Copy HTML" for a blog editor.
            if (looksLikeHtml(block.lang)) {
              return (
                <Suspense key={i} fallback={<div className="my-1 h-24 animate-pulse rounded-lg" style={{ backgroundColor: "var(--surface-2)" }} />}>
                  <HtmlSandbox
                    html={block.code}
                    label={htmlLabels?.label ?? "HTML"}
                    copyLabel={htmlLabels?.copy ?? "Copy HTML"}
                    copiedLabel={htmlLabels?.copied ?? "Copied"}
                    previewLabel={htmlLabels?.preview ?? "Preview"}
                    sourceLabel={htmlLabels?.source ?? "HTML"}
                  />
                </Suspense>
              );
            }
            return (
              <CodeBlock
                key={i}
                code={block.code}
                lang={block.lang}
                copyLabel={codeLabels?.copy ?? "Copy"}
                copiedLabel={codeLabels?.copied ?? "Copied"}
                failedLabel={codeLabels?.failed ?? "Copy failed"}
              />
            );
          }
          case "table":
            // A table scrolls sideways, never up and down (2026-12-18). Batch 9-D had capped the
            // wrapper at 70vh with its own vertical scrollbar so a long header could stick while
            // the reader scrolled rows inside the box — but two scrollbars on one page is a trap:
            // a thumb inside a thumb, and the page stops moving when the pointer is over the table
            // (the auction sheet is what reported it). The table is as tall as it is; the page
            // scrolls it. Sideways still needs its own box because a wide table must not widen the
            // column it sits in; `.table-scroll` (themes.css) keeps the bar 4px and the vertical
            // axis off — a table shows no vertical scrollbar, ever (2026-12-18).
            //
            // Its shape is the reader's (batch 10-D): `ResizableTable` draws the same cells and adds
            // a drag handle on every column and row boundary, remembered per note and per table.
            // That file holds the why; this switch only hands it the cells it already renders.
            return (
              <ResizableTable
                key={`${i}-${block.header.length}`}
                header={block.header}
                rows={block.rows}
                scope={scope}
                index={i}
                renderCell={(cell, cellKey) => ri(cell, cellKey)}
                tableLabel={tableLabel ?? "Table"}
                columnResizeLabel={tableColumnResizeLabel ?? "Resize column {n} (drag, or ← →; double-click resets)"}
                rowResizeLabel={tableRowResizeLabel ?? "Resize row {n} (drag, or ↑ ↓; double-click resets)"}
                align={block.align}
              />
            );
          case "image":
            return isAllowedImageTarget(block.src, allowInlineDataImages) ? (
              <MarkdownImage
                key={i}
                src={block.src}
                alt={block.alt}
                label={imageLabel}
                onClick={() => onImageClick?.(block.src, block.alt)}
                className={`max-h-[420px] max-w-full self-start rounded-lg border ${onImageClick ? "cursor-zoom-in" : ""}`}
                style={{ borderColor: "var(--border)" }}
              />
            ) : (
              <p key={i} className="text-xs" style={{ color: "var(--muted)" }}>
                {block.alt || block.src}
              </p>
            );
          case "hr":
            return <hr key={i} className="my-2" style={{ borderColor: "var(--border)" }} />;
          default:
            return <div key={i} className="h-1" />;
        }
      })}
    </div>
  );
}
