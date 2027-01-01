/**
 * The list side of the workspace: the search bar and its applied-filter chips, the composer
 * (write/preview, folder, image paste and drop), the list/gallery switch, the note cards with
 * drag-to-organise, and the activity feed that replaces them in the activity scope.
 *
 * Cards prefetch on hover/touch/focus so a tap opens at 0ms; the workspace owns the cache, so
 * every card reports "this one is likely next" upward instead of fetching here.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { Activity, ArrowUpDown, Folder, LayoutGrid, List, Pin, Search, X } from "lucide-react";
import { canAutoPrefetch } from "../hooks/useNoteCache";
import { createTranslator } from "../i18n";
import type { Locale } from "../i18n";
import { actorKind, actorName } from "../lib/actor";
import { Avatar } from "./Avatar";
import { NoteDragGrip } from "../lib/note-drag";
import type { NoteDropTarget } from "../lib/note-drag";
import type { EditorKind } from "../lib/editor";
import { NoteComposer } from "./NoteComposer";
import { SearchInput } from "./SearchInput";
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent } from "react";
import type { ToolbarAction } from "../lib/markdown-toolbar";
import { formatStamp, stripImageMarks, stripWikiMarks, tagsOf } from "../lib/note-utils";
import { SORT_OPTIONS, type SortOrder } from "../hooks/workspace/list-types";
import type { ActivityRow, MemoSummary, ViewScope, VisibilityFilter } from "../types";

export interface ActivityFeedProps {
  t: ReturnType<typeof createTranslator>;
  locale: Locale;
  activityRows: ActivityRow[];
  activityLoading: boolean;
  activityError: boolean;
  loadActivity: () => void;
  openDetail: (id: string) => void;
}

export function ActivityFeed({
  t,
  locale,
  activityRows,
  activityLoading,
  activityError,
  loadActivity,
  openDetail,
}: ActivityFeedProps) {
  return (
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[13px] font-semibold">
                  <Activity className="size-4" /> {t("activity.title")}
                </span>
                <button
                  type="button"
                  onClick={() => void loadActivity()}
                  disabled={activityLoading}
                  className="stitch-btn h-8 px-3 text-[12px]"
                  style={{ backgroundColor: "var(--surface-2)" }}
                >
                  {activityLoading ? t("common.loadingMore") : t("activity.refresh")}
                </button>
              </div>
              {activityError ? (
                <div className="stitch-card flex flex-col items-center gap-2 px-4 py-10 text-center text-[13px]" style={{ color: "var(--muted)" }}>
                  <span>{t("error.loadFailed")}</span>
                  <button
                    type="button"
                    onClick={() => void loadActivity()}
                    className="stitch-btn h-8 px-3 text-xs"
                    style={{ backgroundColor: "var(--surface-2)" }}
                  >
                    {t("common.retry")}
                  </button>
                </div>
              ) : activityRows.length === 0 ? (
                <div className="stitch-card mx-3 px-4 py-10 text-center text-[13px] sm:mx-0" style={{ color: "var(--muted)" }}>
                  {activityLoading ? t("common.loadingMore") : t("activity.empty")}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {activityRows.map((row) => (
                    <button
                      key={`${row.action}-${row.id}`}
                      type="button"
                      onClick={() => void openDetail(row.memo_id)}
                      className="stitch-card flex items-center gap-2.5 p-2.5 text-left hover:opacity-90"
                    >
                      <span
                        className="flex size-7 shrink-0 items-center justify-center rounded-full text-[12px]"
                        style={{ backgroundColor: "var(--surface-2)" }}
                      >
                        {row.action === "comment" ? "💬" : row.action === "delete" ? "🗑" : "✏️"}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col leading-tight">
                        <span className="truncate text-[13px] font-medium">{row.title}</span>
                        <span className="truncate text-[12px]" style={{ color: "var(--muted)" }}>
                          {row.action === "comment"
                            ? `${t("activity.comment")}${row.snippet ? ` · ${row.snippet}` : ""}`
                            : `${t("activity.edit")}${row.version ? ` · v${row.version}` : ""}`}
                        </span>
                      </span>
                      <span
                        className="shrink-0 whitespace-nowrap text-right text-[12px]"
                        style={{ color: "var(--muted)" }}
                      >
                        <span className="block max-w-[84px] truncate sm:max-w-[160px]" title={row.actor}>
                          {actorKind(row.actor, row.actor_kind) === "agent" ? "🤖" : "👤"} {row.actor}
                        </span>
                        <time className="stitch-tabular" dateTime={row.created_at}>
                          {formatStamp(row.created_at, locale)}
                        </time>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
  );
}

/**
 * Everything a card may do, kept in one object so a memoised card does not re-render just because
 * the workspace rebuilt its handlers (it does, on every state change).
 */
