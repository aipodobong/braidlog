// @vitest-environment jsdom
/**
 * 2026-12-18 — the table's shape is the reader's (batch 10-D), checked as behaviour:
 *
 *   1. every column edge and every row edge is a drag handle, one `PointerEvent` path for mouse,
 *      pen and thumb;
 *   2. dragging widens the column / row it belongs to and leaves the others where they were;
 *   3. a double click puts that boundary back to the width the table gives itself;
 *   4. the choice is remembered per note and per table, so a reload (a fresh mount) keeps it;
 *   5. what batch 10 fixed stays fixed: `keep-all`, sideways-only scroll — and since 2026-12-18
 *      no column has a floor of its own (the first-column `min-w-[6.5rem]` floor is gone).
 */
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it } from "vitest";
import { MarkdownView } from "../web/src/lib/markdown";
import {
  clampColumnWidth,
  clampRowHeight,
  fitSizes,
  readTableSizes,
  tableStorageId,
  TABLE_COL_MIN,
  TABLE_ROW_MIN,
} from "../web/src/hooks/useTableSize";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function mount(node: ReactNode): { container: HTMLElement; root: Root } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  return { container, root };
}

function unmount({ container, root }: { container: HTMLElement; root: Root }) {
  act(() => root.unmount());
  container.remove();
}

/** jsdom has no PointerEvent; React listens by event name, so a MouseEvent of that type reaches it. */
function pointer(type: "pointerdown" | "pointermove" | "pointerup", x = 0, y = 0, target?: EventTarget) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  act(() => {
    (target ?? window).dispatchEvent(event);
  });
}

function drag(handle: Element, from: { x: number; y: number }, to: { x: number; y: number }) {
  pointer("pointerdown", from.x, from.y, handle);
  pointer("pointermove", to.x, to.y);
  pointer("pointerup", to.x, to.y);
}

const TABLE = [
  "| 구분 | 기기 | 조사한 스펙 |",
  "| --- | --- | --- |",
  "| 네트워크 | ipTIME AX3000M | 4층 메인 공유기, DHCP |",
  "| 현관 감지 | KERUI M7 계단 센서 | 433MHz<br>EV1527 방식 |",
].join("\n");

const SCOPE = "note-table-resize";

const cols = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("col")).map((col) => (col as HTMLElement).style.width);
const table = (container: HTMLElement, index = 0) =>
  container.querySelectorAll("table")[index] as HTMLTableElement;
const colHandle = (container: HTMLElement, j: number, index = 0) =>
  container.querySelectorAll("table")[index].querySelector(`[data-table-resize="col"][data-col="${j}"]`)!;
const rowHandle = (container: HTMLElement, r: number, index = 0) =>
  container.querySelectorAll("table")[index].querySelector(`[data-table-resize="row"][data-row="${r}"]`)!;

beforeEach(() => {
  window.localStorage.clear();
});

describe("2026-12-18 · the sizes have floors a Korean word can live in", () => {
  it("clamps a hand-edited entry instead of trusting it — every column, the first included", () => {
    expect(clampColumnWidth(10)).toBe(TABLE_COL_MIN);
    expect(clampColumnWidth(10)).toBe(TABLE_COL_MIN);
    expect(clampColumnWidth(9_999)).toBe(1600);
    expect(clampColumnWidth(Number.NaN)).toBe(TABLE_COL_MIN);
    expect(clampRowHeight(1)).toBe(TABLE_ROW_MIN);
    expect(clampRowHeight(Number.NaN)).toBe(TABLE_ROW_MIN);
  });

  it("fits a stored shape to the table on screen and drops an unsized one", () => {
    expect(fitSizes({ w: [120], h: [] }, 3, 2)).toEqual({ w: [120, null, null], h: [null, null] });
    expect(fitSizes({ w: [null, null], h: [null] }, 2, 1)).toBeNull();
    expect(fitSizes(null, 2, 1)).toBeNull();
  });
});

