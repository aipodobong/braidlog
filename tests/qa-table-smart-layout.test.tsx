// @vitest-environment jsdom
/**
 * 2026-12-18 — a note table's default shape comes from its own text (approved by the user:
 * "글자수 기반 짧은 열 줄바꿈 방지 + text-wrap: pretty + 숫자열 정렬"):
 *
 *   1. before any drag, short columns (weighted length ≤ 14, Korean = 2) stay on one line and hug
 *      their content (`width: 1%`), while long sentence columns take the room (`clamp(16ch, 45vw,
 *      38ch)`); an all-short or single-column table is left alone;
 *   2. body cells get `text-wrap: pretty`, header cells `text-wrap: balance`;
 *   3. numeric/amount columns are detected (tabular-nums + nowrap + right), dates/versions get
 *      tabular-nums + nowrap without right alignment, and a markdown `align` wins over detection;
 *   4. no column — the first included — has a fixed `min-w-[6.5rem]` floor any more, and once the
 *      reader drags, the smart default gives way to the reader's fixed layout.
 */
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { MarkdownView } from "../web/src/lib/markdown";
import { TABLE_COL_MIN } from "../web/src/hooks/useTableSize";
import {
  TABLE_LONG_COL_WIDTH,
  TABLE_SHORT_COL_WIDTH,
  classifyCell,
  tableColumnLayouts,
  weightedLength,
} from "../web/src/lib/table-layout";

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

function pointer(type: "pointerdown" | "pointermove" | "pointerup", x = 0, y = 0, target?: EventTarget) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  act(() => {
    (target ?? window).dispatchEvent(event);
  });
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("2026-12-18 · weighted length and cell kinds", () => {
  it("counts Hangul/CJK as 2 and ASCII as 1, ignoring markdown markup", () => {
    expect(weightedLength("구분")).toBe(4);
    expect(weightedLength("abc")).toBe(3);
    expect(weightedLength("가a")).toBe(3);
    expect(weightedLength("[링크](https://example.com/very/long)")).toBe(4);
    expect(weightedLength("**굵게**")).toBe(4);
    expect(weightedLength("한줄<br>둘째줄")).toBe(10);
  });

  it("tells dates, amounts and plain text apart", () => {
    expect(classifyCell("2026-12-18")).toBe("date");
    expect(classifyCell("2026.12")).toBe("date");
    expect(classifyCell("v1.2.3")).toBe("date");
    expect(classifyCell("14:30")).toBe("date");
    expect(classifyCell("1,234원")).toBe("numeric");
    expect(classifyCell("3.3%")).toBe("numeric");
    expect(classifyCell("20ms")).toBe("numeric");
    expect(classifyCell("1.5GB")).toBe("numeric");
    expect(classifyCell("2~3개")).toBe("numeric");
    expect(classifyCell("-12.5")).toBe("numeric");
    expect(classifyCell("433MHz")).toBe("text");
    expect(classifyCell("네트워크")).toBe("text");
    expect(classifyCell("   ")).toBe("empty");
  });
});

describe("2026-12-18 · tableColumnLayouts reads the table's own content", () => {
  const header = ["구분", "기기", "조사한 스펙"];
  const rows = [
    ["네트워크", "ipTIME AX3000M", "4층 메인 공유기, DHCP"],
    ["현관 감지", "KERUI M7 계단 센서", "433MHz<br>EV1527 방식"],
    ["컴퓨터", "갤럭시 북4<br/>NT750XGR-A31AS", "16GB LPDDR4X-4266"],
  ];

  it("hugs the short label column and gives the long sentence columns the room", () => {
    const layouts = tableColumnLayouts(header, rows);
    expect(layouts.map((l) => l.short)).toEqual([true, false, false]);
    expect(layouts[0].width).toBe(TABLE_SHORT_COL_WIDTH);
    expect(layouts[0].nowrap).toBe(true);
    expect(layouts[1].width).toBe(TABLE_LONG_COL_WIDTH);
    expect(layouts[2].width).toBe(TABLE_LONG_COL_WIDTH);
    expect(layouts[1].nowrap).toBe(false);
  });

  it("leaves an all-short or single-column table to the browser", () => {
    const allShort = tableColumnLayouts(["항목", "값"], [["가격", "3원"]]);
    expect(allShort.every((l) => !l.short && l.width === null)).toBe(true);
    const single = tableColumnLayouts(["항목"], [["값"]]);
    expect(single[0].short).toBe(false);
    expect(single[0].width).toBeNull();
  });

  it("right-aligns amount columns in tabular digits and keeps dates left in tabular digits", () => {
    const layouts = tableColumnLayouts(
      ["구분", "가격", "날짜"],
      [
        ["A", "1,200원", "2026-12-18"],
        ["B", "3,400원", "2026-12-19"],
        ["C", "10%", "2026-12-20"],
      ],
    );
    expect(layouts[1]).toMatchObject({ numeric: true, date: false, tabular: true, nowrap: true, rightAlign: true });
    expect(layouts[2]).toMatchObject({ numeric: false, date: true, tabular: true, nowrap: true, rightAlign: false });
    // A column that is mostly text is not typed even if one cell looks numeric.
    const mixed = tableColumnLayouts(["설명"], [["1원"], ["아주 긴 설명 문장"], ["또 다른 설명 문장"]]);
    expect(mixed[0].numeric).toBe(false);
    expect(mixed[0].rightAlign).toBe(false);
  });

  it("lets an explicit markdown align win over detection", () => {
    const layouts = tableColumnLayouts(
      ["구분", "가격", "날짜"],
      [
        ["A", "1,200원", "2026-12-18"],
        ["B", "3,400원", "2026-12-19"],
      ],
      ["", "center", "right"],
    );
    expect(layouts[1]).toMatchObject({ numeric: false, tabular: false, rightAlign: false, align: "center" });
    expect(layouts[2]).toMatchObject({ date: false, tabular: false, align: "right" });
  });
});

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

