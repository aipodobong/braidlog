/**
 * The one-click "context pack": a compact digest of the notes that anchor a workspace.
 *
 * A new agent session (or a person) has to know what was decided and what is still open.
 * Reading the pinned notes in full costs 40–70 KB per note; reading only the L0 summaries
 * loses the decisions buried in the body. This module folds the selected notes (pinned, or
 * every note carrying the given tags such as `anchor`) into one Markdown pack no larger than
 * `max_chars` (default 1,500):
 *
 *   # Context pack · 2026-12-25
 *   selection: pinned · notes=3/12 · max_chars=1500
 *
 *   ## Braidlog 로드맵 [ada08f9e] · 2026-12-24 · #Braidlog
 *   - summary: …
 *   - decision: …
 *   - open: …
 *
 * The extraction is deterministic and LLM-free (0 tokens): lines whose wording says a thing
 * was decided (`결정`, `확정`, `채택`, `합의`, `결론`, `decided` …) become `decision` lines,
 * unchecked checkboxes and lines that say something is still open (`미결`, `보류`, `대기`,
 * `TODO`, `next step` …) become `open` lines. Fenced code is ignored so a code sample never
 * becomes a "decision". Order is the order the caller passed (pinned first, then newest).
 */
import type { WorkInfo } from "./note-work.js";
import { stripFrontmatter } from "./note-utils.js";

export const CONTEXT_PACK_DEFAULT_MAX_CHARS = 1500;
export const CONTEXT_PACK_MIN_MAX_CHARS = 200;
export const CONTEXT_PACK_MAX_CHARS = 8000;
export const CONTEXT_PACK_DEFAULT_LIMIT = 12;
export const CONTEXT_PACK_MAX_LIMIT = 50;

/** The columns of one note the pack reads. */
export interface ContextPackNote {
  id: string;
  title: string;
  summary_l0: string;
  content: string;
  tags: string[];
  pinned: boolean;
  updated_at: string;
  work: WorkInfo | null;
}

export interface ContextPackOptions {
  /** Tags to select (any of them); empty when selection is pinned-only. */
  tags: string[];
  /** Include pinned notes (the default selection when no tag is given). */
  pinned: boolean;
  maxChars: number;
  now?: Date;
}

export interface ContextPackNoteSummary {
  id: string;
  short_id: string;
  title: string;
  updated_at: string;
  pinned: boolean;
  tags: string[];
  work: WorkInfo | null;
  decisions: number;
  open: number;
  chars: number;
}

export interface ContextPackResult {
  selection: { pinned: boolean; tags: string[] };
  max_chars: number;
  chars: number;
  truncated: boolean;
  selected_notes: number;
  note_count: number;
  omitted_notes: number;
  notes: ContextPackNoteSummary[];
  pack: string;
}

const DECISION_RE = /(결정|확정|채택|합의|결론|최종\s*(결정|안|합의)|decided|decision|agreed|concluded)/i;
const OPEN_RE = /(미결|보류|대기|남은|미완|예정|할\s?일|열린\s*(일|항목)|TODO|pending|open\s+(question|item)|next\s?step|follow-?up)/i;
const CHECKBOX_OPEN_RE = /^\s*[-*+]\s*\[ \]\s+(.*)$/;
const CHECKBOX_ANY_RE = /^\s*[-*+]\s*\[[ xX]\]\s+(.*)$/;
const MAX_LINE_CHARS = 200;
const MAX_DECISIONS = 3;
const MAX_OPEN = 3;

/** Strip list/quote/heading marks and collapse whitespace into one short line. */
export function cleanContextLine(raw: string): string {
  return raw
    .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LINE_CHARS);
}

/**
 * Pull the decision / open lines out of a note body. Fenced code blocks, table rows and
 * heading-only lines (`## 결정`) are skipped: a heading names a section, the body line under it
 * is the statement. Duplicate lines collapse.
 */
