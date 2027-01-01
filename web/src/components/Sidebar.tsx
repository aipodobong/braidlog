/**
 * The navigation column: brand + account menu, workspace stats, the scope links (notes, pinned,
 * archived, activity, graph), the folder tree with drag-to-move, the actor and tag filters, and
 * the trash drop zone.
 *
 * It renders the same tree twice — inline on desktop and inside the mobile drawer — so it takes
 * `onClose` to know which one it is and to shut the drawer after a choice.
 */

import { useMemo, useState } from "react";
import type { Dispatch, DragEvent as ReactDragEvent, ReactNode, SetStateAction } from "react";
import {
  Activity,
  Archive,
  BarChart3,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  Folder,
  FolderOpen,
  Globe,
  KeyRound,
  LayoutGrid,
  LogOut,
  MoreHorizontal,
  Network,
  Palette,
  Pencil,
  Pin,
  Plus,
  Smile,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  X,
} from "lucide-react";
import type { createTranslator, Locale } from "../i18n";
import { LOCALE_OPTIONS } from "../i18n";
import { animateFade, MOTION_SETTINGS, type MotionSetting } from "../lib/motion";
import { actorName } from "../lib/actor";
import {
  folderRowInset,
  folderGuideInset,
  folderRootIconInset,
  folderTickWidth,
  FOLDER_TREE_LEAF_SLOT,
  folderGuideSegments,
  folderChildAncestors,
  FOLDER_TREE_ROOT_DEPTH,
  FOLDER_TREE_TOP_LEVEL_DEPTH,
} from "../lib/folder-tree";
import { Avatar } from "./Avatar";
import { roleLabel } from "../lib/note-utils";
import { THEMES } from "../types";
import type { FolderRow, Role, ViewScope } from "../types";

/**
 * Optional support address, baked in at build time (`VITE_SUPPORT_EMAIL`).
 *
 * A build that does not set it renders no mail link, so a public bundle never carries the
 * owner's personal address in its JavaScript.
 */
