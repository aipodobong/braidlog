import { useState } from "react";
import { AlertTriangle, ChevronDown, X } from "lucide-react";
import type { MarkdownWarning } from "../types";
import type { createTranslator } from "../i18n";

type T = ReturnType<typeof createTranslator>;

/**
 * The warnings a save brought back (batch 9-D): an unclosed code fence, a table row whose cell
 * count disagrees with its header, a `[[link]]` no note answers to.
 *
 * They are never a refusal — the note is already saved by the time this shows — so the card is
 * quiet: one line, the count, and a press to see exactly which line to look at. It sits above the
 * body of the note it describes, and goes away when the reader says so.
 */
export function MarkdownWarnings({
  warnings,
  onDismiss,
  t,
}: {
  warnings: MarkdownWarning[];
  onDismiss: () => void;
  t: T;
}) {
  const [open, setOpen] = useState(false);
  if (warnings.length === 0) return null;
  return (
    <div
      className="mb-3 rounded-xl border px-3 py-2 text-xs"
      style={{ borderColor: "var(--warning-border, var(--border))", backgroundColor: "var(--surface-2)", color: "var(--text)" }}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2">
        <AlertTriangle className="size-3.5 shrink-0" style={{ color: "var(--warning-text, var(--accent))" }} aria-hidden="true" />
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-semibold"
        >
          <span className="min-w-0 truncate">{t("mdWarn.title").replace("{n}", String(warnings.length))}</span>
          <ChevronDown className={`size-3.5 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t("mdWarn.dismiss")}
          title={t("mdWarn.dismiss")}
          className="stitch-btn grid size-6 shrink-0 place-items-center hover:bg-white/10"
          style={{ color: "var(--muted)" }}
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
      {open && (
        <ul className="mt-2 flex flex-col gap-1.5 pl-5">
          {warnings.map((warning, index) => (
            <li key={`${warning.code}-${warning.line}-${index}`} className="list-disc leading-relaxed" style={{ color: "var(--muted)" }}>
              {describe(warning, t)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The localised sentence for one warning; `message` (English) is the fallback. */
function describe(warning: MarkdownWarning, t: T): string {
  const line = String(warning.line);
  switch (warning.code) {
    case "unclosed_code_fence":
      return t("mdWarn.unclosedFence").replace("{line}", line);
    case "table_column_mismatch":
      return t("mdWarn.tableColumns")
        .replace("{line}", line)
        .replace("{expected}", String(warning.detail?.expected ?? "?"))
        .replace("{found}", String(warning.detail?.found ?? "?"));
    case "missing_wikilink":
      return t("mdWarn.missingWikilink")
        .replace("{line}", line)
        .replace("{target}", String(warning.detail?.target ?? ""));
    case "unknown_mention":
      return t("mdWarn.unknownMention")
        .replace("{line}", line)
        .replace("{handle}", String(warning.detail?.handle ?? ""));
    default:
      return warning.message;
  }
}