export interface NoteCardActions {
  openDetail: (id: string) => void;
  openDetailForEdit: (id: string) => void;
  prefetchDetail: (id: string) => void;
  dropNote: (id: string, target: NoteDropTarget | null) => void;
  setDragMemoId: (id: string | null) => void;
  setDropFolder: (folder: string | null) => void;
  setDropTrash: (on: boolean) => void;
}

interface NoteCardProps {
  item: MemoSummary;
  /** The translator for this locale, memoised by the feed so the identity survives a re-render. */
  t: ReturnType<typeof createTranslator>;
  locale: Locale;
  viewMode: "list" | "gallery";
  readOnly: boolean;
  dragging: boolean;
  delayIndex: number;
  /** The card's own timestamp, formatted here so a re-render of the list cannot restamp it. */
  stamp: string;
  actionsRef: RefObject<NoteCardActions | null>;
}

/**
 * One note card.
 *
 * `React.memo` on purpose: a keystroke in the editor, a toast, a drawer opening — none of those
 * change a card, and without the memo every one of them re-rendered the whole feed (80 cards, each
 * running `formatStamp` and building its chips). The handlers arrive through `actionsRef` and are
 * read at press time, so a card that skipped a render still calls the current handler.
 */
const NoteCard = memo(function NoteCard({
  item,
  t,
  viewMode,
  readOnly,
  dragging,
  delayIndex,
  stamp,
  actionsRef,
}: NoteCardProps) {
  const displayTitle = stripImageMarks(item.title) || t("note.photoMemo");
  const cover = item.cover_image_url;
  const itemTags = tagsOf(item).slice(0, 2);
  const badges: string[] = [];
  const visibility = item.visibility;
  if (visibility) {
    if (visibility.link === "live") badges.push(`🔗 ${t("visibility.link")}`);
    if (visibility.link === "expired") badges.push(`⏳ ${t("visibility.linkExpired")}`);
    if (visibility.link === "unknown" || visibility.blog === "unknown") badges.push(`⚠ ${t("visibility.unknown")}`);
    if (visibility.blog === "published") {
      badges.push(`🌐 ${t("visibility.blog")}`);
      if (visibility.modified) badges.push(`🟠 ${t("visibility.modified")}`);
    } else if (visibility.blog === "scheduled") {
      badges.push(`🕒 ${t("visibility.scheduled")}`);
    }
  } else if (item.shared) {
    badges.push(`🌐 ${t("note.publicBadge")}`);
  }
  const actions = useMemo<NoteCardActions>(
    () => ({
      openDetail: (id) => actionsRef.current?.openDetail(id),
      openDetailForEdit: (id) => actionsRef.current?.openDetailForEdit(id),
      prefetchDetail: (id) => actionsRef.current?.prefetchDetail(id),
      dropNote: (id, target) => actionsRef.current?.dropNote(id, target),
      setDragMemoId: (id) => actionsRef.current?.setDragMemoId(id),
      setDropFolder: (folder) => actionsRef.current?.setDropFolder(folder),
      setDropTrash: (on) => actionsRef.current?.setDropTrash(on),
    }),
    [actionsRef],
  );
  return (
  <article
    data-card-id={item.id}
    data-auto-prefetch={canAutoPrefetch(item) ? "yes" : "no"}
    draggable
    onDragStart={(e) => {
      actions.setDragMemoId(item.id);
      e.dataTransfer.setData("text/plain", item.id);
      e.dataTransfer.effectAllowed = "move";
    }}
    onDragEnd={() => {
      actions.setDragMemoId(null);
      actions.setDropFolder(null);
      actions.setDropTrash(false);
    }}
    ref={(el) => {
      // Entrance is CSS (`sn2-card-in`, `backwards` fill): it runs once per mount
      // and leaves no inline transform behind, so the press scale below stays live.
      if (el && !el.dataset.animated) el.dataset.animated = "1";
    }}
    onPointerEnter={() => actions.prefetchDetail(item.id)}
    onTouchStart={() => actions.prefetchDetail(item.id)}
    onFocus={() => actions.prefetchDetail(item.id)}
    onClick={(e) => {
      // A nested control (edit, tag, expand) handles its own press: a ghost
      // tap that lands on one must not also open the note behind it.
      if ((e.target as HTMLElement).closest("button, a, input, select")) return;
      void actions.openDetail(item.id);
    }}
    className="stitch-card sn2-card flex cursor-pointer flex-col p-3.5 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
    style={{
      opacity: dragging ? 0.5 : undefined,
      // No `content-visibility: auto` here any more. It answered 750 cards by skipping the paint
      // of the ones the browser had not reached, which is exactly what read as a blank card while
      // a thumb flew past (the gate counted 29–30 empty placeholders at 80 notes). The feed now
      // renders only the rows around the viewport, so every card that exists is painted.
      animation: `sn2-card-in 260ms cubic-bezier(0.22, 1, 0.36, 1) ${Math.min(delayIndex * 26, 180)}ms backwards`,
    }}
  >
    <div
      className="mb-2 flex min-w-0 items-center justify-between gap-2 text-xs"
      style={{ color: "var(--muted)" }}
    >
      <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
        {/* A mouse can drag the card itself; this grip is the handle a finger
            uses (the card around it keeps scrolling the list). */}
        {!readOnly && <NoteDragGrip
          id={item.id}
          label={t("drag.grab")}
          onStart={(id) => actions.setDragMemoId(id)}
          onMove={(target) => {
            actions.setDropFolder(target && "folder" in target ? target.folder : null);
            actions.setDropTrash(Boolean(target && "trash" in target));
          }}
          onEnd={(id, target) => actions.dropNote(id, target)}
        />}
        {Boolean(item.pinned) && (
          <Pin className="size-3 shrink-0" style={{ color: "var(--accent)" }} aria-label={t("note.pinned")} />
        )}
        <time className="stitch-tabular shrink-0" dateTime={item.updated_at}>
          {stamp}
        </time>
      </span>
      <span className="flex min-w-0 items-center gap-1 whitespace-nowrap">
        {/* `text-overflow` does nothing on a flex container: the text needs an
            inner element, or `owner-bootstrap` gets cut mid-word with no “…”. */}
        <span className="flex min-w-0 items-center gap-1">
          {/* `text-overflow` does nothing on a flex container: the text needs an
              inner element, or `owner-bootstrap` gets cut mid-word with no “…”. */}
          <Avatar name={item.last_actor} kind={actorKind(item.last_actor, item.actor_kind)} size={14} />
          <span className="min-w-0 truncate">
            {item.folder ? `${item.folder} · ` : ""}
            {actorName(item.last_actor)} · v{item.version}
          </span>
        </span>
      </span>
    </div>
    {cover?.startsWith("/") && !cover.startsWith("//") && !/[\\\u0000-\u001f\u007f-\u009f]/.test(cover) && (
      <img
        data-cover=""
        src={cover}
        alt=""
        loading="lazy"
        draggable={false}
        className="mb-2 h-24 w-full rounded-lg border object-cover"
        style={{ borderColor: "var(--border)", backgroundColor: "var(--surface-2)" }}
      />
    )}
    <h3
      className={
        viewMode === "gallery"
          ? "line-clamp-3 text-[15.5px] font-semibold leading-snug"
          : "truncate text-[15px] font-semibold"
      }
    >
      {/* The card itself is a container, not a button: a `role="button"` around
          the edit and drag controls was a serious nested-interactive axe
          finding (QA manus-q P1). The title is the keyboard door into the
          note — one focus stop, the same press the card answers to. */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void actions.openDetail(item.id);
        }}
        onFocus={() => actions.prefetchDetail(item.id)}
        title={displayTitle}
        className={
          viewMode === "gallery"
            ? "block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            : "block w-full truncate text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        }
      >
        {displayTitle}
      </button>
    </h3>
    <div className="my-2 h-px shrink-0" style={{ backgroundColor: "var(--border)" }} />
    <p
      // The card is ~900px wide on a desktop: at 12px that is ~144 characters
      // a line, well past the readable 45–75. Only the summary is capped; the
      // title, metadata and actions keep the full width.
      className="line-clamp-3 max-w-[72ch] text-[12px] leading-relaxed"
      style={{ color: "var(--muted)" }}
    >
      {stripImageMarks(stripWikiMarks(item.summary_l0))}
    </p>
    {(badges.length > 0 || itemTags.length > 0) && (
      <div
        className={
          viewMode === "gallery"
            ? "mt-auto flex flex-col gap-1.5 pt-2.5"
            : "mt-auto pt-2.5"
        }
      >
        <div className="flex min-w-0 flex-wrap gap-1">
          {badges.map((badge) => (
            <span key={badge} className="inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-xs font-medium"
              style={{ backgroundColor: "var(--surface-2)", color: "var(--success-text)" }}>
              {badge}
            </span>
          ))}
          {itemTags.map((tag) => (
            // `--muted` on `--surface-2` was 4.09:1 in the default light theme;
            // the soft accent text token clears AA in every theme.
            <span
              key={tag}
              className="min-w-14 max-w-full truncate rounded-full px-1.5 py-0.5 text-xs"
              style={{ backgroundColor: "var(--surface-2)", color: "var(--accent-soft-text)" }}
            >
              #{tag}
            </span>
          ))}
        </div>
      </div>
    )}
  </article>
  );
});