const SUPPORT_EMAIL = String(
  (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_SUPPORT_EMAIL ?? "",
).trim();

/** The drag handlers a folder row or the trash zone needs to accept a dropped note card. */
export type DropProps = {
  onDragOver: (e: ReactDragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: ReactDragEvent) => void;
};

export interface SidebarProps {
  t: ReturnType<typeof createTranslator>;
  locale: Locale;
  setLocale: (locale: Locale) => void;
  theme: string;
  setTheme: (theme: string) => void;
  /** App motion setting: on (default) / fade / system. */
  motion?: MotionSetting;
  setMotion?: (motion: MotionSetting) => void;

  accountMenuOpen: boolean;
  setAccountMenuOpen: Dispatch<SetStateAction<boolean>>;
  accountSub: "none" | "lang" | "theme" | "motion";
  setAccountSub: Dispatch<SetStateAction<"none" | "lang" | "theme" | "motion">>; 

  myName: string | null;
  /** The token's actor id — the same id the bylines carry, so the profile face matches them. */
  myActorId?: string | null;
  myRole: Role | null;

  signOut: () => Promise<void>;
  setPwOpen: (open: boolean) => void;
  setPwMsg: (msg: { kind: "ok" | "err"; text: string } | null) => void;
  setPwCurrent: (value: string) => void;
  setPwNext: (value: string) => void;
  setPwConfirm: (value: string) => void;
  /** Opens 아바타 설정 — the faces of the people and agents here (hidden in a read-only demo). */
  openAvatars?: () => void;
  openInvite: () => void;
  openTrash: () => void;
  exportObsidian: () => void;
  setImportOpen: (open: boolean) => void;

  workspaceTotal: number | null;
  totalNotes: number;
  /** The workspace total from `/summary`; null until that read answers (the grid shows a dash). */
  summaryNotes?: number | null;
  /** Notes in the trash, from `/summary`; null until that read answers (the badge stays hidden). */
  trashCount?: number | null;
  agentCount: number | null;
  humanCount: number | null;
  /** True once tag counts describe the workspace rather than the loaded page. */
  tagsKnown?: boolean;
  allTags: string[];
  tagCounts: Map<string, number>;

  scope: ViewScope;
  selectedId: string | null;
  closeDetail: () => void;
  setSearch: (value: string) => void;
  setSearchText: (value: string) => void;
  setTagFilter: (tag: string | null) => void;
  setFolderFilter: (folder: string | null) => void;
  setActorFilter: (actor: string | null) => void;
  setScope: (scope: ViewScope) => void;
  loadList: (
    q?: string,
    opts?: { scope?: ViewScope; folder?: string | null; actor?: string | null; tag?: string | null },
  ) => void;
  applyScope: (next: ViewScope) => void;
  openStats: () => void;
  /** Opens the phone-notification panel (Phase 4). Absent on a read-only surface. */
  openNotifications?: () => void;
  /** The day's D1 write budget, as `/summary` reports it; null until it is known. */
  writeBudget?: { used: number; budget: number; pct: number; state: "ok" | "warn" | "blocked" } | null;
  goHome: () => void;
  /** Opens the viewer-test page in the shell (a route, but reached without a page reload). */
  openViewerTest?: () => void;
  /** Leaving the stats screen when another list is chosen (it is a screen, not a modal). */
  setStatsOpen?: (open: boolean) => void;
  /** True while the stats screen owns the main column, so no list row claims the highlight. */
  statsOpen?: boolean;

  folders: FolderRow[];
  folderPaths: string[];
  /** False until the first folder answer lands, so the empty copy never flashes while loading. */
  foldersLoaded?: boolean;
  folderFilter: string | null;
  selectFolder: (folder: string | null) => void;
  collapsedFolders: string[];
  toggleFolderCollapse: (path: string) => void;
  dropTargetProps: (folder: string | null) => DropProps;
  dropFolder: string | null;
  dragMemoId: string | null;
  /** A read-only demo or read token: no `+`, no `⋯`, no folder mutation at all. */
  readOnly?: boolean;
  /** Create / rename / delete a folder from the sidebar (`+` and `⋯`). */
  folderActions?: {
    create: (folder: string) => Promise<boolean>;
    rename: (from: string, to: string) => Promise<boolean>;
    remove: (path: string, mode: "parent" | "root") => Promise<boolean>;
    moveUncategorized: (to: string) => Promise<boolean>;
  };
  hideEmptyUncategorized?: boolean;
  onToggleHideEmptyUncategorized?: () => void;

  actorOptions: Array<{ name: string; kind: "human" | "agent" }>;
  actorFilter: string | null;
  selectActor: (actor: string | null) => void;

  tagFilter: string | null;
  toggleTag: (tag: string) => void;

  trashDropProps: DropProps;
  dropTrash: boolean;

  onClose?: () => void;
}

export function Sidebar({
  t,
  locale,
  setLocale,
  theme,
  setTheme,
  accountMenuOpen,
  setAccountMenuOpen,
  accountSub,
  setAccountSub,
  motion = "on",
  setMotion,
  myName,
  myActorId,
  myRole,
  signOut,
  setPwOpen,
  setPwMsg,
  setPwCurrent,
  setPwNext,
  setPwConfirm,
  openAvatars,
  openInvite,
  openTrash,
  exportObsidian,
  setImportOpen,
  workspaceTotal,
  totalNotes,
  summaryNotes,
  trashCount,
  agentCount,
  humanCount,
  tagsKnown,
  allTags,
  tagCounts,
  scope,
  selectedId,
  closeDetail,
  setSearch,
  setSearchText,
  setTagFilter,
  setFolderFilter,
  setActorFilter,
  setScope,
  loadList,
  applyScope,
  openStats,
  openNotifications,
  writeBudget,
  goHome,
  statsOpen,
  openViewerTest,
  setStatsOpen,
  folders,
  folderPaths,
  foldersLoaded,
  folderFilter,
  selectFolder,
  collapsedFolders,
  toggleFolderCollapse,
  dropTargetProps,
  dropFolder,
  dragMemoId,
  readOnly,
  folderActions,
  hideEmptyUncategorized,
  onToggleHideEmptyUncategorized,
  actorOptions,
  actorFilter,
  selectActor,
  tagFilter,
  toggleTag,
  trashDropProps,
  dropTrash,
  onClose,
}: SidebarProps) {
  // Folder tree: `paths` already carries every ancestor, so a folder with no direct note
  // still renders as a clickable node.
  const folderChildren = useMemo(() => {
    const counts = new Map<string, FolderRow>();
    for (const row of folders) counts.set(row.folder, row);
    const children = new Map<string, string[]>();
    for (const path of folderPaths) {
      if (!path) continue;
      const cut = path.lastIndexOf("/");
      const parent = cut === -1 ? "" : path.slice(0, cut);
      const list = children.get(parent);
      if (list) list.push(path);
      else children.set(parent, [path]);
    }
    for (const list of children.values()) list.sort((a, b) => a.localeCompare(b));
    return { children, counts };
  }, [folders, folderPaths]);

  // Folder management: `+` creates a path, `⋯` opens rename/delete on one row. The state is
  // per sidebar instance (the desktop column and the mobile drawer), so an editor opened in one
  // never leaves a stray input in the other.
  const [addOpen, setAddOpen] = useState(false);
  const [addDraft, setAddDraft] = useState("");
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deletingPath, setDeletingPath] = useState<string | null>(null);
  const [uncatMenuOpen, setUncatMenuOpen] = useState(false);
  const [uncatMoveOpen, setUncatMoveOpen] = useState(false);
  const [uncatTarget, setUncatTarget] = useState("");
  const [folderBusy, setFolderBusy] = useState(false);

  const submitAdd = async () => {
    const value = addDraft.trim();
    if (!folderActions || folderBusy || !value) return;
    setFolderBusy(true);
    const ok = await folderActions.create(value);
    setFolderBusy(false);
    if (ok) {
      setAddDraft("");
      setAddOpen(false);
    }
  };

  const submitRename = async () => {
    if (!folderActions || folderBusy || !renamingPath) return;
    const value = renameDraft.trim();
    if (!value) return;
    setFolderBusy(true);
    const ok = await folderActions.rename(renamingPath, value);
    setFolderBusy(false);
    if (ok) {
      setRenamingPath(null);
      setRenameDraft("");
    }
  };

  const submitDelete = async (mode: "parent" | "root") => {
    if (!folderActions || folderBusy || !deletingPath) return;
    setFolderBusy(true);
    const ok = await folderActions.remove(deletingPath, mode);
    setFolderBusy(false);
    if (ok) setDeletingPath(null);
  };

  const submitMoveUncategorized = async () => {
    if (!folderActions || folderBusy) return;
    const target = uncatTarget.trim();
    if (!target) return;
    setFolderBusy(true);
    const ok = await folderActions.moveUncategorized(target);
    setFolderBusy(false);
    if (ok) {
      setUncatMoveOpen(false);
      setUncatTarget("");
    }
  };

  // Only the mobile drawer passes `onClose`; the desktop column does not.
  const drawer = Boolean(onClose);
  const uncategorizedCount = folderChildren.counts.get("")?.count ?? 0;
  const showUncategorized = !(hideEmptyUncategorized && foldersLoaded && uncategorizedCount === 0);
  const realFolders = folderPaths.filter(Boolean);

  // `depth` is the tree depth: "전체" is drawn at FOLDER_TREE_ROOT_DEPTH and a top-level folder
  // one step inside it, so the folders hang off the root's guide instead of sharing its column.
  const renderFolderNodes = (parent: string, depth: number, onClose?: () => void, ancestorsLast: boolean[] = []): ReactNode => {
    const siblings = folderChildren.children.get(parent) ?? [];
    return siblings.map((path, siblingIndex) => {
      const isLastSibling = siblingIndex === siblings.length - 1;
      const label = path.slice(path.lastIndexOf("/") + 1);
      const row = folderChildren.counts.get(path);
      const hasChildren = (folderChildren.children.get(path) ?? []).length > 0;
      const collapsed = collapsedFolders.includes(path);
      const active = folderFilter === path;
      const hot = dropFolder === path && dragMemoId !== null;
      const menuOpen = menuPath === path;
      const renaming = renamingPath === path;
      const deleting = deletingPath === path;
      // Deleting a top-level folder has only one meaning (its notes become Uncategorized), so the
      // menu offers one button instead of two that would do the same thing; a nested folder keeps
      // both choices, and the "parent" one names the folder the notes actually go to.
      const segments = path.split("/").filter(Boolean);
      const isTopLevel = segments.length <= 1;
      const parentLabel = segments.slice(0, -1).pop() ?? "";
      return (
        <div key={path} className="flex flex-col">
          <div
            {...dropTargetProps(path)}
            data-drop-folder={path}
            data-folder-depth={depth}
            className={`relative flex min-h-8 items-center gap-0.5 rounded-lg border border-transparent pr-1 transition-colors ${
              hot ? "ring-1 ring-[var(--accent)]" : ""
            } ${active ? "stitch-accent-soft" : "hover:bg-white/5"}`}
            style={{ paddingLeft: folderRowInset(depth), backgroundColor: hot ? "var(--accent-soft)" : undefined }}
          >
            {/* One hairline per ancestor level that still has rows below it, drawn on that
                ancestor's chevron centre, plus the tick into this row. The row is the coordinate
                system, so consecutive rows stack into a continuous line; the last child's own
                segment stops halfway, which is the elbow that ends the branch. */}
            {folderGuideSegments(depth, isLastSibling, ancestorsLast).map((segment) => (
              <span
                key={`guide-${segment.level}`}
                aria-hidden="true"
                className="pointer-events-none absolute w-px"
                style={{
                  left: folderGuideInset(segment.level),
                  // The rows sit flush (no gap), so the spans meet across rows: `top: -2` (from
                  // the padding box, inside the 1px transparent border) starts the line 1px above
                  // the row's border box, exactly on the previous row's line end.
                  top: -2,
                  bottom: segment.half ? "50%" : 0,
                  backgroundColor: "var(--tree-line)",
                }}
              />
            ))}
            {depth > 0 && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute h-px"
                style={{
                  left: folderGuideInset(depth - 1),
                  top: "50%",
                  width: folderTickWidth(),
                  backgroundColor: "var(--tree-line)",
                }}
              />
            )}
            {hasChildren ? (
              <button
                type="button"
                aria-label={collapsed ? t("folder.expand") : t("folder.collapse")}
                onClick={() => toggleFolderCollapse(path)}
                // The chevron column is exactly `FOLDER_TREE_SLOT` wide: the tick stops at its
                // left edge, so the corner never runs under the button that folds the branch.
                className="flex h-5 w-3.5 shrink-0 items-center justify-center"
              >
                <ChevronRight className={`size-3.5 transition-transform ${collapsed ? "" : "rotate-90"}`} />
              </button>
            ) : (
              // No chevron and no hidden button in the tab order: a leaf row reserves only a
              // small gap, so its icon sits right beside the tick instead of 16px away.
              <span className="h-5 shrink-0" style={{ width: FOLDER_TREE_LEAF_SLOT }} aria-hidden="true" />
            )}
            <button
              type="button"
              onClick={() => {
                selectFolder(path);
                onClose?.();
              }}
              className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left text-[13.5px]"
            >
              {hasChildren && !collapsed ? (
                <FolderOpen className="size-3.5 shrink-0 opacity-70" />
              ) : (
                <Folder className="size-3.5 shrink-0 opacity-70" />
              )}
              <span className="truncate">{label}</span>
              {row && row.count > 0 && (
                <span className="stitch-tabular ml-auto shrink-0 text-[13px]" style={{ color: "var(--muted)" }}>
                  {row.count}
                </span>
              )}
            </button>
            {folderActions && !readOnly && (
              <button
                type="button"
                aria-label={t("folder.more")}
                aria-expanded={menuOpen}
                title={t("folder.more")}
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuPath(menuOpen ? null : path);
                  setRenamingPath(null);
                  setDeletingPath(null);
                }}
                className="grid size-7 shrink-0 place-items-center rounded-md hover:bg-white/10 md:size-6"
                style={{ color: "var(--muted)" }}
              >
                <MoreHorizontal className="size-4 md:size-3.5" />
              </button>
            )}
          </div>
          {(menuOpen || renaming || deleting) && (
            <div
              ref={(el) => {
                if (el) animateFade(el, 150);
              }}
              className="mb-1 flex flex-col gap-1 rounded-lg border p-1.5"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)", marginLeft: folderRowInset(depth) }}
            >
              {menuOpen && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setRenamingPath(path);
                      setRenameDraft(path);
                      setMenuPath(null);
                    }}
                    className="flex min-h-8 items-center gap-2 rounded-md px-2 text-left text-[12px] hover:bg-white/5"
                  >
                    <Pencil className="size-3.5 shrink-0 opacity-70" />
                    {t("folder.rename")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDeletingPath(path);
                      setMenuPath(null);
                    }}
                    className="flex min-h-8 items-center gap-2 rounded-md px-2 text-left text-[12px] hover:bg-white/5"
                    style={{ color: "var(--error-text)" }}
                  >
                    <Trash2 className="size-3.5 shrink-0 opacity-70" />
                    {t("folder.delete")}
                  </button>
                </>
              )}
              {renaming && (
                <form
                  className="flex items-center gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitRename();
                  }}
                >
                  <input
                    autoFocus
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    aria-label={t("folder.rename")}
                    placeholder={t("folder.addPlaceholder")}
                    className="h-8 min-w-0 flex-1 rounded-md border bg-transparent px-2 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    style={{ borderColor: "var(--border)" }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setRenamingPath(null);
                    }}
                  />
                  <button
                    type="submit"
                    disabled={folderBusy || !renameDraft.trim()}
                    className="stitch-btn h-8 shrink-0 px-2 text-[12px] text-white disabled:opacity-40"
                    style={{ backgroundColor: "var(--accent)" }}
                  >
                    {t("comments.save")}
                  </button>
                </form>
              )}
              {deleting && (
                <>
                  <p className="px-0.5 text-[12px]" style={{ color: "var(--muted)" }}>
                    {t("folder.deleteConfirm")}
                  </p>
                  {isTopLevel ? (
                    // `parent` and `root` are the same place for a top-level folder: one button,
                    // in the words a reader can act on ("the notes stay, in Uncategorized").
                    <button
                      type="button"
                      disabled={folderBusy}
                      onClick={() => void submitDelete("root")}
                      className="min-h-8 rounded-md px-2 text-left text-[12px] hover:bg-white/5 disabled:opacity-40"
                    >
                      {t("folder.deleteOnly")}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={folderBusy}
                        onClick={() => void submitDelete("parent")}
                        className="min-h-8 rounded-md px-2 text-left text-[12px] hover:bg-white/5 disabled:opacity-40"
                      >
                        {t("folder.keepParent").replace("{parent}", parentLabel)}
                      </button>
                      <button
                        type="button"
                        disabled={folderBusy}
                        onClick={() => void submitDelete("root")}
                        className="min-h-8 rounded-md px-2 text-left text-[12px] hover:bg-white/5 disabled:opacity-40"
                      >
                        {t("folder.keepRoot")}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setDeletingPath(null)}
                    className="min-h-8 rounded-md px-2 text-left text-[12px] hover:bg-white/5"
                    style={{ color: "var(--muted)" }}
                  >
                    {t("common.cancel")}
                  </button>
                </>
              )}
            </div>
          )}
          {hasChildren && !collapsed && (
            // The children carry their own guides (see above), so this block only keeps them in
            // order — no second indent, or the line would drift away from the chevron it belongs to.
            <div className="flex flex-col">
              {renderFolderNodes(path, depth + 1, onClose, folderChildAncestors(ancestorsLast, depth, isLastSibling))}
            </div>
          )}
        </div>
      );
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0">
        <div className="relative my-2.5 md:mt-0 md:mb-2">
          <div className="flex items-center justify-between gap-1.5 px-1">
            <a
              href="/"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                goHome();
                onClose?.();
              }}
              className="flex shrink-0 items-center gap-2 rounded-lg px-1 py-1 text-left transition-colors hover:bg-[var(--surface-2)]"
            >
              <img src="/logo.png" alt="" width={24} height={24} className="size-6 shrink-0 object-contain" />
              <span className="whitespace-nowrap text-[13px] font-sans font-bold tracking-tight">{t("app.title")}</span>
            </a>
            <button
              type="button"
              aria-expanded={accountMenuOpen}
              onClick={() => {
                setAccountMenuOpen((v) => !v);
                setAccountSub("none");
              }}
              className="inline-flex min-w-0 flex-1 items-center justify-end gap-1.5 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-[var(--surface-2)]"
            >
              <Avatar name={myActorId ?? myName ?? t("sidebar.owner")} kind="human" size={20} />
              <span className="truncate text-[12px] font-semibold">
                {myName ? actorName(myName) : myActorId ? actorName(myActorId) : t("sidebar.owner")}
              </span>
              <ChevronDown className={`size-3.5 shrink-0 opacity-60 transition-transform ${accountMenuOpen ? "rotate-180" : ""}`} />
            </button>
            {onClose && (
              <button
                type="button"
                aria-label={t("menu.close")}
                onClick={onClose}
                className="stitch-btn h-8 w-8 shrink-0 hover:opacity-80 md:hidden"
              >
                <X className="size-4" />
              </button>
            )}
          </div>

          {accountMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => {
                  setAccountMenuOpen(false);
                  setAccountSub("none");
                }}
                aria-hidden="true"
              />
              <div
                role="menu"
                className="absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-2xl border shadow-2xl"
                style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
              >
                <div className="flex items-center gap-3 border-b px-4 py-3.5" style={{ borderColor: "var(--border)" }}>
                  <span
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold"
                  >
                    <Avatar name={myActorId ?? myName ?? t("sidebar.owner")} kind="human" size={40} />
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold">{myName ? actorName(myName) : myActorId ? actorName(myActorId) : t("sidebar.owner")}</div>
                    <div className="truncate text-xs" style={{ color: "var(--muted)" }}>
                      {myRole ? roleLabel(myRole, t) : t("app.subtitle")}
                    </div>
                  </div>
                </div>

                <div className="flex flex-col p-1.5 text-[13px]">
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setAccountSub("none");
                      setPwMsg(null);
                      setPwCurrent("");
                      setPwNext("");
                      setPwConfirm("");
                      setPwOpen(true);
                    }}
                    className="flex h-10 items-center justify-between rounded-xl px-3 hover:bg-white/5"
                  >
                    <span className="flex items-center gap-2.5">
                      <KeyRound className="size-4 opacity-75" />
                      {t("account.changePassword")}
                    </span>
                  </button>

                  {openAvatars && !readOnly && (
                    <button
                      type="button"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        setAccountSub("none");
                        openAvatars();
                      }}
                      className="flex h-10 items-center justify-between rounded-xl px-3 hover:bg-white/5"
                    >
                      <span className="flex items-center gap-2.5">
                        <Smile className="size-4 opacity-75" />
                        {t("avatar.settings")}
                      </span>
                    </button>
                  )}

                  {openNotifications && !readOnly && (
                    <button
                      type="button"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        setAccountSub("none");
                        openNotifications();
                      }}
                      className="flex h-10 items-center justify-between rounded-xl px-3 hover:bg-white/5"
                    >
                      <span className="flex items-center gap-2.5">
                        <Bell className="size-4 opacity-75" />
                        {t("notify.menu")}
                      </span>
                      {writeBudget && writeBudget.state !== "ok" && (
                        <span
                          className="rounded-full px-1.5 py-0.5 text-[10px] font-bold"
                          style={{ backgroundColor: "var(--surface-2)" }}
                        >
                          {writeBudget.pct}%
                        </span>
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void signOut()}
                    className="flex h-10 items-center justify-between rounded-xl px-3 hover:bg-white/5"
                  >
                    <span className="flex items-center gap-2.5">
                      <LogOut className="size-4 opacity-75" />
                      {t("account.logout")}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAccountSub((s) => (s === "theme" ? "none" : "theme"))}
                    className="flex h-10 items-center justify-between rounded-xl px-3 hover:bg-white/5"
                  >
                    <span className="flex items-center gap-2.5">
                      <Palette className="size-4 opacity-75" />
                      {t("theme.label")}
                    </span>
                    <span className="flex items-center gap-1 text-xs" style={{ color: "var(--muted)" }}>
                      {THEMES.find((th) => th.id === theme)?.[locale === "ko" ? "ko" : "en"] ?? theme}
                      <ChevronRight className={`size-4 opacity-60 transition-transform ${accountSub === "theme" ? "rotate-90" : ""}`} />
                    </span>
                  </button>
                  {accountSub === "theme" && (
                    <div className="mx-2 mb-1.5 flex flex-col gap-0.5 rounded-xl border p-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}>
                      {THEMES.map((th) => (
                        <button
                          key={th.id}
                          type="button"
                          onClick={() => setTheme(th.id)}
                          className={`flex min-h-11 items-center justify-between rounded-lg px-2.5 text-xs ${
                            theme === th.id ? "stitch-accent-soft font-semibold" : "hover:bg-white/5"
                          }`}
                        >
                          <span>{locale === "ko" ? th.ko : th.en}</span>
                          {theme === th.id && <Check className="size-3.5" />}
                        </button>
                      ))}
                    </div>
                  )}

                  {setMotion && (
                    <>
                      <button
                        type="button"
                        onClick={() => setAccountSub((s) => (s === "motion" ? "none" : "motion"))}
                        className="flex h-10 items-center justify-between rounded-xl px-3 hover:bg-white/5"
                      >
                        <span className="flex items-center gap-2.5">
                          <Sparkles className="size-4 opacity-75" />
                          {t("motion.label")}
                        </span>
                        <span className="flex items-center gap-1 text-xs" style={{ color: "var(--muted)" }}>
                          {motion === "on" ? t("motion.on") : motion === "fade" ? t("motion.fade") : t("motion.system")}
                          <ChevronRight className={`size-4 opacity-60 transition-transform ${accountSub === "motion" ? "rotate-90" : ""}`} />
                        </span>
                      </button>
                      {accountSub === "motion" && (
                        <div className="mx-2 mb-1.5 flex flex-col gap-0.5 rounded-xl border p-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}>
                          {MOTION_SETTINGS.map((opt) => (
                            <button
                              key={opt}
                              type="button"
                              onClick={() => setMotion(opt)}
                              className={`flex min-h-11 items-center justify-between rounded-lg px-2.5 text-xs ${
                                motion === opt ? "stitch-accent-soft font-semibold" : "hover:bg-white/5"
                              }`}
                            >
                              <span>{opt === "on" ? t("motion.on") : opt === "fade" ? t("motion.fade") : t("motion.system")}</span>
                              {motion === opt && <Check className="size-3.5" />}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => setAccountSub((s) => (s === "lang" ? "none" : "lang"))}
                    className="flex h-10 items-center justify-between rounded-xl px-3 hover:bg-white/5"
                  >
                    <span className="flex items-center gap-2.5">
                      <Globe className="size-4 opacity-75" />
                      {t("lang.label")}
                    </span>
                    <span className="flex items-center gap-1 text-xs" style={{ color: "var(--muted)" }}>
                      {LOCALE_OPTIONS.find((o) => o.id === locale)?.label ?? "English"}
                      <ChevronRight className={`size-4 opacity-60 transition-transform ${accountSub === "lang" ? "rotate-90" : ""}`} />
                    </span>
                  </button>
                  {accountSub === "lang" && (
                    <div className="mx-2 mb-1.5 flex flex-col gap-0.5 rounded-xl border p-1" style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)" }}>
                      {LOCALE_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setLocale(opt.id);
                            setAccountSub("none");
                          }}
                          className={`flex min-h-11 items-center justify-between rounded-lg px-2.5 text-xs ${
                            locale === opt.id ? "stitch-accent-soft font-semibold" : "hover:bg-white/5"
                          }`}
                        >
                          <span>{opt.label}</span>
                          {locale === opt.id && <Check className="size-3.5" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-col border-t p-1.5 text-[13px]" style={{ borderColor: "var(--border)" }}>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setAccountSub("none");
                      onClose?.();
                      openInvite();
                    }}
                    className="flex h-10 items-center justify-between gap-2.5 rounded-xl px-3 hover:bg-white/5"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <UserPlus className="size-4 shrink-0 opacity-75" />
                      <span className="truncate">{t("invite.menu")}</span>
                    </span>
                    {myRole && (
                      <span className="shrink-0 text-[12px]" style={{ color: "var(--muted)" }}>
                        {roleLabel(myRole, t)}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setAccountSub("none");
                      onClose?.();
                      void openTrash();
                    }}
                    className="flex h-10 items-center gap-2.5 rounded-xl px-3 hover:bg-white/5"
                  >
                    <Trash2 className="size-4 opacity-75" />
                    {t("trash.menu")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      onClose?.();
                      void exportObsidian();
                    }}
                    className="flex h-10 items-center gap-2.5 rounded-xl px-3 hover:bg-white/5"
                  >
                    <Download className="size-4 opacity-75" />
                    {t("nav.export")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      onClose?.();
                      setImportOpen(true);
                    }}
                    className="flex h-10 items-center gap-2.5 rounded-xl px-3 hover:bg-white/5"
                  >
                    <Upload className="size-4 opacity-75" />
                    {t("nav.import")}
                  </button>
                </div>

                <div className="flex items-center justify-between border-t px-4 py-2.5 text-xs" style={{ borderColor: "var(--border)", color: "var(--muted)" }}>
                  <span>Braidlog</span>
                  <span>MIT</span>
                </div>
                <div
                  className="flex items-center gap-2 border-t px-4 py-1.5 text-[12px]"
                  style={{ borderColor: "var(--border)", color: "var(--muted)" }}
                >
                  <a
                    href="https://github.com/aipodobong/braidlog/issues/new"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:underline"
                  >
                    {t("support.bug")}
                  </a>
                  <span aria-hidden="true" className="opacity-40">
                    ·
                  </span>
                  {/* The address comes from the build, not the source: a public bundle must not
                      publish the owner's personal inbox. Unset → no mail link at all. */}
                  {SUPPORT_EMAIL ? (
                    <a href={`mailto:${SUPPORT_EMAIL}`} className="hover:underline">
                      {t("support.email")}
                    </a>
                  ) : null}
                </div>
              </div>
            </>
          )}
        </div>

      </div>
      {/* One scroll column below the header: sections never shrink or clip. */}
      <div className="sidebar-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2">
        {/* 3-column stats summary */}
        <div
          className="mb-2.5 grid grid-cols-4 overflow-hidden rounded-xl border"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}
        >
          {[
            // A count is printed only when it describes the workspace. Until `/summary` answers,
            // the grid says "–": the first 40 notes are not the workspace, and a number that is
            // wrong for 400 ms and then jumps (태그 66→105, 에이전트 5→7) reads as a defect.
            { value: summaryNotes ?? (workspaceTotal !== null ? workspaceTotal : null) ?? "–", label: t("stats.notes") },
            { value: humanCount ?? "–", label: t("sidebar.owner") },
            { value: agentCount ?? "–", label: t("stats.agents") },
            { value: tagsKnown || allTags.length > 0 ? allTags.length : "–", label: t("stats.tags") },
          ].map((stat, idx) => (
            <div
              key={stat.label}
              className="flex flex-col items-center justify-center gap-0.5 px-1 py-2"
              style={idx > 0 ? { borderLeft: "1px solid var(--border)" } : undefined}
            >
              <span className="stitch-tabular text-[19px] font-bold leading-none">{stat.value}</span>
              <span className="text-xs" style={{ color: "var(--muted)" }}>
                {stat.label}
              </span>
            </div>
          ))}
        </div>

        {/* Phase 3: the day's D1 write budget, when it is worth saying. At 70% the badge warns;
            at 85% bookkeeping writes have stopped and the badge says so. A normal day draws nothing. */}
        {writeBudget && writeBudget.state !== "ok" && (
          <div
            role="status"
            className="mt-1.5 flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px]"
            style={{ backgroundColor: "var(--surface-2)", color: "var(--muted)" }}
            title={`${writeBudget.used.toLocaleString()} / ${writeBudget.budget.toLocaleString()}`}
          >
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: writeBudget.state === "blocked" ? "#e0574b" : "#e0a13a" }}
            />
            <span className="truncate">
              {writeBudget.state === "blocked" ? t("budget.blocked") : t("budget.warn")}
            </span>
            <span className="stitch-tabular ml-auto shrink-0 font-semibold">{writeBudget.pct}%</span>
          </div>
        )}

        <nav className="flex shrink-0 flex-col gap-0.5 text-[13px]">
          {(
            [
              { id: "all" as const, label: t("nav.notes"), icon: <LayoutGrid className="size-[17px]" /> },
              { id: "pinned" as const, label: t("nav.pinned"), icon: <Pin className="size-[17px]" /> },
              { id: "shared" as const, label: t("nav.shared"), icon: <Globe className="size-[17px]" /> },
              { id: "archived" as const, label: t("nav.archived"), icon: <Archive className="size-[17px]" /> },
              { id: "activity" as const, label: t("nav.activity"), icon: <Activity className="size-[17px]" /> },
              { id: "graph" as const, label: t("nav.graph"), icon: <Network className="size-[17px]" /> },
            ]
          ).map((entry) => (
            <button
              key={entry.id}
              type="button"
              aria-pressed={!selectedId && !statsOpen && scope === entry.id}
              onClick={() => {
                if (selectedId) closeDetail();
                if (entry.id === "all") {
                  // "All notes" is the workspace view: clear every narrowing filter.
                  setStatsOpen?.(false);
                  setSearch("");
                  setSearchText("");
                  setTagFilter(null);
                  setFolderFilter(null);
                  setActorFilter(null);
                  setScope("all");
                  // The tag is part of the request, not just of state: clearing it here and
                  // leaving it out of `loadList` still sent the old tag to the server.
                  void loadList("", { scope: "all", folder: null, actor: null, tag: null });
                } else {
                  applyScope(entry.id);
                }
                onClose?.();
              }}
              className={`flex h-11 items-center gap-2.5 rounded-lg px-2.5 text-left font-medium md:h-8 ${
                !selectedId && !statsOpen && scope === entry.id ? "stitch-accent-soft" : "hover:opacity-80"
              }`}
            >
              {entry.icon} {entry.label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={!selectedId && Boolean(statsOpen)}
            onClick={() => {
              onClose?.();
              void openStats();
            }}
            className={`flex h-11 items-center gap-2.5 rounded-lg px-2.5 text-left font-medium md:h-8 ${
              !selectedId && statsOpen ? "stitch-accent-soft" : "hover:opacity-80"
            }`}
          >
            <BarChart3 className="size-[17px]" /> {t("nav.stats")}
          </button>
          <button
            type="button"
            onClick={() => {
              openViewerTest?.();
              onClose?.();
            }}
            className="flex h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left font-medium hover:opacity-80 md:h-8"
            title={t("viewer.testTitle")}
          >
            <Eye className="size-[17px]" /> {t("viewer.testTitle")}
          </button>
        </nav>

        {/* The line between the two halves of the column. Above it: which notes to show
            (전체 메모 · 고정 · 보관함 · 활동 · 그래프 · 통계 · 문서 뷰어 테스트). Below it: where
            they live. Same 1px `--border` hairline as the one above 미분류 and the same quiet
            spacing, so the column reads as one rule set rather than a line and an accident. */}
        <div className="mt-2.5 border-t md:mt-2" style={{ borderColor: "var(--border)" }} aria-hidden="true" />

        {/* Folder tree — click to filter, chevron to fold. */}
        <div className="mt-1.5 flex shrink-0 flex-col md:mt-1">
          <div className="mb-1 flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--muted)" }}>
            <span>{t("sidebar.folders")}</span>
            <span className="flex items-center gap-1">
              <span className="stitch-tabular text-[12px]">{foldersLoaded ? folderPaths.filter(Boolean).length : "–"}</span>
              {hideEmptyUncategorized && foldersLoaded && uncategorizedCount === 0 && onToggleHideEmptyUncategorized && (
                <button
                  type="button"
                  aria-label={t("folder.showUncategorized")}
                  title={t("folder.showUncategorized")}
                  onClick={onToggleHideEmptyUncategorized}
                  className="grid size-7 place-items-center rounded-md hover:bg-white/10"
                >
                  <Eye className="size-3.5" />
                </button>
              )}
              {folderActions && !readOnly && (
                <button
                  type="button"
                  aria-label={t("folder.add")}
                  aria-expanded={addOpen}
                  title={t("folder.add")}
                  onClick={() => {
                    setAddOpen((open) => !open);
                    setMenuPath(null);
                    setRenamingPath(null);
                    setDeletingPath(null);
                  }}
                  className="grid size-7 place-items-center rounded-md hover:bg-white/10"
                >
                  <Plus className="size-4" />
                </button>
              )}
            </span>
          </div>
          {addOpen && (
            <form
              className="mb-1 flex items-center gap-1 px-1"
              onSubmit={(e) => {
                e.preventDefault();
                void submitAdd();
              }}
            >
              <input
                autoFocus
                value={addDraft}
                onChange={(e) => setAddDraft(e.target.value)}
                aria-label={t("folder.add")}
                placeholder={t("folder.addPlaceholder")}
                className="h-8 min-w-0 flex-1 rounded-md border bg-transparent px-2 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                style={{ borderColor: "var(--border)" }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setAddOpen(false);
                    setAddDraft("");
                  }
                }}
              />
              <button
                type="submit"
                disabled={folderBusy || !addDraft.trim()}
                className="stitch-btn h-8 shrink-0 px-2 text-[12px] text-white disabled:opacity-40"
                style={{ backgroundColor: "var(--accent)" }}
              >
                {t("folder.create")}
              </button>
              <button
                type="button"
                aria-label={t("common.cancel")}
                onClick={() => {
                  setAddOpen(false);
                  setAddDraft("");
                }}
                className="grid size-8 shrink-0 place-items-center rounded-md hover:bg-white/10"
                style={{ color: "var(--muted)" }}
              >
                <X className="size-4" />
              </button>
            </form>
          )}
          <div className="flex flex-col">
            {/* "전체" is the tree's root: every folder hangs off it, one step to the right under
                the guide that drops from this row's chevron column (├ / └). It used to share the
                folders' column, which made the five top-level folders look like its siblings. */}
            <button
              type="button"
              aria-pressed={folderFilter === null}
              onClick={() => {
                selectFolder(null);
                onClose?.();
              }}
              className={`flex min-h-8 items-center gap-1 rounded-lg border border-transparent pr-1 text-left text-[13.5px] transition-colors ${
                folderFilter === null ? "stitch-accent-soft" : "hover:bg-white/5"
              }`}
              // The root never folds, so it has no chevron slot: its folder icon sits on the guide
              // line itself (centred there), and the folders below hang off that line.
              style={{ paddingLeft: folderRootIconInset() }}
            >
              <span className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5">
                <FolderOpen className="size-3.5 shrink-0 opacity-70" />
                <span className="truncate">{t("folder.root")}</span>
                <span className="stitch-tabular ml-auto shrink-0 pr-1 text-[13px]" style={{ color: "var(--muted)" }}>
                  {summaryNotes ?? (workspaceTotal !== null ? workspaceTotal : "–")}
                </span>
              </span>
            </button>
            {renderFolderNodes("", FOLDER_TREE_TOP_LEVEL_DEPTH, onClose)}
            {folderPaths.filter(Boolean).length === 0 && foldersLoaded && (
              <span className="px-2 py-1 text-[13px]" style={{ color: "var(--muted)" }}>
                {t("folder.empty")}
              </span>
            )}
            {/* Notes that sit in no folder are their own list: a row under a hairline at the root's
                left edge, no tree guide, so it never reads as a folder in the tree. */}
            {showUncategorized && (
              <>
                <div className="my-0.5 border-t" style={{ borderColor: "var(--border)", marginLeft: folderRowInset(FOLDER_TREE_ROOT_DEPTH) }} aria-hidden="true" />
                <div className="flex flex-col">
                  <div
                    {...dropTargetProps("")}
                    data-drop-folder=""
                    className={`flex min-h-8 items-center gap-1 rounded-lg border border-transparent pr-1 transition-colors ${
                      dropFolder === "" && dragMemoId ? "ring-1 ring-[var(--accent)]" : ""
                    } ${folderFilter === "" ? "stitch-accent-soft" : "hover:bg-white/5"}`}
                    style={{ paddingLeft: folderRootIconInset() }}
                  >
                    <button
                      type="button"
                      aria-pressed={folderFilter === ""}
                      onClick={() => {
                        selectFolder("");
                        onClose?.();
                      }}
                      className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left text-[13.5px]"
                    >
                      <Folder className="size-3.5 shrink-0 opacity-70" />
                      <span className="truncate">{t("folder.uncategorized")}</span>
                      <span className="stitch-tabular ml-auto shrink-0 text-[13px]" style={{ color: "var(--muted)" }}>
                        {uncategorizedCount}
                      </span>
                    </button>
                    {(folderActions && !readOnly || onToggleHideEmptyUncategorized) && (
                      <button
                        type="button"
                        aria-label={t("folder.more")}
                        aria-expanded={uncatMenuOpen || uncatMoveOpen}
                        title={t("folder.more")}
                        onClick={(e) => {
                          e.stopPropagation();
                          setUncatMenuOpen((v) => !v);
                          setUncatMoveOpen(false);
                          setMenuPath(null);
                          setRenamingPath(null);
                          setDeletingPath(null);
                        }}
                        className="grid size-7 shrink-0 place-items-center rounded-md hover:bg-white/10 md:size-6"
                        style={{ color: "var(--muted)" }}
                      >
                        <MoreHorizontal className="size-4 md:size-3.5" />
                      </button>
                    )}
                  </div>
                  {(uncatMenuOpen || uncatMoveOpen) && (
                    <div
                      ref={(el) => {
                        if (el) animateFade(el, 150);
                      }}
                      className="mb-1 ml-1 flex flex-col gap-1 rounded-lg border p-1.5"
                      style={{ borderColor: "var(--border)", backgroundColor: "var(--surface)" }}
                    >
                      {uncatMenuOpen && (
                        <>
                          {folderActions && !readOnly && (
                            <button
                              type="button"
                              disabled={uncategorizedCount === 0}
                              onClick={() => {
                                setUncatMoveOpen(true);
                                setUncatTarget("");
                                setUncatMenuOpen(false);
                              }}
                              className="flex min-h-8 items-center gap-2 rounded-md px-2 text-left text-[12px] hover:bg-white/5 disabled:opacity-40"
                            >
                              <Folder className="size-3.5 shrink-0 opacity-70" />
                              {t("folder.moveAllTo")}
                            </button>
                          )}
                          {onToggleHideEmptyUncategorized && (
                            <button
                              type="button"
                              onClick={() => {
                                onToggleHideEmptyUncategorized();
                                setUncatMenuOpen(false);
                              }}
                              className="flex min-h-8 items-center justify-between gap-2 rounded-md px-2 text-left text-[12px] hover:bg-white/5"
                            >
                              <span>{t("folder.hideWhenEmpty")}</span>
                              {hideEmptyUncategorized && <Check className="size-3.5 shrink-0" />}
                            </button>
                          )}
                        </>
                      )}
                      {uncatMoveOpen && (
                        <form
                          className="flex flex-col gap-1.5"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void submitMoveUncategorized();
                          }}
                        >
                          <input
                            autoFocus
                            value={uncatTarget}
                            onChange={(e) => setUncatTarget(e.target.value)}
                            list={realFolders.length > 0 ? "sn2-folder-suggestions" : undefined}
                            aria-label={t("folder.moveAllTo")}
                            placeholder={t("folder.addPlaceholder")}
                            className="h-8 min-w-0 rounded-md border bg-transparent px-2 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                            style={{ borderColor: "var(--border)" }}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") setUncatMoveOpen(false);
                            }}
                          />
                          {realFolders.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {realFolders.slice(0, 8).map((path) => (
                                <button
                                  key={path}
                                  type="button"
                                  onClick={() => setUncatTarget(path)}
                                  className="rounded-md px-1.5 py-0.5 text-[11px] hover:bg-[var(--surface-2)]"
                                  style={{ color: "var(--muted)" }}
                                >
                                  {path}
                                </button>
                              ))}
                            </div>
                          )}
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => setUncatMoveOpen(false)}
                              className="h-7 rounded-md px-2 text-[11px] hover:bg-white/5"
                              style={{ color: "var(--muted)" }}
                            >
                              {t("common.cancel")}
                            </button>
                            <button
                              type="submit"
                              disabled={folderBusy || !uncatTarget.trim()}
                              className="stitch-btn h-7 px-2.5 text-[11px] text-white disabled:opacity-40"
                              style={{ backgroundColor: "var(--accent)" }}
                            >
                              {t("folder.move")}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Actor filter */}
        {actorOptions.length > 0 && (
          <div className="mt-3 flex shrink-0 flex-col md:mt-2">
            <div className="mb-1 flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--muted)" }}>
              <span>{t("sidebar.actors")}</span>
              {/* The number the chips below add up to (people + agents). The stats grid counts
                  people and agents separately; this heading is the whole cast, so its count is
                  the same 6 the reader can count under it. */}
              <span className="stitch-tabular text-[12px]">{actorOptions.length}</span>
            </div>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                aria-pressed={actorFilter === null}
                onClick={() => {
                  selectActor(null);
                  onClose?.();
                }}
                className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-[12px] transition-colors md:h-7 ${
                  actorFilter === null ? "stitch-accent-soft !border-0 font-medium" : "hover:bg-[var(--surface-2)]"
                }`}
              >
                {t("actor.all")}
              </button>
              {actorOptions.map((actor) => (
                <button
                  key={actor.name}
                  type="button"
                  aria-pressed={actorFilter === actor.name}
                  onClick={() => {
                    const next = actorFilter === actor.name ? null : actor.name;
                    selectActor(next);
                    onClose?.();
                  }}
                  className={`inline-flex h-8 max-w-full items-center justify-center gap-1.5 rounded-lg px-2.5 text-[12px] transition-colors md:h-7 ${
                    actorFilter === actor.name ? "stitch-accent-soft !border-0 font-medium" : "hover:bg-[var(--surface-2)]"
                  }`}
                >
                  <Avatar name={actor.name} kind={actor.kind} size={14} />
                  <span className="truncate leading-none">{actorName(actor.name)}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Tag filter section */}
        <div className="mt-3 flex shrink-0 flex-col md:mt-2">
          <div className="mb-1 px-1 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--muted)" }}>
            {t("sidebar.tagSection")}
          </div>
          <div className="flex flex-col gap-0">
            <button
              type="button"
              aria-pressed={tagFilter === null}
              onClick={() => {
                // "All tags" is a list view too: a note that stays open would answer nothing.
                if (selectedId) closeDetail();
                // "All tags" shows everything again: the tag must leave the server query too.
                setTagFilter(null);
                // `undefined` keeps the current search text; only the tag leaves the request.
                void loadList(undefined, { tag: null });
                onClose?.();
              }}
              className={`flex min-h-7 items-center gap-2 rounded-lg px-2 py-0.5 text-left text-[12px] md:min-h-5 md:h-5 md:py-0 md:text-[11.5px] md:leading-tight ${
                tagFilter === null ? "stitch-accent-soft" : "hover:opacity-80"
              }`}
            >
              <span
                className="size-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: "var(--accent-soft-text)", opacity: tagFilter === null ? 1 : 0.45 }}
                aria-hidden="true"
              />
              {t("tag.all")}
            </button>
            {allTags.map((tag) => (
              <button
                key={tag}
                type="button"
                aria-pressed={tagFilter === tag}
                onClick={() => {
                  toggleTag(tag);
                  onClose?.();
                }}
                className={`flex min-h-7 items-center gap-2 rounded-lg py-0.5 pl-4 pr-2 text-left text-[12px] md:min-h-5 md:h-5 md:py-0 md:text-[11.5px] md:leading-tight ${
                  tagFilter === tag ? "stitch-accent-soft" : "hover:opacity-80"
                }`}
              >
                <span
                  className="h-px w-2 shrink-0"
                  style={{ backgroundColor: "var(--border)" }}
                  aria-hidden="true"
                />
                <span className="truncate">{tag}</span>
                {(tagCounts.get(tag) ?? 0) > 0 && (
                  <span className="stitch-tabular ml-auto shrink-0 text-[11px] md:text-[10.5px]" style={{ color: "var(--muted)" }}>
                    {tagCounts.get(tag)}
                  </span>
                )}
              </button>
            ))}
            {allTags.length === 0 && (tagsKnown || foldersLoaded) && (
              <span className="px-2.5 py-1 text-[12px]" style={{ color: "var(--muted)" }}>
                {t("note.noTags")}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 휴지통: 카드를 끌어다 놓으면 삭제(휴지통 이동)된다. 누르면 휴지통도 열린다.
          On a phone the drawer covers the list, so nothing can be dragged onto it anyway: the
          drawer instance (`onClose` is only passed there) is a plain menu row reading "휴지통",
          while the desktop column keeps the dashed drop zone ("여기로 끌면 휴지통"). */}
      <div className="mt-auto pt-1.5">
        <div
          {...trashDropProps}
          data-drop-trash="1"
          data-trash-drawer={drawer ? "1" : "0"}
          role="button"
          tabIndex={0}
          onClick={() => {
            // A press is the same intention as a drop: look at (and restore from) the trash.
            void openTrash();
            onClose?.();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            void openTrash();
            onClose?.();
          }}
          className={`flex min-h-6 cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-0.5 transition-colors md:min-h-6 ${
            drawer ? "border-transparent text-[13px] hover:bg-white/5" : "border-dashed text-[12px]"
          } ${dropTrash ? "ring-1 ring-red-400" : ""}`}
          style={{
            borderColor: dropTrash ? "var(--error-text)" : drawer ? "transparent" : "var(--border)",
            backgroundColor: dropTrash ? "rgba(248,113,113,0.12)" : "transparent",
            color: dropTrash ? "var(--error-text)" : drawer ? undefined : "var(--muted)",
          }}
          title={drawer ? t("trash.menu") : t("drag.trashHint")}
        >
          <Trash2 className="size-3.5 shrink-0" />
          <span className="truncate">{dropTrash ? t("drag.dropTrash") : drawer ? t("trash.menu") : t("drag.trashHint")}</span>
          {typeof trashCount === "number" && Number.isFinite(trashCount) && (
            <span
              className="stitch-tabular ml-auto shrink-0 pr-1 text-[12px] md:text-[11px]"
              style={{ color: "var(--muted)" }}
              data-trash-count={trashCount}
            >
              {trashCount}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
