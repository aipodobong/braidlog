/**
 * Markdown Lint — the warnings a note can carry without being refused (batch 9-D).
 *
 * The three shapes this catches are the ones that cost a reader the most and a writer the least
 * to fix: a code fence that never closes (and so swallows the rest of the note into a `<pre>`),
 * a table whose row has a different number of cells than its header (GFM drops the extra cell and
 * pads the missing one, so the table quietly lies), and a `[[Wikilink]]` that points at a title no
 * note has (the press does nothing).
 *
 * Why a real parser instead of regexes: the fences, the `|` runs and the brackets all appear
 * inside code. A regex that "skips code blocks" gets the nesting wrong the first time a note
 * documents Markdown — this repository's own notes do — so the tree comes from `micromark` via
 * `mdast-util-from-markdown`, and only the positions it reports are read here. Positions are what
 * make a warning useful: every warning carries the line (and column) the writer has to look at.
 *
 * Nothing here is fatal. `warnings` travel beside `ok: true` on `POST /ingest`, on
 * `PUT /pages/:id` and from `POST /lint`, so an API caller or the editor can show them; a note
 * that would be refused is refused by its own rule, not by this one.
 */
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfm } from "micromark-extension-gfm";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { wikilinkKey } from "./note-utils.js";

/** One non-blocking remark about a body. `code` is what a UI translates; `message` is for APIs. */
export type MarkdownWarning = {
  code: "unclosed_code_fence" | "table_column_mismatch" | "missing_wikilink" | "unknown_mention";
  /** Human-readable English text, for an agent reading the JSON. */
  message: string;
  /** 1-based line in the body that was linted. */
  line: number;
  /** 1-based column, when the parser gives one. */
  column?: number;
  /** Opaque extras a UI can print (fence marker, counts, the dangling target). */
  detail?: Record<string, string | number>;
};

export type LintResult = {
  warnings: MarkdownWarning[];
  /** Counts per check, including the clean ones, so a caller can show "0 problems". */
  counts: { fences: number; tables: number; wikilinks: number };
};

/** At most this many warnings of one kind travel back; a note is not a compiler log. */
const MAX_PER_CODE = 5;
/** At most this many `[[links]]` are resolved against the workspace in one pass. */
const MAX_LINK_LOOKUPS = 60;

type Position = { start: { line: number; column: number; offset?: number }; end: { line: number; column: number; offset?: number } };
type Node = { type: string; value?: string; lang?: string | null; position?: Position; children?: Node[] };

const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})/;

/** Parse once, with GFM so a table is a `table` node instead of a paragraph of pipes. */
function parse(markdown: string): Node {
  return fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) as unknown as Node;
}

/**
 * Mask everything a reader sees as code, keeping every other character where it was.
 *
 * Only the masked text is scanned for `[[links]]`, so a link inside a fence, an indented block or
 * a `` `span` `` never becomes a warning — the exact case a regex over the raw body gets wrong.
 * Newlines are preserved so line numbers still line up with the body.
 */
function maskCode(markdown: string, tree: Node): string {
  const chars = markdown.split("");
  const blank = (from: number, to: number) => {
    for (let i = from; i < to && i < chars.length; i += 1) {
      if (chars[i] !== "\n") chars[i] = " ";
    }
  };
  const walk = (node: Node) => {
    const isCode = node.type === "code" || node.type === "inlineCode" || node.type === "html";
    if (isCode && node.position?.start.offset !== undefined && node.position?.end.offset !== undefined) {
      blank(node.position.start.offset, node.position.end.offset);
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return chars.join("");
}

/** The line a code node opened on, so fenced and indented code can be told apart. */
function isFencedCode(markdown: string, node: Node): { char: string; length: number } | null {
  const start = node.position?.start;
  if (start?.offset === undefined) return null;
  const lineStart = markdown.lastIndexOf("\n", start.offset - 1) + 1;
  const line = markdown.slice(lineStart, markdown.indexOf("\n", lineStart) === -1 ? undefined : markdown.indexOf("\n", lineStart));
  const match = FENCE_OPEN.exec(line);
  if (!match) return null;
  return { char: match[2][0], length: match[2].length };
}

/**
 * A fence is closed when the node's own last line is a fence of the same character, at least as
 * long as the opener, with nothing else on it (up to three spaces of indent). An unclosed fence
 * runs to the end of the document, so the last line there is body text — or, at EOF, blank.
 */
function isClosedFence(markdown: string, node: Node, opener: { char: string; length: number }): boolean {
  const end = node.position?.end;
  if (end?.offset === undefined) return false;
  const source = markdown.slice(0, end.offset);
  const lastBreak = source.lastIndexOf("\n");
  const lastLine = source.slice(lastBreak + 1).trimEnd();
  const match = /^ {0,3}(`{3,}|~{3,})$/.exec(lastLine);
  if (!match) return false;
  return match[1][0] === opener.char && match[1].length >= opener.length;
}

/**
 * Cell count of one table row, by the same rule the web renderer uses (`web/src/lib/markdown-inline.ts`
 * `splitTableRow`): a `\|` is content, and a pipe inside an inline code span is content too, so a
 * cell like `` `a|b` `` stays one cell in the table the reader is actually shown.
 */
export function countTableCells(row: string): number {
  const inner = row.replace(/^\s*\|/, "").replace(/\|\s*$/, "");
  let cells = 1;
  let fence = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (fence === 0) {
      if (ch === "\\" && (inner[i + 1] === "|" || inner[i + 1] === "\\")) {
        i += 1;
        continue;
      }
      if (ch === "`") {
        let run = 1;
        while (inner[i + run] === "`") run += 1;
        fence = run;
        i += run - 1;
        continue;
      }
      if (ch === "|") cells += 1;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (inner[i + run] === "`") run += 1;
      if (run === fence) fence = 0;
      i += run - 1;
    }
  }
  return cells;
}