describe("2026-12-18 · a table boundary is a drag handle", () => {
  it("puts one handle on every column edge and one announced handle on every row edge", () => {
    const view = mount(<MarkdownView content={TABLE} tableScope={SCOPE} />);
    expect(view.container.querySelectorAll('[data-table-resize="col"]')).toHaveLength(3);
    // One announced separator per row; the other cells only widen the hit area.
    expect(view.container.querySelectorAll('[data-table-resize="row"]')).toHaveLength(2);
    expect(view.container.querySelectorAll('[data-table-resize="row-hit"]')).toHaveLength(4);
    const handle = colHandle(view.container, 1) as HTMLElement;
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.getAttribute("aria-label")).toContain("2");
    expect((rowHandle(view.container, 0) as HTMLElement).getAttribute("aria-orientation")).toBe("horizontal");
    unmount(view);
  });

  it("widens only the column whose edge was dragged, and remembers it per note", () => {
    const view = mount(<MarkdownView content={TABLE} tableScope={SCOPE} />);
    // Before the first drag the table is exactly the table the author wrote: auto layout, w-full.
    expect(table(view.container).className).toContain("w-full");
    expect(view.container.querySelector("col")).toBeNull();

    drag(colHandle(view.container, 1), { x: 300, y: 10 }, { x: 340, y: 10 });

    expect(table(view.container).className).not.toContain("w-full");
    expect(table(view.container).style.tableLayout).toBe("fixed");
    const widths = cols(view.container);
    // jsdom measures every cell as 0px, so the floor the clamp gives is the starting width.
    expect(widths).toEqual([`${TABLE_COL_MIN}px`, `${TABLE_COL_MIN + 40}px`, `${TABLE_COL_MIN}px`]);
    expect(table(view.container).style.width).toBe(
      `${TABLE_COL_MIN + TABLE_COL_MIN + 40 + TABLE_COL_MIN}px`,
    );

    const stored = readTableSizes(tableStorageId(SCOPE, 0));
    // Only the dragged column is the reader's; its neighbours keep following the table's own layout.
    expect(stored?.w).toEqual([null, TABLE_COL_MIN + 40, null]);
    expect(stored?.h).toEqual([null, null]);
    unmount(view);

    // A reload is a fresh mount: the same note must come back with the shape the reader chose.
    const again = mount(<MarkdownView content={TABLE} tableScope={SCOPE} />);
    expect(cols(again.container)[1]).toBe(`${TABLE_COL_MIN + 40}px`);
    unmount(again);
  });

  it("separates one table from the next in the same note", () => {
    const two = `${TABLE}\n\n${TABLE}`;
    const view = mount(<MarkdownView content={two} tableScope={SCOPE} />);
    drag(colHandle(view.container, 1, 0), { x: 100, y: 5 }, { x: 130, y: 5 });
    expect(cols(view.container)[1]).toBe(`${TABLE_COL_MIN + 30}px`);
    expect(table(view.container, 1).querySelector("col")).toBeNull();
    unmount(view);
  });

  it("puts a column back where the table had it on a double click", () => {
    const view = mount(<MarkdownView content={TABLE} tableScope={SCOPE} />);
    drag(colHandle(view.container, 1), { x: 300, y: 10 }, { x: 380, y: 10 });
    expect(cols(view.container)[1]).toBe(`${TABLE_COL_MIN + 80}px`);

    act(() => {
      colHandle(view.container, 1).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    // The one column the reader had claimed is back to the table's own width, so the fixed layout
    // (and the stored entry) goes away entirely.
    expect(table(view.container).className).toContain("w-full");
    expect(view.container.querySelector("col")).toBeNull();
    expect(readTableSizes(tableStorageId(SCOPE, 0))).toBeNull();
    unmount(view);
  });

  it("grows the row under the pointer and puts it back on a double click", () => {
    const view = mount(<MarkdownView content={TABLE} tableScope={SCOPE} />);
    const row = () => table(view.container).querySelectorAll("tbody tr")[0] as HTMLElement;
    drag(rowHandle(view.container, 0), { x: 10, y: 100 }, { x: 10, y: 130 });
    expect(row().style.height).toBe(`${TABLE_ROW_MIN + 30}px`);
    expect(readTableSizes(tableStorageId(SCOPE, 0))?.h).toEqual([TABLE_ROW_MIN + 30, null]);

    act(() => {
      rowHandle(view.container, 0).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(row().style.height).toBe("");
    unmount(view);
  });

  it("nudges a boundary from the keyboard as the sidebar does", () => {
    const view = mount(<MarkdownView content={TABLE} tableScope={SCOPE} />);
    act(() => {
      colHandle(view.container, 0).dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
    });
    expect(cols(view.container)[0]).toBe(`${TABLE_COL_MIN + 8}px`);
    act(() => {
      rowHandle(view.container, 1).dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
    });
    expect((table(view.container).querySelectorAll("tbody tr")[1] as HTMLElement).style.height).toBe(
      `${TABLE_ROW_MIN + 8}px`,
    );
    unmount(view);
  });
});

describe("2026-12-18 · what batch 10 fixed stays fixed", () => {
  it("keeps keep-all and a sideways-only box, and no longer floors the first column", () => {
    const view = mount(<MarkdownView content={TABLE} tableScope={SCOPE} />);
    const th = view.container.querySelector("th") as HTMLElement;
    expect(th.className).toContain("[word-break:keep-all]");
    expect(th.className).not.toContain("min-w-[6.5rem]");
    for (const cell of Array.from(view.container.querySelectorAll("td")) as HTMLElement[]) {
      expect(cell.className).not.toContain("min-w-[6.5rem]");
    }
    for (const cell of Array.from(view.container.querySelectorAll("td")) as HTMLElement[]) {
      expect(cell.className).toContain("[word-break:keep-all]");
    }
    const box = view.container.querySelector("div[role='region']") as HTMLElement;
    expect(box.className).toContain("overflow-x-auto");
    expect(box.className).toContain("table-scroll");
    expect(box.className).not.toContain("overflow-auto");
    expect(box.className).not.toContain("overflow-y-auto");
    expect(box.className).not.toContain("max-h-");
    unmount(view);
  });

  it("keeps the header's clipping off the cell, so the drag handle is not clipped away", () => {
    const view = mount(<MarkdownView content={TABLE} tableScope={SCOPE} />);
    drag(colHandle(view.container, 2), { x: 200, y: 10 }, { x: 260, y: 10 });
    const th = view.container.querySelector("th") as HTMLElement;
    // A real browser found this: `overflow: hidden` on the `th` clipped the handle that hangs over
    // its right edge, so the second drag never started. The clipping belongs on an inner box.
    expect(th.className).not.toContain("overflow-hidden");
    const clip = th.querySelector("span.block") as HTMLElement;
    expect(clip.className).toContain("overflow-hidden");
    expect(clip.className).toContain("text-ellipsis");
    unmount(view);
  });

  it("keeps the Korean word intact in a resized table too", () => {
    const view = mount(<MarkdownView content={TABLE} tableScope={SCOPE} />);
    drag(colHandle(view.container, 1), { x: 300, y: 10 }, { x: 340, y: 10 });
    const cell = Array.from(view.container.querySelectorAll("td")).find((td) =>
      td.textContent?.includes("ipTIME"),
    ) as HTMLElement;
    expect(cell.className).toContain("[word-break:keep-all]");
    expect(cell.className).toContain("break-words");
    unmount(view);
  });
});
