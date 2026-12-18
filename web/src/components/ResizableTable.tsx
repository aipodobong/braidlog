/**
 * The table renderer, with a boundary you can drag (batch 10-D, 2026-12-18).
 *
 * Batch 10 made a table as tall as it is and stopped Korean words from being cut, but the shape was
 * still the author's: a wide auction sheet stayed wide on a phone, and a short spec table stretched
 * to the full column. Now every header edge is a column handle and every row's bottom edge is a row
 * handle — one `PointerEvent` path, so a mouse, a pen and a thumb all drag the same way — and a
 * double click (or a keyboard nudge) puts a boundary back.
 *
 * What the reader's table must keep doing, and this file is careful about:
 *   · `[word-break:keep-all]` stays on every cell, so 네트워/크 never happens;
 *   · no column is special: the first column has the same floor as the others (its old
 *     6.5rem-only floor was removed — 2026-12-18), and before a drag the default layout itself
 *     keeps short/numeric columns on one line and gives long sentence columns the room
 *     (`../lib/table-layout`, 2026-12-18);
 *   · the wrapper still scrolls sideways only — a drag never introduces a second scrollbar;
 *   · the wrapper never scrolls vertically: the page scrolls the table, and `.table-scroll`
 *     (themes.css) turns the vertical axis off and keeps the last row's drag handle inside the
 *     box, so no table shows a vertical bar (measured 2026-12-18: a 3px bar on every table);
 *   · the shape is the reader's, not the author's, so it is remembered per note and per table.
 *
 * Before the first drag the table is rendered exactly as before (auto layout, full width). Measuring
 * that layout is what a reset returns to, and the measurement happens in a layout effect so a stored
 * shape is applied in the same frame — no flash of a default table on every note open.
 *
 * A row boundary crosses every cell, so each cell carries the invisible 8px hit strip; only the
 * first cell's strip is the announced separator, so a keyboard reader meets one handle per row
 * instead of one per column.
 */
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  TABLE_COL_MAX,
  TABLE_COL_MIN,
  TABLE_ROW_MAX,
  TABLE_ROW_MIN,
  clampColumnWidth,
  clampRowHeight,
  fitSizes,
  readTableSizes,
  tableStorageId,
  writeTableSizes,
  type TableSizes,
} from "../hooks/useTableSize";
import { tableColumnLayouts, type TableAlign } from "../lib/table-layout";

export interface ResizableTableProps {
  header: string[];
  rows: string[][];
  /** A stable id for the note (or share page) the table lives in. */
  scope: string;
  /** The table's ordinal inside that note. */
  index: number;
  renderCell: (text: string, key: string) => ReactNode;
  /** Accessible name for the sideways-only-scrolling region. */
  tableLabel: string;
  /** Accessible name for a column handle; `{n}` is the 1-based column number. */
  columnResizeLabel: string;
  /** Accessible name for a row handle; `{n}` is the 1-based row number. */
  rowResizeLabel: string;
  /** The markdown delimiter row's alignment per column (`""` when plain `---`). */
  align?: TableAlign[];
}

const label = (template: string, n: number) => template.replace("{n}", String(n));
const LINE = "pointer-events-none absolute rounded-full transition-colors";

