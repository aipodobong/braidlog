/**
 * What a note table's columns are allowed to be, before the reader drags anything.
 *
 * A markdown table only says which cells go where; the browser then wraps every column at the
 * same width, so a phone reader gets a column of "구분" squeezed to the same share as a column of
 * full sentences and a phone number broken across two lines. This module reads the table's own
 * content once and answers, per column:
 *
 *   · is it short (a label, a number, a date)? Then it hugs its content — `white-space: nowrap`
 *     and `width: 1%` in auto layout — and the long sentence columns get the room instead
 *     (`TABLE_LONG_COL_WIDTH`);
 *   · is it numeric (amounts, counts, percentages) or a date/version? Then its cells are set in
 *     `tabular-nums` and never wrap; amount columns are right-aligned, dates stay left-aligned;
 *   · or did the author write `:---:` / `---:` in the delimiter row? Then that alignment is used
 *     as written and nothing is guessed for the column.
 *
 * Everything here is pure and has no React or DOM dependency, so the sidebar of truth is a unit
 * test rather than a screenshot (2026-12-18, approved by the user: "글자수 기반 짧은 열 줄바꿈
 * 방지 + text-wrap: pretty + 숫자열 정렬").
 */

export type TableAlign = "" | "left" | "center" | "right";

export interface ColumnLayout {
  /** Short column: never wraps, and in auto layout takes only the width its text needs. */
  short: boolean;
  /** Detected numeric/amount column (tabular-nums, nowrap, and right-aligned when no align). */
  numeric: boolean;
  /** Detected date/version/time column (tabular-nums + nowrap, no right alignment). */
  date: boolean;
  /** True for numeric and date columns: digits line up in columns. */
  tabular: boolean;
  /** True for short, numeric and date columns: the cells never wrap. */
  nowrap: boolean;
  /** Right-aligned by detection — amounts only, and only when the author did not set `align`. */
  rightAlign: boolean;
  /** The author's alignment from the markdown delimiter row, if any. */
  align: TableAlign;
  /** Preferred width in the default (un-dragged) auto layout; `null` leaves the browser free. */
  width: string | null;
}

/** Weighted character length at or below which a column is "short" (Korean = 2, ASCII = 1). */
export const TABLE_SHORT_MAX_WEIGHT = 14;
/** A short column asks for almost nothing, so the browser gives it only its content width. */
export const TABLE_SHORT_COL_WIDTH = "1%";
/** How wide a long sentence column may grow before it has to wrap or scroll. */
export const TABLE_LONG_COL_WIDTH = "clamp(16ch, 45vw, 38ch)";
/** Share of non-empty body cells that must be numeric/date for the column to be typed. */
export const TABLE_TYPED_COL_RATIO = 0.6;

/** Markdown inline markup that is not shown to the reader and must not count as width. */
function stripInlineMarkup(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<br\s*\/?>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_~]/g, "")
    .trim();
}

/** A full-width character (Hangul, CJK, full-width punctuation) takes twice an ASCII cell. */
function isWide(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe4f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6)
  );
}

/** Display width of a cell in half-width units: Hangul/CJK = 2, ASCII = 1. */
export function weightedLength(text: string): number {
  let width = 0;
  for (const char of stripInlineMarkup(text)) {
    const cp = char.codePointAt(0) ?? 0;
    width += isWide(cp) ? 2 : 1;
  }
  return width;
}

const DATE_CELL =
  /^(?:v?\d{4}[-./]\d{1,2}(?:[-./]\d{1,2})?|\d{1,2}[-./]\d{1,2}|v?\d+\.\d+(?:\.\d+)*|\d{1,2}:\d{2}(?::\d{2})?)$/;

const NUM_UNIT =
  "(?:%|원|만원|억원|천원|억|만|천|ms|µs|us|s|초|분|시간|일|주|개월|년|개|건|명|회|차|회차|GB|MB|KB|TB|kg|g|mg|km|cm|mm|m|V|W|kW|Hz|배|점|위|℃|°C|px|ch|곳)";
const NUM_PART = `[△▲±≈<>+\\-]?\\s?[₩$]?\\d[\\d,]*(?:\\.\\d+)?\\s?${NUM_UNIT}?`;
const NUMERIC_CELL = new RegExp(
  `^(?:약|총|최대|최소|평균|약\\s)?\\s?${NUM_PART}(?:\\s?[~–\\-]\\s?${NUM_PART})?$`,
);

/** What one body cell reads as: empty, a date/version, a number with or without a unit, or text. */
export function classifyCell(raw: string): "empty" | "date" | "numeric" | "text" {
  const text = stripInlineMarkup(raw);
  if (!text) return "empty";
  if (DATE_CELL.test(text)) return "date";
  if (NUMERIC_CELL.test(text)) return "numeric";
  return "text";
}

function typedColumn(counts: { date: number; numeric: number }, total: number): "date" | "numeric" | null {
  if (total <= 0) return null;
  const dateRatio = counts.date / total;
  const numericRatio = counts.numeric / total;
  // Dates/versions on their own: tabular-nums, never right-aligned.
  if (dateRatio >= TABLE_TYPED_COL_RATIO && dateRatio > numericRatio) return "date";
  // Amounts/counts/percentages: tabular-nums + nowrap + right.
  if (numericRatio >= TABLE_TYPED_COL_RATIO) return "numeric";
  if (dateRatio >= TABLE_TYPED_COL_RATIO) return "date";
  return null;
}

/**
 * Decide each column's shape from the header and body text.
 *
 * `align` is the delimiter row's alignment per column (`""` when the author wrote plain `---`).
 * The short-column layout only turns on when it can help: at least two columns and not every
 * column short (an all-short table is already as tight as it gets and should share the width).
 */
export function tableColumnLayouts(
  header: string[],
  rows: string[][],
  align: TableAlign[] = [],
): ColumnLayout[] {
  const columns = header.length;
  const maxWeight = Array.from({ length: columns }, (_, j) => {
    let max = weightedLength(header[j] ?? "");
    for (const row of rows) max = Math.max(max, weightedLength(row[j] ?? ""));
    return max;
  });
  const isShort = maxWeight.map((weight) => weight <= TABLE_SHORT_MAX_WEIGHT);
  const hugShort = columns >= 2 && isShort.some(Boolean) && !isShort.every(Boolean);

  return Array.from({ length: columns }, (_, j) => {
    const explicit = align[j] ?? "";
    const counts = { date: 0, numeric: 0 };
    let total = 0;
    for (const row of rows) {
      const kind = classifyCell(row[j] ?? "");
      if (kind === "empty") continue;
      total += 1;
      if (kind === "date") counts.date += 1;
      else if (kind === "numeric") counts.numeric += 1;
    }
    const typed = explicit ? null : typedColumn(counts, total);
    const short = hugShort && isShort[j];
    const numeric = typed === "numeric";
    const date = typed === "date";
    return {
      short,
      numeric,
      date,
      tabular: numeric || date,
      nowrap: short || numeric || date,
      rightAlign: numeric,
      align: explicit,
      width: hugShort ? (isShort[j] ? TABLE_SHORT_COL_WIDTH : TABLE_LONG_COL_WIDTH) : null,
    };
  });
}