export interface NoteFeedProps {
  t: ReturnType<typeof createTranslator>;
  locale: Locale;

  searchOpen: boolean;
  setSearchOpen: Dispatch<SetStateAction<boolean>>;
  searchText: string;
  setSearchText: Dispatch<SetStateAction<string>>;
  search: string;
  /** True while the reader is still typing: the list is the loaded page filtered locally. */
  typingSearch?: boolean;
  /** The current search/filter view has no settled answer yet (the chip must not print the old total). */
  listPending?: boolean;
  /** The column that scrolls the feed (the shell's `main`): the window is computed from it. */
  scrollRef?: RefObject<HTMLElement | null>;
  applySearch: (q: string) => void;
  clearSearch: () => void;
  searchRef: RefObject<HTMLInputElement>;

  tagFilter: string | null;
  setTagFilter: Dispatch<SetStateAction<string | null>>;
  folderFilter: string | null;
  selectFolder: (folder: string | null) => void;
  actorFilter: string | null;
  selectActor: (actor: string | null) => void;
  scope: ViewScope;
  visibilityFilter: VisibilityFilter;
  setVisibilityFilter: (next: VisibilityFilter) => void;
  applyScope: (next: ViewScope) => void;

  visibleItems: MemoSummary[];
  totalNotes: number;
  viewMode: "list" | "gallery";
  setViewMode: Dispatch<SetStateAction<"list" | "gallery">>;
  /** The feed's order (the API's whitelisted sort), and the control that changes it. */
  sortOrder: SortOrder;
  changeSort: (next: SortOrder) => void;
  listError: "auth" | "error" | null;
  listLoading: boolean;
  items: MemoSummary[];
  loadList: (
    q?: string,
    opts?: { scope?: ViewScope; folder?: string | null; actor?: string | null; tag?: string | null; sort?: SortOrder },
  ) => void;
  nextCursor: string | null;
  loadingMore: boolean;
  loadMore: () => void;