const SMART_TABLE = [
  "| 구분 | 가격 | 설명 |",
  "| --- | --- | --- |",
  "| 첫째 | 1,200원 | 아주 긴 설명 문장이 들어가는 칸입니다 정말로 길어요 |",
  "| 둘째 | 3,400원 | 또 다른 긴 설명 문장이 들어가는 칸입니다 길어요 |",
].join("\n");

const cellAt = (container: HTMLElement, row: number, col: number) =>
  container.querySelectorAll("tbody tr")[row].querySelectorAll("td")[col] as HTMLElement;

describe("2026-12-18 · the renderer turns the layout into classes and widths", () => {
  it("keeps the width values in themes.css so clamp() survives", () => {
    const css = read("../web/src/themes.css");
    expect(css).toContain(`.table-col-short {\n  width: ${TABLE_SHORT_COL_WIDTH};\n}`);
    expect(css).toContain(`.table-col-long {\n  width: ${TABLE_LONG_COL_WIDTH};\n}`);
  });
  it("applies short/numeric/long widths, nowrap, tabular-nums and pretty/balance text wrapping", () => {
    const view = mount(<MarkdownView content={SMART_TABLE} tableScope="smart-default" />);
    const ths = Array.from(view.container.querySelectorAll("th")) as HTMLElement[];
    expect(ths[0].className).toContain("table-col-short");
    expect(ths[0].className).toContain("whitespace-nowrap");
    expect(ths[1].className).toContain("tabular-nums");
    expect(ths[1].className).toContain("text-right");
    expect(ths[1].className).toContain("whitespace-nowrap");
    // A price column is short as well as numeric: it hugs its content and never wraps.
    expect(ths[1].className).toContain("table-col-short");
    expect(ths[2].className).toContain("table-col-long");

    expect(ths[0].className).toContain("[text-wrap:balance]");
    for (const th of ths) expect(th.className).toContain("[text-wrap:balance]");
    expect(ths[0].className).not.toContain("min-w-");

    const label = cellAt(view.container, 0, 0);
    expect(label.className).toContain("[text-wrap:pretty]");
    expect(label.className).toContain("whitespace-nowrap");
    expect(label.className).toContain("table-col-short");
    const amount = cellAt(view.container, 0, 1);
    expect(amount.className).toContain("tabular-nums");
    expect(amount.className).toContain("text-right");
    expect(amount.className).toContain("whitespace-nowrap");
    expect(amount.className).not.toContain("min-w-");
    expect(amount.className).toContain("table-col-short");
    const prose = cellAt(view.container, 0, 2);
    expect(prose.className).toContain("[text-wrap:pretty]");
    expect(prose.className).not.toContain("whitespace-nowrap");
    expect(prose.className).toContain("table-col-long");
    unmount(view);
  });

  it("honours a markdown align and gives every column the same resize floor", () => {
    const aligned = ["| 구분 | 가격 |", "| :---: | ---: |", "| 첫째 | 1,200원 |"].join("\n");
    const view = mount(<MarkdownView content={aligned} tableScope="smart-align" />);
    const ths = Array.from(view.container.querySelectorAll("th")) as HTMLElement[];
    expect(ths[0].className).toContain("text-center");
    expect(ths[1].className).toContain("text-right");
    // The author set the alignment, so no automatic numeric typing was added on top of it.
    expect(ths[1].className).not.toContain("tabular-nums");
    const handles = Array.from(view.container.querySelectorAll('[data-table-resize="col"]')) as HTMLElement[];
    for (const handle of handles) expect(handle.getAttribute("aria-valuemin")).toBe(String(TABLE_COL_MIN));
    unmount(view);
  });

  it("hands the table over to the reader's fixed layout once a column is dragged", () => {
    const view = mount(<MarkdownView content={SMART_TABLE} tableScope="smart-drag" />);
    const handle = view.container.querySelector('[data-table-resize="col"][data-col="1"]')!;
    pointer("pointerdown", 100, 10, handle);
    pointer("pointermove", 140, 10);
    pointer("pointerup", 140, 10);
    const label = cellAt(view.container, 0, 0);
    expect(label.className).not.toContain("whitespace-nowrap");
    expect(label.className).not.toContain("table-col-short");
    expect(cellAt(view.container, 0, 0).className).toContain("[text-wrap:pretty]");
    unmount(view);
  });
});