export function extractDecisionLines(markdown: string): { decisions: string[]; open: string[]; prose: string | null } {
  const decisions: string[] = [];
  const open: string[] = [];
  let prose: string | null = null;
  const seen = new Set<string>();
  const add = (list: string[], text: string, cap: number) => {
    if (!text || list.length >= cap) return;
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push(text);
  };
  let inFence = false;
  for (const rawLine of stripFrontmatter(markdown ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^```/.test(line) || /^~~~/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line) continue;
    if (line.startsWith("|") || /^[-:|\s]+$/.test(line)) continue;
    if (/^#{1,6}\s/.test(line)) continue;
    const box = CHECKBOX_OPEN_RE.exec(rawLine);
    if (box) {
      add(open, cleanContextLine(box[1]), MAX_OPEN);
      continue;
    }
    if (CHECKBOX_ANY_RE.test(rawLine)) continue; // a finished checkbox is neither prose nor open
    if (OPEN_RE.test(line)) {
      add(open, cleanContextLine(line), MAX_OPEN);
      continue;
    }
    if (DECISION_RE.test(line)) {
      add(decisions, cleanContextLine(line), MAX_DECISIONS);
      continue;
    }
    // The first ordinary prose line becomes the summary when the stored L0 summary is noisy
    // (it ranks headings, checkbox lists and code samples as text too).
    if (prose === null) {
      const cleaned = cleanContextLine(line);
      if (cleaned.length >= 8) prose = cleaned.slice(0, 140);
    }
  }
  return { decisions, open, prose };
}

function shortDate(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : iso.slice(0, 10);
}

function workLabel(work: WorkInfo | null): string {
  if (!work) return "";
  if (work.state === "done") return `done${work.by ? ` @${work.by}` : ""}`;
  const parts = [work.expired ? "doing(expired)" : "doing"];
  if (work.by) parts.push(`@${work.by}`);
  if (work.until) parts.push(`until ${work.until.slice(0, 16).replace("T", " ")}Z`);
  return parts.join(" ");
}

/**
 * Build the pack for notes already selected and ordered by the caller. Pure: no I/O, so the
 * route (and MCP, which calls the same builder) cannot disagree about what a pack contains.
 */
export function buildContextPack(notes: ContextPackNote[], opts: ContextPackOptions): ContextPackResult {
  const maxChars = Math.min(CONTEXT_PACK_MAX_CHARS, Math.max(CONTEXT_PACK_MIN_MAX_CHARS, Math.floor(opts.maxChars)));
  const now = opts.now ?? new Date();
  const selection = { pinned: opts.pinned, tags: [...opts.tags] };
  const lines: string[] = [];
  let chars = 0;
  let truncated = false;
  let noteCount = 0;
  const summaries: ContextPackNoteSummary[] = [];

  const pushLine = (line: string): boolean => {
    const addition = (lines.length ? 1 : 0) + line.length;
    if (chars + addition > maxChars) {
      truncated = true;
      return false;
    }
    lines.push(line);
    chars += addition;
    return true;
  };

  const headerParts = [`pinned=${opts.pinned ? "true" : "false"}`];
  if (opts.tags.length) headerParts.push(`tags=${opts.tags.join(",")}`);
  pushLine(`# Context pack · ${now.toISOString().slice(0, 10)}`);
  pushLine(`selection: ${headerParts.join(" · ")} · selected=${notes.length} · max_chars=${maxChars}`);
  pushLine("");

  for (const note of notes) {
    const { decisions, open, prose } = extractDecisionLines(note.content ?? "");
    // Prefer our own clean prose line. A checklist-only note has no prose: its decision/open
    // lines already carry the content, and a noisy L0 summary (code fence, checkbox text) is
    // only used when it looks like a sentence.
    const l0 = cleanContextLine(note.summary_l0 ?? "").slice(0, 140);
    const cleanL0 = l0 && !/```|\[ \]|\[x\]|\[ \]|decided:/i.test(l0) ? l0 : "";
    const rawSummary = prose ?? cleanL0;
    const titleNorm = (note.title ?? "").trim().toLowerCase();
    const summary = rawSummary && rawSummary.toLowerCase() !== titleNorm ? rawSummary : "";
    const id8 = note.id.slice(0, 8);
    const headerBits = [`## ${note.title || "(untitled)"} [${id8}]`, shortDate(note.updated_at)];
    if (note.tags.length) headerBits.push(note.tags.slice(0, 6).map((tag) => `#${tag}`).join(" "));
    const wl = workLabel(note.work);
    if (wl) headerBits.push(wl);
    const block: string[] = [headerBits.join(" · ")];
    if (summary) block.push(`- summary: ${summary}`);
    for (const d of decisions) block.push(`- decision: ${d}`);
    for (const o of open) block.push(`- open: ${o}`);
    if (block.length === 1) block.push("- (no summary or decision line)");
    block.push("");

    // All-or-nothing per note: a block that runs past the budget is rolled back whole, so the
    // pack never ends with a heading whose lines were cut mid-way.
    const snapshotLen = lines.length;
    const snapshotChars = chars;
    let noteChars = 0;
    let failed = false;
    for (const line of block) {
      const lineStart = chars;
      if (!pushLine(line)) {
        failed = true;
        break;
      }
      noteChars += chars - lineStart;
    }
    if (failed) {
      lines.length = snapshotLen;
      chars = snapshotChars;
      break;
    }
    noteCount += 1;
    summaries.push({
      id: note.id,
      short_id: id8,
      title: note.title,
      updated_at: note.updated_at,
      pinned: note.pinned,
      tags: note.tags,
      work: note.work,
      decisions: decisions.length,
      open: open.length,
      chars: noteChars,
    });
  }

  const pack = lines.join("\n").trimEnd();
  return {
    selection,
    max_chars: maxChars,
    chars: pack.length,
    truncated,
    selected_notes: notes.length,
    note_count: noteCount,
    omitted_notes: Math.max(0, notes.length - noteCount),
    notes: summaries,
    pack,
  };
}