  draftRef: RefObject<HTMLTextAreaElement>;
  composerFolder: string;
  /** Every folder path in the workspace, offered as autocomplete for the composer. */
  folderPaths: string[];
  setComposerFolder: Dispatch<SetStateAction<string>>;
  composerTab: "write" | "preview";
  setComposerTab: Dispatch<SetStateAction<"write" | "preview">>;
  composerFull: boolean;
  setComposerFull: Dispatch<SetStateAction<boolean>>;
  keepOriginal: boolean;
  setKeepOriginal: Dispatch<SetStateAction<boolean>>;
  uploading: boolean;
  replaceImage?: (file: File) => Promise<string | null>;
  demoMode: boolean;
  readOnly: boolean;
  blobEnabled: boolean;
  submitting: boolean;
  handleCreate: () => void;
  handleEditorPaste: (kind: EditorKind, event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  handleEditorDrop: (kind: EditorKind, event: ReactDragEvent<HTMLTextAreaElement>) => void;
  runToolbarAction: (kind: EditorKind, action: ToolbarAction) => void;
  pickEditorFile: (kind: EditorKind) => void;

  dragMemoId: string | null;
  setDragMemoId: Dispatch<SetStateAction<string | null>>;
  setDropFolder: Dispatch<SetStateAction<string | null>>;
  setDropTrash: Dispatch<SetStateAction<boolean>>;
  /** A card carried by its grip and released: the App moves it (or trashes it). */
  dropNote: (id: string, target: NoteDropTarget | null) => void;
  openDetail: (id: string) => void;
  openDetailForEdit: (id: string) => void;
  prefetchDetail: (id: string) => void;
  handleWikiClick: (title: string) => void;
  setLightbox: Dispatch<SetStateAction<{ src: string; alt: string } | null>>;
}

export function NoteFeed({
  t,
  locale,
  searchOpen,
  setSearchOpen,
  searchText,
  setSearchText,
  search,
  typingSearch,
  listPending,
  scrollRef,
  applySearch,
  clearSearch,
  searchRef,
  tagFilter,
  setTagFilter,
  folderFilter,
  selectFolder,
  actorFilter,
  selectActor,
  scope,
  visibilityFilter,
  setVisibilityFilter,
  applyScope,
  visibleItems,
  totalNotes,
  viewMode,
  setViewMode,
  listError,
  listLoading,
  sortOrder,
  changeSort,
  items,
  loadList,
  nextCursor,
  loadingMore,
  loadMore,
  draftRef,
  composerFolder,
  setComposerFolder,
  folderPaths,
  composerTab,
  setComposerTab,
  composerFull,
  setComposerFull,
  keepOriginal,
  setKeepOriginal,
  uploading,
  replaceImage,
  demoMode,
  readOnly,
  blobEnabled,
  submitting,
  handleCreate,
  handleEditorPaste,
  handleEditorDrop,
  runToolbarAction,
  pickEditorFile,
  dragMemoId,
  setDragMemoId,
  setDropFolder,
  setDropTrash,
  dropNote,
  openDetail,
  openDetailForEdit,
  prefetchDetail,
  handleWikiClick,
  setLightbox,
}: NoteFeedProps) {
  // One translator per locale, kept across renders: a card memoised on `t` is only memoised if
  // `t` is the same function the last render used (`useWorkspace` builds a new one each render).
  const tr = useMemo(() => createTranslator(locale), [locale]);

  // What a card may do, in one object the memoised cards read at press time. The handlers are
  // re-created on every render of the workspace, so passing them straight down would defeat
  // `React.memo` on every keystroke elsewhere in the shell.
  const actionsRef = useRef<NoteCardActions>({
    openDetail,
    openDetailForEdit,
    prefetchDetail,
    dropNote,
    setDragMemoId,
    setDropFolder,
    setDropTrash,
  });
  actionsRef.current = {
    openDetail,
    openDetailForEdit,
    prefetchDetail,
    dropNote,
    setDragMemoId,
    setDropFolder,
    setDropTrash,
  };

  // --- Windowing -------------------------------------------------------------------------------
  //
  // A 750-note workspace drew 750 cards, and `content-visibility: auto` then left the ones the
  // browser had not reached as empty boxes while a thumb flew past them (the gate counted 29–30
  // blank placeholders at 80 notes). The list now renders the rows around the viewport plus a few
  // rows of overscan, with spacers above and below carrying the rest of the height, so every card
  // that exists is painted. Below the threshold nothing changes: the whole list is the window.
  // A first page is at most one API page (40 rows), and windowing it meant a measure pass, a
  // second render and a forced layout on the screen the reader is waiting for — slower than just
  // drawing the 40 rows. The window starts paying at 60, as Batch 8-B had it.
  const WAIT_WINDOW_AT = 60;
  const OVERSCAN_ROWS = 6;
  const ESTIMATED_ROW_PX = 136;
  // A window that has not been measured yet has no range. The first paint then draws the head of
  // the list and a spacer carrying the rest, instead of every card — the render that answers
  // "더 불러오기" put all 73 rows into one commit, and the measurement follows in that same commit.
  const INITIAL_ROWS = 14;
  const listRef = useRef<HTMLDivElement | null>(null);
  const heightsRef = useRef(new Map<string, number>());
  const [windowRange, setWindowRange] = useState<{ start: number; end: number; top: number; bottom: number } | null>(null);
  const windowed = viewMode === "list" && visibleItems.length > WAIT_WINDOW_AT;

  const measureWindow = useCallback(() => {
    const scroller = scrollRef?.current;
    const list = listRef.current;
    if (!scroller || !list) return;
    // A feed kept mounted behind an open note is `display: none`: it has no box, and a window
    // computed from zeroed rectangles would unmount the very cards that were kept alive for the
    // way back. The first render after it is shown again measures it properly.
    if (list.offsetParent === null) return;
    const listTop =
      list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const viewTop = Math.max(0, scroller.scrollTop - listTop);
    const viewBottom = viewTop + scroller.clientHeight;
    const offsets: number[] = [];
    let total = 0;
    for (const item of visibleItems) {
      offsets.push(total);
      total += heightsRef.current.get(item.id) ?? ESTIMATED_ROW_PX;
    }
    const rowHeight = (index: number) => heightsRef.current.get(visibleItems[index].id) ?? ESTIMATED_ROW_PX;
    let start = 0;
    while (start < visibleItems.length - 1 && offsets[start] + rowHeight(start) < viewTop) start += 1;
    let end = start;
    while (end < visibleItems.length && offsets[end] < viewBottom) end += 1;
    const from = Math.max(0, start - OVERSCAN_ROWS);
    const to = Math.min(visibleItems.length, end + OVERSCAN_ROWS);
    const top = offsets[from] ?? 0;
    const bottom = total - (offsets[to] ?? total);
    setWindowRange((prev) =>
      prev && prev.start === from && prev.end === to && Math.abs(prev.top - top) < 1 && Math.abs(prev.bottom - bottom) < 1
        ? prev
        : { start: from, end: to, top, bottom },
    );
  }, [scrollRef, visibleItems]);

  // Scroll and resize move the window; one animation frame per gesture keeps it off the scroll path.
  useEffect(() => {
    const scroller = scrollRef?.current;
    if (!windowed || !scroller) return;
    let frame = 0;
    const onMove = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measureWindow();
      });
    };
    scroller.addEventListener("scroll", onMove, { passive: true });
    window.addEventListener("resize", onMove);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onMove);
      window.removeEventListener("resize", onMove);
    };
  }, [windowed, measureWindow, scrollRef]);

  // A rendered row's real height (a narrower window wraps more lines) replaces the estimate.
  useLayoutEffect(() => {
    if (!windowed) {
      if (windowRange !== null) setWindowRange(null);
      return;
    }
    // Hidden behind a note: nothing to measure, and the window it already has stays.
    if (listRef.current && listRef.current.offsetParent === null) return;
    measureWindow();
    const list = listRef.current;
    if (!list) return;
    let changed = false;
    for (const el of list.querySelectorAll<HTMLElement>("[data-card-id]")) {
      const id = el.dataset.cardId;
      if (!id) continue;
      const height = Math.round(el.getBoundingClientRect().height);
      if (height > 0 && heightsRef.current.get(id) !== height) {
        heightsRef.current.set(id, height);
        changed = true;
      }
    }
    if (changed) measureWindow();
  });

  // Prefetch the cards that are about to be read. The handlers on a card only fire for the card
  // already under the pointer/finger; this observer warms the ones within ~300px of the viewport,
  // so a 6th-or-later note is already cached when the thumb lands (the 2026-12-21 audit: without
  // it the list opened in 32–64ms for the first five and 240–300ms after). The effect re-runs
  // when the rendered slice changes, so the windowed list warms its new rows as they mount.
  const prefetchSeenRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (typeof IntersectionObserver !== "function") return;
    const list = listRef.current;
    if (!list) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const id = (entry.target as HTMLElement).dataset.cardId;
          if (!id) continue;
          observer.unobserve(entry.target);
          if (prefetchSeenRef.current.has(id)) continue;
          prefetchSeenRef.current.add(id);
          actionsRef.current?.prefetchDetail(id);
        }
      },
      { root: scrollRef?.current ?? null, rootMargin: "300px 0px", threshold: 0 },
    );
    for (const el of list.querySelectorAll<HTMLElement>("[data-card-id]")) {
      const id = el.dataset.cardId;
      if (id && prefetchSeenRef.current.has(id)) continue;
      // Skip the whole body → comments chain. Hover, touch and focus still signal intent.
      if (el.dataset.autoPrefetch === "yes") observer.observe(el);
    }
    return () => observer.disconnect();
  }, [visibleItems, windowed, windowRange, viewMode, scrollRef]);

  // The feed fills the main column: a centered `max-w` left wide empty margins on a desktop, and
  // the memo grid should use whatever width the window (or a narrower sidebar) gives it.
  return (
            <div className="flex w-full flex-col gap-3">
              {/* Search bar */}
              {searchOpen && (
                <div
                  className="stitch-card mx-3 flex h-11 items-center gap-2 px-3 sm:mx-0"
                  style={{ borderColor: search ? "var(--accent)" : undefined }}
                >
                  <Search className="size-4 shrink-0" style={{ color: "var(--muted)" }} />
                  <SearchInput
                    value={searchText}
                    onCommit={setSearchText}
                    onSubmit={(q) => applySearch(q.trim())}
                    onEscape={() => {
                      setSearchOpen(false);
                      clearSearch();
                    }}
                    inputRef={searchRef}
                    placeholder={t("search.placeholder")}
                    className="h-full min-w-0 flex-1 rounded bg-transparent text-[13px] outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  />
                  {(searchText || search) && (
                    <button
                      type="button"
                      aria-label={t("search.clear")}
                      onClick={() => {
                        clearSearch();
                        searchRef.current?.focus();
                      }}
                      className="stitch-btn h-8 w-8 shrink-0 hover:opacity-80"
                    >
                      <X className="size-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => applySearch(searchText.trim())}
                    className="stitch-btn h-8 shrink-0 px-3 text-white"
                    style={{ backgroundColor: "var(--accent)" }}
                  >
                    {t("search.open")}
                  </button>
                </div>
              )}

              {/* Applied filter chips: keyword, tag, folder, actor, scope */}
              {(search || tagFilter || folderFilter !== null || actorFilter || scope !== "all") && (
                <div className="flex flex-wrap items-center gap-1.5 text-[12px]" style={{ color: "var(--muted)" }}>
                  {search && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}>
                      “{search}”
                      <button type="button" aria-label={t("search.clear")} onClick={clearSearch} className="-m-1 p-1 hover:opacity-80">
                        <X className="size-3.5" />
                      </button>
                    </span>
                  )}
                  {tagFilter && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}>
                      #{tagFilter}
                      <button
                        type="button"
                        aria-label={t("search.clear")}
                        onClick={() => {
                          // Clearing the chip must clear the server filter too, or the list keeps
                          // showing only that tag while the chip says it is gone.
                          setTagFilter(null);
                          void loadList(search, { tag: null });
                        }}
                        className="hover:opacity-80"
                      >
                        <X className="size-3.5" />
                      </button>
                    </span>
                  )}
                  {folderFilter !== null && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}>
                      <Folder className="size-3" /> {folderFilter === "" ? t("folder.uncategorized") : folderFilter}
                      <button type="button" aria-label={t("search.clear")} onClick={() => selectFolder(null)} className="-m-1 p-1 hover:opacity-80">
                        <X className="size-3.5" />
                      </button>
                    </span>
                  )}
                  {actorFilter && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}>
                      🤖 {actorFilter}
                      <button type="button" aria-label={t("search.clear")} onClick={() => selectActor(null)} className="-m-1 p-1 hover:opacity-80">
                        <X className="size-3.5" />
                      </button>
                    </span>
                  )}
                  {scope !== "all" && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}>
                      {scope === "pinned" ? t("nav.pinned") : scope === "shared" ? t("nav.shared") : t("nav.archived")}
                      <button type="button" aria-label={t("search.clear")} onClick={() => applyScope("all")} className="-m-1 p-1 hover:opacity-80">
                        <X className="size-3.5" />
                      </button>
                    </span>
                  )}
                  <span>
                    {visibleItems.length} {t("search.results")}
                  </span>
                </div>
              )}

              {scope === "shared" && (
                <div className="flex items-center gap-1 border-b border-[var(--border)]" role="group" aria-label={t("nav.shared")}>
                  {(["public", "link", "blog", "scheduled"] as const).map((value) => {
                    const active = value === visibilityFilter;
                    return (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setVisibilityFilter(value)}
                        className={`relative inline-flex h-8 min-w-0 items-center px-2.5 text-[12.5px] after:absolute after:inset-x-0 after:-inset-y-1.5 ${
                          active ? "font-semibold text-[var(--text)]" : "text-[var(--muted)]"
                        }`}
                      >
                        <span className="truncate">{t(`visibility.${value}`)}</span>
                        {active && <span aria-hidden="true" className="absolute inset-x-1 -bottom-px h-0.5 rounded-full bg-[var(--accent)]" />}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* A read-only account gets the reason, not a dead editor. */}
              {readOnly && (
                <p className="mx-3 rounded-xl border px-3.5 py-3 text-[12px] sm:mx-0" style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)", color: "var(--muted)" }}>
                  {t("demo.readOnly")}
                </p>
              )}
              <NoteComposer
                t={t}
                readOnly={readOnly}
                demoMode={demoMode}
                blobEnabled={blobEnabled}
                uploading={uploading}
                replaceImage={replaceImage}
                submitting={submitting}
                composerFolder={composerFolder}
                setComposerFolder={setComposerFolder}
                folderPaths={folderPaths}
                composerTab={composerTab}
                setComposerTab={setComposerTab}
                composerFull={composerFull}
                setComposerFull={setComposerFull}
                draftRef={draftRef}
                keepOriginal={keepOriginal}
                setKeepOriginal={setKeepOriginal}
                handleCreate={handleCreate}
                handleEditorPaste={handleEditorPaste}
                handleEditorDrop={handleEditorDrop}
                runToolbarAction={runToolbarAction}
                pickEditorFile={pickEditorFile}
                handleWikiClick={handleWikiClick}
                setLightbox={setLightbox}
              />

              {/* Feed toolbar: count + list/gallery */}
              <div className="mt-1 flex items-center justify-between gap-2 px-3 sm:px-0">
                <span className="flex min-w-0 items-center gap-1.5 truncate text-[12px]" style={{ color: "var(--muted)" }}>
                  {/* While the reader is still typing, the list is the loaded page filtered in the
                      browser: that count is not the search's count, and printing it as
                      `N / total` promised 4 results where the server found 19. The typing count
                      says what it counts; the confirmed count is the server's. */}
                  {typingSearch
                    ? `${visibleItems.length} ${t("search.local")}`
                    : tagFilter
                      ? `#${tagFilter} · ${visibleItems.length} / ${totalNotes}`
                      : search
                        ? listLoading || listPending
                          ? `${t("search.applied")} · “${search}”`
                          : `“${search}” · ${visibleItems.length} / ${totalNotes}`
                        : listError
                          ? `— / ${totalNotes}`
                          : `${visibleItems.length} / ${totalNotes}`}
                  {listLoading && items.length > 0 && (
                    <span
                      className="inline-block size-3 shrink-0 animate-spin rounded-full border border-current border-t-transparent"
                      role="status"
                      aria-label={t("common.loadingMore")}
                      style={{ opacity: 0.6 }}
                    />
                  )}
                </span>
                <div
                  className="flex h-9 items-center gap-0.5 rounded-lg border p-0.5"
                  style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
                  role="group"
                  aria-label={t("view.mode")}
                >
                  <button
                    type="button"
                    aria-label={t("view.list")}
                    aria-pressed={viewMode === "list"}
                    onClick={() => {
                      setViewMode("list");
                      localStorage.setItem("sn2.view", "list");
                    }}
                    className={`stitch-btn h-full w-9 ${
                      viewMode === "list" ? "stitch-accent-soft" : "hover:opacity-80"
                    }`}
                    style={viewMode === "list" ? undefined : { color: "var(--muted)" }}
                  >
                    <List className="size-[18px]" />
                  </button>
                  <button
                    type="button"
                    aria-label={t("view.gallery")}
                    aria-pressed={viewMode === "gallery"}
                    onClick={() => {
                      setViewMode("gallery");
                      localStorage.setItem("sn2.view", "gallery");
                    }}
                    className={`stitch-btn h-full w-9 ${
                      viewMode === "gallery" ? "stitch-accent-soft" : "hover:opacity-80"
                    }`}
                    style={viewMode === "gallery" ? undefined : { color: "var(--muted)" }}
                  >
                    <LayoutGrid className="size-[18px]" />
                  </button>
                </div>
                {/* Order of the feed: a server-side sort, so it holds past the first page. */}
                <div className="flex h-9 items-center rounded-lg border px-1" style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}>
                  <ArrowUpDown className="size-3.5 shrink-0" aria-hidden="true" style={{ color: "var(--muted)" }} />
                  <select
                    aria-label={t("sort.label")}
                    title={t("sort.label")}
                    value={sortOrder}
                    onChange={(e) => changeSort(e.target.value as SortOrder)}
                    className="h-full max-w-[9.5rem] cursor-pointer rounded bg-transparent pl-1 pr-0.5 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    style={{ color: "var(--text)" }}
                  >
                    {SORT_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {t(opt.labelKey)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Notes List / 2-col Mobile Gallery */}
              {listError ? (
                <div
                  role="alert"
                  className="stitch-card flex flex-col items-center gap-3 px-4 py-10 text-center text-[13px]"
                >
                  <span style={{ color: "var(--muted)" }}>
                    {listError === "auth" ? t("error.authRequired") : t("error.loadFailed")}
                  </span>
                  <button
                    type="button"
                    onClick={() => void loadList(search)}
                    className="stitch-btn h-9 px-3 text-xs"
                    style={{ backgroundColor: "var(--surface-2)" }}
                  >
                    {t("common.retry")}
                  </button>
                </div>
              ) : listLoading && items.length === 0 ? (
                <div className="flex flex-col gap-2.5" aria-busy="true" aria-label={t("list.loadingNotes")}>
                  {[0, 1, 2].map((n) => (
                    <div key={n} className="stitch-card animate-pulse p-3.5">
                      <div className="mb-2 h-3 w-1/3 rounded" style={{ backgroundColor: "var(--surface-2)" }} />
                      <div className="mb-2 h-4 w-2/3 rounded" style={{ backgroundColor: "var(--surface-2)" }} />
                      <div className="h-3 w-full rounded" style={{ backgroundColor: "var(--surface-2)" }} />
                    </div>
                  ))}
                </div>
              ) : visibleItems.length === 0 ? (
                <div className="stitch-card mx-3 px-4 py-10 text-center text-[13px] sm:mx-0" style={{ color: "var(--muted)" }}>
                  {tagFilter
                    ? t("empty.filter")
                    : search
                      ? t("empty.search")
                      : scope === "archived"
                        ? t("empty.archived")
                        : scope === "pinned"
                          ? t("empty.pinned")
                          : scope === "shared"
                            ? t("empty.shared")
                            : t("empty.notes")}
                </div>
              ) : (
                <>
                <div
                  ref={listRef}
                  className={
                    viewMode === "gallery"
                      // Two columns on a phone: `minmax(270px,1fr)` only fits one column in a
                      // 390px PWA (~366px of content), so gallery looked exactly like the list
                      // (user report "갤러리모드 눌러도 게시판모드에서 안바뀜"). From `sm` up the
                      // cards flow into as many 270px columns as the screen allows.
                      ? "grid grid-cols-2 gap-2.5 [&>*]:min-w-0 sm:gap-3 sm:grid-cols-[repeat(auto-fill,minmax(270px,1fr))]"
                      : "flex flex-col gap-2.5"
                  }
                >
                  {windowed && windowRange && windowRange.top > 0 ? (
                    <div aria-hidden="true" style={{ height: windowRange.top }} />
                  ) : null}
                  {(windowed && windowRange ? visibleItems.slice(windowRange.start, windowRange.end) : windowed ? visibleItems.slice(0, INITIAL_ROWS) : visibleItems).map(
                    (item, index) => (
                      <NoteCard
                        key={item.id}
                        item={item}
                        t={tr}
                        locale={locale}
                        viewMode={viewMode}
                        readOnly={readOnly}
                        dragging={dragMemoId === item.id}
                        delayIndex={windowed && windowRange ? windowRange.start + index : index}
                        stamp={formatStamp(item.updated_at, locale)}
                        actionsRef={actionsRef}
                      />
                    ),
                  )}
                  {windowed && windowRange && windowRange.bottom > 0 ? (
                    <div aria-hidden="true" style={{ height: windowRange.bottom }} />
                  ) : null}
                  {windowed && !windowRange && visibleItems.length > INITIAL_ROWS ? (
                    <div
                      aria-hidden="true"
                      style={{ height: (visibleItems.length - INITIAL_ROWS) * ESTIMATED_ROW_PX }}
                    />
                  ) : null}
                </div>
                {nextCursor && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void loadMore();
                    }}
                    disabled={loadingMore}
                    className="stitch-btn mx-3 mt-3 h-10 w-full justify-center text-[13px] font-medium disabled:opacity-60 sm:mx-0"
                    style={{ backgroundColor: "var(--surface-2)", color: "var(--text)" }}
                  >
                    {loadingMore ? t("common.loadingMore") : t("common.loadMore")}
                  </button>
                )}
                </>
              )}
            </div>
  );
}