function lineAt(markdown: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < markdown.length; i += 1) if (markdown[i] === "\n") line += 1;
  return line;
}

/**
 * Lint a body against itself: fences and tables need nothing but the text.
 * `resolveLinks` (below) is what adds the workspace-dependent wikilink check.
 */
export function lintMarkdown(markdown: string): LintResult {
  const tree = parse(markdown);
  const warnings: MarkdownWarning[] = [];
  let fenceCount = 0;
  let tableCount = 0;

  const walk = (node: Node) => {
    if (node.type === "code") {
      const opener = isFencedCode(markdown, node);
      if (opener) {
        fenceCount += 1;
        if (!isClosedFence(markdown, node, opener)) {
          warnings.push({
            code: "unclosed_code_fence",
            message: `Code fence opened at line ${node.position?.start.line} is never closed — the rest of the note renders as code.`,
            line: node.position?.start.line ?? 1,
            column: node.position?.start.column,
            detail: { fence: opener.char.repeat(opener.length) },
          });
        }
      }
    } else if (node.type === "table") {
      tableCount += 1;
      const rows = node.children ?? [];
      const header = rows[0]?.children?.length ?? 0;
      for (const row of rows.slice(1)) {
        const cells = row.children?.length ?? 0;
        if (header > 0 && cells !== header) {
          const line = row.position?.start.line ?? node.position?.start.line ?? 1;
          warnings.push({
            code: "table_column_mismatch",
            message: `Table row at line ${line} has ${cells} cells, but the header at line ${node.position?.start.line} has ${header}.`,
            line,
            column: row.position?.start.column,
            detail: { expected: header, found: cells },
          });
        }
      }
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);

  return { warnings: capWarnings(warnings), counts: { fences: fenceCount, tables: tableCount, wikilinks: 0 } };
}

/** One cap per code, in document order, so the first problems are the ones that come back. */
function capWarnings(warnings: MarkdownWarning[]): MarkdownWarning[] {
  const seen = new Map<string, number>();
  const out: MarkdownWarning[] = [];
  for (const warning of warnings) {
    const count = seen.get(warning.code) ?? 0;
    if (count >= MAX_PER_CODE) continue;
    seen.set(warning.code, count + 1);
    out.push(warning);
  }
  return out.sort((a, b) => a.line - b.line);
}

/**
 * The `[[links]]` a body points at, as `{ target, key, line }`, code excluded.
 * The cap keeps one note from turning a save into a hundred lookups.
 */
export function wikilinkTargets(markdown: string): Array<{ target: string; key: string; line: number }> {
  const tree = parse(markdown);
  const masked = maskCode(markdown, tree);
  const out: Array<{ target: string; key: string; line: number }> = [];
  const seen = new Set<string>();
  const re = /\[\[([^\n]{1,240}?)\]\]/g;
  for (const match of masked.matchAll(re)) {
    const target = (match[1] ?? "").split("|")[0].split("#")[0].trim();
    if (!target) continue;
    const key = wikilinkKey(target);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ target, key, line: lineAt(masked, match.index ?? 0) });
    if (out.length >= MAX_LINK_LOOKUPS) break;
  }
  return out;
}

/**
 * Which of those targets no note carries. Titles are compared the way the wikilink graph compares
 * them (`LOWER(TRIM(title))`), so a link the graph resolves is never called missing here.
 */
export async function findMissingWikilinks(
  markdown: string,
  lookup: (keys: string[]) => Promise<Set<string>>,
  ownTitle?: string | null,
): Promise<MarkdownWarning[]> {
  const targets = wikilinkTargets(markdown);
  if (targets.length === 0) return [];
  const own = ownTitle ? wikilinkKey(ownTitle) : null;
  const wanted = targets.filter((t) => t.key !== own);
  if (wanted.length === 0) return [];
  const known = await lookup([...new Set(wanted.map((t) => t.key))]);
  const warnings: MarkdownWarning[] = [];
  for (const target of wanted) {
    if (known.has(target.key)) continue;
    warnings.push({
      code: "missing_wikilink",
      message: `[[${target.target}]] at line ${target.line} has no note with that title — the link does nothing until one exists.`,
      line: target.line,
      detail: { target: target.target },
    });
  }
  return capWarnings(warnings);
}