export function ResizableTable({
  header,
  rows,
  scope,
  index,
  renderCell,
  tableLabel,
  columnResizeLabel,
  rowResizeLabel,
  align,
}: ResizableTableProps) {
  const columns = header.length;
  // Before the reader drags anything, the table's own content decides its shape: short columns
  // hug their text, numeric/date columns never wrap, and long sentence columns get the room.
  const layouts = tableColumnLayouts(header, rows, align);
  const id = tableStorageId(scope, index);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const [sizes, setSizes] = useState<TableSizes>(() => ({
    w: Array<number | null>(columns).fill(null),
    h: Array<number | null>(rows.length).fill(null),
  }));
  const sizesRef = useRef<TableSizes>(sizes);
  /** The widths the table gives itself before anyone touches it. */
  const naturalW = useRef<number[] | null>(null);
  const [dragging, setDragging] = useState<"col" | "row" | null>(null);

  const apply = (next: TableSizes) => {
    sizesRef.current = next;
    setSizes(next);
  };

  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table || naturalW.current) return;
    const cells = Array.from(table.querySelectorAll<HTMLTableCellElement>("thead th"));
    naturalW.current = cells.map((th) => Math.round(th.getBoundingClientRect().width));
    const stored = fitSizes(readTableSizes(id), columns, rows.length);
    if (stored) apply(stored);
    // The caller keys this component by its column count, so the measured widths always belong to
    // the table on screen; the effect is a one-time measurement, not a reaction to a prop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const natural = (j: number) => naturalW.current?.[j] ?? TABLE_COL_MIN;

  /** What each column actually renders at: the reader's width, else the table's own. */
  const displayW = Array.from({ length: columns }, (_, j) =>
    clampColumnWidth(sizes.w[j] ?? natural(j)),
  );
  const colSized = sizes.w.some((v) => v !== null);
  const totalW = displayW.reduce((sum, w) => sum + w, 0);

  /** The row's height as it renders now (the reader's size wins, else what the content asks for). */
  const rowHeight = (r: number): number => {
    if (sizes.h[r] != null) return sizes.h[r] as number;
    const tr = tableRef.current?.querySelectorAll("tbody tr")[r];
    const measured = tr ? Math.round(tr.getBoundingClientRect().height) : 0;
    return measured > 0 ? measured : TABLE_ROW_MIN;
  };

  const beginDrag = (
    event: React.PointerEvent<HTMLElement>,
    cursor: "col-resize" | "row-resize",
    onMove: (dx: number, dy: number) => void,
  ) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const previousCursor = document.body.style.cursor;
    const previousSelect = document.body.style.userSelect;
    document.body.style.cursor = cursor;
    document.body.style.userSelect = "none";
    const move = (ev: PointerEvent) => onMove(ev.clientX - startX, ev.clientY - startY);
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousSelect;
      setDragging(null);
      writeTableSizes(id, sizesRef.current);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  /** A column's edge as it renders now: the reader's width, else the table's own. */
  const baseWidth = (j: number) => clampColumnWidth(sizesRef.current.w[j] ?? natural(j));

  const startColumnDrag = (j: number, event: React.PointerEvent<HTMLElement>) => {
    const startW = baseWidth(j);
    setDragging("col");
    beginDrag(event, "col-resize", (dx) => {
      // Only this column becomes the reader's: the others keep following the table's own layout, so
      // putting this one back (double click) puts the whole table back rather than leaving it pinned.
      const w = sizesRef.current.w.slice();
      w[j] = clampColumnWidth(startW + dx);
      apply({ w, h: sizesRef.current.h.slice() });
    });
  };

  const startRowDrag = (r: number, event: React.PointerEvent<HTMLElement>) => {
    const startH = rowHeight(r);
    setDragging("row");
    beginDrag(event, "row-resize", (_dx, dy) => {
      const h = sizesRef.current.h.slice();
      h[r] = clampRowHeight(startH + dy);
      apply({ w: sizesRef.current.w.slice(), h });
    });
  };

  const resetColumn = (j: number) => {
    const w = sizesRef.current.w.slice();
    w[j] = null;
    const next = { w, h: sizesRef.current.h.slice() };
    apply(next);
    writeTableSizes(id, next);
  };

  const resetRow = (r: number) => {
    const h = sizesRef.current.h.slice();
    h[r] = null;
    const next = { w: sizesRef.current.w.slice(), h };
    apply(next);
    writeTableSizes(id, next);
  };

  const onColumnKey = (j: number, event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const w = sizesRef.current.w.slice();
    w[j] = clampColumnWidth(baseWidth(j) + (event.key === "ArrowLeft" ? -8 : 8));
    const next = { w, h: sizesRef.current.h.slice() };
    apply(next);
    writeTableSizes(id, next);
  };

  const onRowKey = (r: number, event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const h = sizesRef.current.h.slice();
    h[r] = clampRowHeight(rowHeight(r) + (event.key === "ArrowUp" ? -8 : 8));
    const next = { w: sizesRef.current.w.slice(), h };
    apply(next);
    writeTableSizes(id, next);
  };

  /** The default (un-dragged) layout's classes for a column: alignment, nowrap, tabular digits. */
  const cellClass = (j: number): string => {
    if (colSized) return "";
    const layout = layouts[j];
    if (!layout) return "";
    const classes: string[] = [];
    if (layout.align) {
      classes.push(layout.align === "center" ? "text-center" : layout.align === "right" ? "text-right" : "text-left");
    }
    if (layout.rightAlign) classes.push("text-right");
    if (layout.tabular) classes.push("tabular-nums");
    if (layout.nowrap) classes.push("whitespace-nowrap");
    return classes.join(" ");
  };

  /** The default layout's preferred width class for a column (values live in themes.css). */
  const cellWidthClass = (j: number): string => {
    if (colSized) return "";
    const layout = layouts[j];
    if (!layout?.width) return "";
    return layout.short ? "table-col-short" : "table-col-long";
  };

  return (
    <div
      // `overflow-x-auto` is the sideways box; `.table-scroll` (themes.css) keeps that bar 4px and
      // switches the vertical axis off (2026-12-18: a 3px vertical bar showed on every table,
      // because the last row's drag handle hangs 4px below the table).
      className="my-1 overflow-x-auto table-scroll rounded-lg border"
      style={{ borderColor: "var(--border)" }}
      tabIndex={0}
      role="region"
      aria-label={tableLabel}
    >
      <table
        ref={tableRef}
        className={`border-collapse text-left text-[12.5px] ${colSized ? "" : "w-full"}`}
        style={colSized ? { tableLayout: "fixed", width: `${totalW}px` } : undefined}
        data-table-key={id}
      >
        {colSized && (
          <colgroup>
            {displayW.map((w, j) => (
              <col key={j} style={{ width: `${w}px` }} />
            ))}
          </colgroup>
        )}
        <thead>
          <tr>
            {header.map((cell, j) => (
              <th
                key={j}
                className={`relative whitespace-nowrap border-b px-2.5 py-1.5 font-semibold [word-break:keep-all] [text-wrap:balance] ${cellWidthClass(j)} ${cellClass(j)}`}
                style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)" }}
              >
                {/* A fixed layout can leave a header longer than its column, so the text is clipped
                    on this inner box rather than on the cell: `overflow: hidden` on the `th` itself
                    would also clip the drag handle that hangs over its right edge (found on the
                    deployed worker, 2026-12-18). */}
                <span className={`block ${colSized ? "overflow-hidden text-ellipsis" : ""}`}>
                  {renderCell(cell, `th${index}-${j}`)}
                </span>
                <span
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={label(columnResizeLabel, j + 1)}
                  aria-valuemin={TABLE_COL_MIN}
                  aria-valuemax={TABLE_COL_MAX}
                  aria-valuenow={displayW[j]}
                  tabIndex={0}
                  title={label(columnResizeLabel, j + 1)}
                  onPointerDown={(e) => startColumnDrag(j, e)}
                  onDoubleClick={() => resetColumn(j)}
                  onKeyDown={(e) => onColumnKey(j, e)}
                  data-table-resize="col"
                  data-col={j}
                  className={`group/col absolute top-0 z-10 h-full cursor-col-resize touch-none ${j === columns - 1 ? "right-0 w-2" : "-right-1.5 w-3"}`}
                >
                  <span
                    aria-hidden="true"
                    className={`${LINE} inset-y-1 left-1/2 w-px -translate-x-1/2 ${
                      dragging === "col"
                        ? "bg-[var(--accent)]"
                        : "bg-transparent group-hover/col:bg-[var(--muted)] group-focus-visible:bg-[var(--accent)]"
                    }`}
                  />
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr
              key={r}
              className="group/row"
              style={sizes.h[r] != null ? { height: `${sizes.h[r]}px` } : undefined}
            >
              {row.map((cell, c) => {
                const announced = c === 0;
                return (
                  <td
                    key={c}
                    // `keep-all` is what stops 네트워/크 and 현관 감/지: Korean breaks
                    // only between words, never inside one. `break-words` still lets an
                    // unbroken URL wrap instead of pushing the table sideways forever.
                    className={`relative border-b px-2.5 py-1.5 align-top break-words [word-break:keep-all] [text-wrap:pretty] ${cellWidthClass(c)} ${cellClass(c)}`}
                    style={{ borderColor: "var(--border)" }}
                  >
                    {renderCell(cell, `td${index}-${r}-${c}`)}
                    <span
                      role={announced ? "separator" : "presentation"}
                      aria-orientation={announced ? "horizontal" : undefined}
                      aria-label={announced ? label(rowResizeLabel, r + 1) : undefined}
                      aria-valuemin={announced ? TABLE_ROW_MIN : undefined}
                      aria-valuemax={announced ? TABLE_ROW_MAX : undefined}
                      aria-valuenow={announced ? rowHeight(r) : undefined}
                      aria-hidden={announced ? undefined : true}
                      tabIndex={announced ? 0 : -1}
                      title={announced ? label(rowResizeLabel, r + 1) : undefined}
                      onPointerDown={(e) => startRowDrag(r, e)}
                      onDoubleClick={announced ? () => resetRow(r) : undefined}
                      onKeyDown={announced ? (e) => onRowKey(r, e) : undefined}
                      data-table-resize={announced ? "row" : "row-hit"}
                      data-row={r}
                      className="group/row-handle absolute inset-x-0 -bottom-1 z-10 h-2 cursor-row-resize touch-none"
                    >
                      <span
                        aria-hidden="true"
                        className={`${LINE} inset-x-0 top-1/2 h-px ${
                          dragging === "row"
                            ? "bg-[var(--accent)]"
                            : "bg-transparent group-hover/row:bg-[var(--muted)]"
                        }`}
                      />
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
