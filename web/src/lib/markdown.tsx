import type { ReactNode } from "react";

function renderInline(
  text: string,
  onWikiClick?: (title: string) => void,
): ReactNode[] {
  const parts: ReactNode[] = [];
  const re = /(\[\[[^\]]+\]\]|\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) parts.push(text.slice(last, idx));
    const tok = m[0];
    if (tok.startsWith("[[") && tok.endsWith("]]")) {
      const target = tok.slice(2, -2).trim();
      parts.push(
        <button
          key={key++}
          type="button"
          onClick={() => onWikiClick?.(target)}
          className="rounded px-1 font-medium underline decoration-dotted"
          style={{ color: "var(--accent)", backgroundColor: "var(--surface-2)" }}
        >
          [[{target}]]
        </button>,
      );
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      parts.push(<strong key={key++}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("`") && tok.endsWith("`")) {
      parts.push(
        <code
          key={key++}
          className="rounded px-1 py-0.5 text-xs"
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

export function MarkdownView({
  content,
  onWikiClick,
}: {
  content: string;
  onWikiClick?: (title: string) => void;
}) {
  const lines = content.split(/\r?\n/);
  return (
    <div className="flex flex-col gap-2 text-sm leading-relaxed break-words">
      {lines.map((raw, i) => {
        const line = raw.trimEnd();
        if (!line.trim()) return <div key={i} className="h-1" />;
        if (line.startsWith("### ")) {
          return (
            <h3 key={i} className="mt-2 text-base font-semibold">
              {renderInline(line.slice(4), onWikiClick)}
            </h3>
          );
        }
        if (line.startsWith("## ")) {
          return (
            <h2 key={i} className="mt-3 text-lg font-bold">
              {renderInline(line.slice(3), onWikiClick)}
            </h2>
          );
        }
        if (line.startsWith("# ")) {
          return (
            <h1 key={i} className="text-xl font-bold">
              {renderInline(line.slice(2), onWikiClick)}
            </h1>
          );
        }
        if (line.startsWith("> ")) {
          return (
            <blockquote
              key={i}
              className="border-l-2 pl-3 text-xs italic"
              style={{ borderColor: "var(--accent)", color: "var(--muted)" }}
            >
              {renderInline(line.slice(2), onWikiClick)}
            </blockquote>
          );
        }
        if (line.startsWith("- ") || line.startsWith("* ")) {
          return (
            <div key={i} className="flex gap-2 pl-2">
              <span>•</span>
              <span>{renderInline(line.slice(2), onWikiClick)}</span>
            </div>
          );
        }
        return <p key={i}>{renderInline(line, onWikiClick)}</p>;
      })}
    </div>
  );
}
