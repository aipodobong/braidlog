/**
 * A markdown table's column widths and row heights, dragged and remembered.
 *
 * A table in a note is the author's data, but its shape on screen is the reader's: the auction
 * sheet needs a wide 이름 column while the spec table next to it does not, and a phone reader wants
 * the row it is reading to breathe. So every boundary is a drag handle and the result is stored per
 * note and per table (`sn2.tableSizes`), which keeps a reload from throwing the choice away.
 *
 * The store is one JSON object rather than a key per table: `localStorage` is a synchronous API
 * shared with the whole origin, and a note with a dozen tables would otherwise pay a dozen separate
 * parse/write pairs. Values are clamped on read as well as on write, because a hand-edited or stale
 * entry must never leave a column too narrow to hold a Korean word or a row that hides its content.
 */

export interface TableSizes {
  /** Column widths in px; `null` means "as wide as the table itself makes it". */
  w: Array<number | null>;
  /** Row heights in px; `null` means "as tall as its content". */
  h: Array<number | null>;
}

/** The narrowest a column may be dragged: a `keep-all` Korean word needs room to sit in. */
export const TABLE_COL_MIN = 56;
/** The first column keeps the floor the renderer already gives it (6.5rem). */
export const TABLE_COL_FIRST_MIN = 104;
export const TABLE_COL_MAX = 1600;
/** The shortest a row may be dragged. */
export const TABLE_ROW_MIN = 24;
export const TABLE_ROW_MAX = 2000;

const STORAGE_KEY = "sn2.tableSizes";
/** Old tables fall off the end rather than growing the entry forever. */
const MAX_ENTRIES = 120;

export function clampColumnWidth(width: number, column: number): number {
  const min = column === 0 ? TABLE_COL_FIRST_MIN : TABLE_COL_MIN;
  if (!Number.isFinite(width)) return min;
  return Math.min(TABLE_COL_MAX, Math.max(min, Math.round(width)));
}

export function clampRowHeight(height: number): number {
  if (!Number.isFinite(height)) return TABLE_ROW_MIN;
  return Math.min(TABLE_ROW_MAX, Math.max(TABLE_ROW_MIN, Math.round(height)));
}

/** One note (or one share page) plus the table's ordinal inside it. */
export function tableStorageId(scope: string, index: number): string {
  return `${scope}#${index}`;
}

type StoredSizes = { w?: unknown; h?: unknown };
type Store = Record<string, StoredSizes>;

function readStore(): Store {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Store) : {};
  } catch {
    return {};
  }
}

const numericOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;

export function readTableSizes(id: string): TableSizes | null {
  if (typeof window === "undefined") return null;
  const entry = readStore()[id];
  if (!entry) return null;
  const w = Array.isArray(entry.w) ? entry.w.map(numericOrNull) : [];
  const h = Array.isArray(entry.h) ? entry.h.map(numericOrNull) : [];
  if (!w.some((v) => v !== null) && !h.some((v) => v !== null)) return null;
  return { w, h };
}

export function writeTableSizes(id: string, sizes: TableSizes): void {
  if (typeof window === "undefined") return;
  const sized = sizes.w.some((v) => v !== null) || sizes.h.some((v) => v !== null);
  try {
    const store = readStore();
    if (!sized) delete store[id];
    else store[id] = { w: sizes.w, h: sizes.h };
    const ids = Object.keys(store);
    for (const old of ids.slice(0, Math.max(0, ids.length - MAX_ENTRIES))) delete store[old];
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // A full or blocked storage must not break resizing for this session.
  }
}

/** Fits a stored list to the table that is on screen now (content and column counts change). */
export function fitSizes(sizes: TableSizes | null, columns: number, rows: number): TableSizes | null {
  if (!sizes) return null;
  const w = Array.from({ length: columns }, (_, j) => sizes.w[j] ?? null);
  const h = Array.from({ length: rows }, (_, r) => sizes.h[r] ?? null);
  if (!w.some((v) => v !== null) && !h.some((v) => v !== null)) return null;
  return { w, h };
}
