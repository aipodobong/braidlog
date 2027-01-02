/**
 * The workspace controller: every piece of state, every effect and every handler the shell needs.
 * `App` keeps the layout and the routing decision; this keeps the session.
 *
 * The action groups that only read state now live next door: `workspace/useCollabSurfaces`
 * (invites, tokens, trash, history), `workspace/useEditorActions` (the markdown toolbar) and
 * `workspace/useToasts` (the toast). The state itself, and the order of the effects that
 * paint it, stay here.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent } from "react";
import { createTranslator, isLocaleLoaded, loadLocale, type Locale } from "../i18n";
import { insertBlockText, insertText, isImageOnlyMarkdown, type EditorKind } from "../lib/editor";
import { wrapHtmlAsSandboxBlock } from "../lib/html-sandbox-core";
import { syncFileAuthCookie } from "../lib/file-auth-cookie";
import { ImageUploadRejected, guardInlineImageBytes, guardInlineImageFile, imageRejectMessageKey, inlineImageMime, type InlineImageReject } from "../lib/image-upload-guard";
import { compressImage, formatBytes } from "../lib/image-compress";
import { convertHtmlToMarkdown } from "../lib/clip/html-to-markdown";
import {
  dropDataImages,
  escapeRegExp,
  imagePlaceholder,
  proxyImageUrl,
  replacePendingToken,
  rewriteExternalImagesToProxy,
  supportsImageSrc,
} from "../lib/clip/clip-core";
import {
  appendMarkdownImages,
  htmlHasImage,
  htmlHasProse,
  imageFilesFromDataTransfer,
  imageNameFromUrl,
  imageUrlsFromUriList,
  isImageFile,
} from "../lib/draft-images";
import { handleBackPop } from "../lib/back-stack";
import { clearPendingPreview, registerPendingPreview } from "../lib/pending-previews";
import { runClipUploads } from "../lib/clip/upload-queue";
import { commentContent, fitsCommentContent } from "../lib/comment-photos";
import {
  animateBodyIn,
  animateDetailIn,
  animateFade,
  animateIn,
  animatePopover,
  applyMotionSetting,
  EASE_PRIMARY,
  paneDuration,
  readMotionSetting,
  type MotionSetting,
} from "../lib/motion";
import { actorKind } from "../lib/actor";
import { RUNNING_BUILD_SHA, fetchServerBuildSha, decideUpdate, clearAutoReloadGuard } from "../lib/app-update";
import { clearReaderData, remembered, saveSession, sessionToken, stored, store } from "../lib/session-store";
import { clearEditRecovery, recoveryForNote } from "../lib/edit-recovery";
import { beginDraftGroup, endDraftGroup, getDraftText, setDraftText, type DraftWriteMode } from "../lib/draft-store";
import { getDraftSelectionGlobal, getEditSelectionGlobal, setDraftSelectionGlobal, setEditSelectionGlobal } from "../lib/edit-selection-bridge";
import { clearAvatarMap, loadAvatars } from "../lib/avatars";
import { avatarActorList } from "../lib/avatar-actors";
import { notePath, noteTargetFromLocation, noteTargetFromUrl, type NoteLinkTarget } from "../lib/note-link";
import { headingsOf, previewSummary, readInviteToken, stripWikiMarks } from "../lib/note-utils";
import { useNoteCache } from "./useNoteCache";
import { listCacheKey, useListCache } from "./useListCache";
import {
  defaultFeedCacheKeys,
  normalizeSummary,
  readBootState,
  summaryCacheKey,
} from "./boot-feed";
import {
  matchesListText,
  sortParams,
  type ActivityListBody,
  type FolderListBody,
  type ListPageBody,
  type SortOrder,
  type TagListBody,
  type WorkspaceSummary,
} from "./workspace/list-types";
import { useCollabSurfaces } from "./workspace/useCollabSurfaces";
import { useEditorActions } from "./workspace/useEditorActions";
import { useToasts } from "./workspace/useToasts";
import type {
  ActivityRow,
  CommentsFetch,
  CommentRow,
  FolderRow,
  HistoryRow,
  MarkdownWarning,
  MemoDetail,
  MemoSummary,
  ShareState,
  ReadUploadPreview,
  Role,
  TokenRow,
  TrashRow,
  ViewScope,
  VisibilityFilter,
} from "../types";

// Unique ids for images that are still uploading (`pending://<id>` placeholders and previews).
let imageJobSeq = 0;
function nextImageJobId(prefix: string): string {
  imageJobSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${imageJobSeq.toString(36)}`;
}

export type ShareInfo = { visibility?: MemoSummary["visibility"]; shared: boolean; token?: string; path?: string; expires_at?: string | null; expired?: boolean; suspended?: boolean; needs_reapproval?: boolean; withheld?: boolean };
export type ShareExpiry = { expires_in_days: number } | { expires_at: null };

async function readShareInfo(res: Response): Promise<ShareInfo | null> {
  if (!res.ok) return null;
  const data = (await res.json()) as Partial<ShareInfo> & { share_state?: ShareState; ok?: boolean };
  if (!data || data.ok === false) return null;
  const shared = data.share_state === undefined ? data.shared
    : data.share_state === "public" ? true : data.share_state === "private" ? false : null;
  return typeof shared === "boolean" ? { shared, visibility: data.visibility, token: data.token, path: data.path, expires_at: data.expires_at, expired: data.expired,
    suspended: data.suspended, needs_reapproval: data.needs_reapproval, withheld: data.withheld } : null;
}

// Browser timers overflow after about 24 days. Recheck long deadlines and
// recompute the remaining time after a suspended tab wakes up.
function atExpiry(iso: string, expire: () => void) {
  const deadline = Date.parse(iso);
  if (!Number.isFinite(deadline)) return;
  let timer: number;
  const check = () => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) expire();
    else timer = window.setTimeout(check, Math.min(remaining, 2_147_483_647));
  };
  check();
  return () => window.clearTimeout(timer);
}

function shareStateOf(shared?: boolean | null): ShareState {
  return typeof shared === "boolean" ? (shared ? "public" : "private") : "unknown";
}

export function useWorkspace() {
  const [locale, setLocale] = useState<Locale>(() => (stored("sn2.locale") as Locale) || "ko");
  // ja/zh/es live in lazy locale chunks (2026-12-25 bundle diet): fetch the table on first use and
  // re-render once it lands. en/ko are already in the entry bundle, so the default never waits.
  const [, setLocaleEpoch] = useState(0);
  useEffect(() => {
    if (isLocaleLoaded(locale)) return;
    let alive = true;
    void loadLocale(locale)
      .then(() => {
        if (alive) setLocaleEpoch((n) => n + 1);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [locale]);
  const t = createTranslator(locale);

  const [theme, setTheme] = useState<string>(() => stored("sn2.theme") || "midnight-indigo");
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  // App motion setting (default "on"): "on" plays the full motion even when the OS asks for
  // reduced motion, "fade" is a 150ms crossfade, "system" follows the OS setting.
  const [motion, setMotionState] = useState<MotionSetting>(() => readMotionSetting());
  const setMotion = (next: MotionSetting) => {
    setMotionState(next);
    applyMotionSetting(next);
  };
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [accountSub, setAccountSub] = useState<"none" | "lang" | "theme" | "motion">("none");

  const [token, setToken] = useState<string>(sessionToken);
  useEffect(() => {
    syncFileAuthCookie(token, remembered(token));
  }, [token]);
  // Batch 8-D: the snapshot this reader's last visit wrote, read here — synchronously, inside the
  // first render — so the feed's first card does not wait for an effect and, through it, for
  // `/api/v1/query`. `token` is empty on the sign-in screen, and that read returns nothing.
  const [boot] = useState(() => readBootState(token));
  // Password change dialog (the only credential a person manages from inside the app).
  const [pwOpen, setPwOpen] = useState(false);
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNext, setPwNext] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  // Drag & drop: a note card carried onto a sidebar folder, or onto the trash.
  const [dragMemoId, setDragMemoId] = useState<string | null>(null);
  const [dropFolder, setDropFolder] = useState<string | null>(null);
  const [dropTrash, setDropTrash] = useState(false);
  // Share link dialog for the open note.
  const [shareOpen, setShareOpen] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareInfo, setShareInfo] = useState<ShareInfo | null>(null);
  const [detailShareState, setDetailShareState] = useState<ShareState>("unknown");
  const shareReqRef = useRef(0);
  // A failed share-status read is its own state: treating it as `shared: false` told the reader
  // their note was private when the server had simply not answered.
  const [shareState, setShareState] = useState<"loading" | "ready" | "error">("loading");
  // Comment attachments (small photos live inline as data URIs — no bucket needed).
  const [commentAttachBusy, setCommentAttachBusy] = useState(false);
  // Photos attached to the next comment. They live beside the text instead of inside it, so the
  // textarea never shows a 200 KB data URI.
  const [commentImages, setCommentImages] = useState<string[]>([]);
  const [commentDropHot, setCommentDropHot] = useState(false);
  // The comment this reply is being written for (one-level threads): the banner above the
  // comment box reads `↪ @author님에게 답글 작성 중` and the next post sends `parent_id`.
  const [commentReplyTo, setCommentReplyTo] = useState<CommentRow | null>(null);
  // Motion targets and the share link's "copied" flag.
  const [shareCopied, setShareCopied] = useState(false);
  const sharePanelRef = useRef<HTMLDivElement | null>(null);
  const pwPanelRef = useRef<HTMLDivElement | null>(null);
  const detailPaneRef = useRef<HTMLDivElement | null>(null);
  const drawerOverlayRef = useRef<HTMLDivElement | null>(null);
  const toastRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<"list" | "gallery">(
    () => (stored("sn2.view") as "list" | "gallery") || "list",
  );

  const [items, setItems] = useState<MemoSummary[]>(() => boot.feed?.items ?? []);
  const [allItems, setAllItems] = useState<MemoSummary[]>(() => boot.feed?.items ?? []);
  // Sidebar count: not seeded from the boot snapshot — the cached number is yesterday's truth,
  // and a count that starts wrong then corrects itself read as a defect (2026-12-23 gate). The
  // note cards still paint from the snapshot; the sidebar's numbers wait for a fresh answer.
  const [workspaceTotal, setWorkspaceTotal] = useState<number | null>(null);
  // A painted snapshot is not a loading list: the skeleton belongs to a reader with nothing to
  // show, and this one has their last page on screen from the first frame.
  const [listLoading, setListLoading] = useState(() => boot.feed === null);
  // The view key (`JSON.stringify([q, scope, folder, actor, tag, sort])`) the last settled answer
  // belongs to. A filter/search change makes it stale at once, so the toolbar chip can say
  // "검색 중" instead of printing the previous view's total for a frame (gate P3: 75건 flicker).
  const [listSettledKey, setListSettledKey] = useState<string | null>(null);
  const [listError, setListError] = useState<"auth" | "error" | null>(null);
  const [totalNotes, setTotalNotes] = useState(() => boot.feed?.total ?? 0);
  const [nextCursor, setNextCursor] = useState<string | null>(() => boot.feed?.nextCursor ?? null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [search, setSearch] = useState("");
  const [searchText, setSearchText] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  // The feed's order: the four the API supports, remembered per device. `recent` is the default
  // (pinned first, then newest update) and sends no parameter; the other three go to the
  // whitelisted `sort_by`/`order` on `/query`.
  // The boot read already resolved it (`readStoredSort`), so the picker and the painted snapshot
  // can never disagree about which order the first page is in.
  const [sortOrder, setSortOrderState] = useState<SortOrder>(() => boot.sort);
  // #12: tags come from the whole workspace, not from the one page of notes the list has loaded.
  const [globalTags, setGlobalTags] = useState<Array<{ tag: string; count: number }>>([]);
  // True once a `/tags` answer (or a 304) has landed for the current scope: until then the sidebar
  // knows the tags of the loaded page only, and must not print that number as the workspace's.
  const [tagsLoaded, setTagsLoaded] = useState(false);
  // The workspace's own totals (`/api/v1/summary`): notes, tags and actors in one batched read.
  // `summaryLoaded` is what the chrome checks before painting a count — a number that starts wrong
  // and corrects itself reads as a bug, so the first frames show a dash instead.
  const [summary, setSummary] = useState<WorkspaceSummary | null>(null);
  // False until a fresh `/summary` (or a 304 confirming the cached copy) answers: the chrome shows
  // a dash, never a cached number that may be a day old.
  const [summaryLoaded, setSummaryLoaded] = useState(false);
  // Organisation: folder tree, pinned/archived/activity views, actor filter.
  const [visibilityFilter, setVisibilityFilterState] = useState<VisibilityFilter>("public");
  const [scope, setScope] = useState<ViewScope>("all");
  const [folders, setFolders] = useState<FolderRow[]>([]);
  // True once the first `/folders` answer (or a 304 for a cached one) has landed: the sidebar
  // must not say "폴더가 없습니다" while it is still asking, which read as a broken tree.
  const [foldersLoaded, setFoldersLoaded] = useState(false);
  const [folderPaths, setFolderPaths] = useState<string[]>([]);
  const [folderFilter, setFolderFilter] = useState<string | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<string[]>([]);
  const [actorFilter, setActorFilter] = useState<string | null>(null);
  const [activityRows, setActivityRows] = useState<ActivityRow[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  // C1: the document the reader asked to preview (note attachment or the viewer-test page).
  const [docPreview, setDocPreview] = useState<{ url: string; name: string } | null>(null);
  // The viewer-test page is a route (`/viewer-test`), not a modal, so leaving it is a navigation.
  // Reading `window.location.pathname` once at render made the flag stick for the life of the
  // tab: every sidebar press after it only changed React state, the URL stayed `/viewer-test`,
  // and the viewer kept the screen (live report "문서뷰어테스트 눌렀다가 다른것 누르면 먹통").
  const viewerTestPath = () =>
    typeof window !== "undefined" && window.location.pathname.replace(/\/+$/, "") === "/viewer-test";
  const [viewerTestRoute, setViewerTestRoute] = useState<boolean>(viewerTestPath);
  const [historyDiff, setHistoryDiff] = useState(false);
  const [inviteExpiry, setInviteExpiry] = useState<number>(0);
  const [keepOriginal, setKeepOriginal] = useState(false);
  const [composerFolder, setComposerFolder] = useState("");
  const [composerTab, setComposerTab] = useState<"write" | "preview">("write");
  const [editFolder, setEditFolder] = useState("");
  // The folder as it was when editing started, so a reload knows whether the user typed their own
  // value (keep it) or never touched it (adopt whatever the newest version says).
  const [editFolderBase, setEditFolderBase] = useState("");
  const [editorTab, setEditorTab] = useState<"write" | "preview">("write");
  // Picker, paste/drop and card replacement can overlap.
  const [uploadCount, setUploadCount] = useState(0);
  const uploading = uploadCount > 0;
  const setUploading = (busy: boolean) => setUploadCount((count) => count + (busy ? 1 : -1));
  // Pictures pasted or dropped on the read view while they compress/upload: the local previews
  // painted at the end of the note until the save lands. Cleared per job when it settles.
  const [readUploadPreviews, setReadUploadPreviews] = useState<ReadUploadPreview[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemoDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<"notfound" | "error" | null>(null);
  // The composer's text and the inline editor's body live outside React (`lib/draft-store`): they
  // used to be state at this root, so every keystroke — and every chunk of a long paste — repainted
  // the sidebar tree, the 40-card list and the modals. Only the textarea subscribes now; the
  // handlers below read the store when they run, so an async reply writes over what was typed.
  const setDraft = (next: string | ((prev: string) => string), mode: DraftWriteMode = "record") => setDraftText("draft", next, mode);
  const [submitting, setSubmitting] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  // Optimistic until `/health` answers: the attach button used to sit disabled for the first
  // frames of every load (2026-12-23 gate P3). If the deployment has no blob store the health
  // answer flips it off; a click before that simply gets the server's ERR|blob_not_configured.
  const [blobEnabled, setBlobEnabled] = useState(true);

  // Mobile drawer swipe state (zero flash on close)
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const swipeRef = useRef<{ x: number; y: number; active: boolean | null }>({ x: 0, y: 0, active: null });
  const detailReqRef = useRef(0);
  // The note currently painted (kept readable from async read-view uploads).
  const detailNowRef = useRef<MemoDetail | null>(null);
  useEffect(() => {
    detailNowRef.current = detail;
  }, [detail]);
  // Read-view image save queue: one paste/drop at a time, so the second image never races the
  // version the first one just wrote. Each task reads the latest cached detail at its turn.
  const readUploadChainRef = useRef<Promise<void>>(Promise.resolve());
  const readPreviewUrlsRef = useRef<Map<string, string>>(new Map());
  const lastDetailFetchRef = useRef<{ id: string; at: number } | null>(null);
  // Which `/query` answer owns the list. A filter, a search or a scope change issues a new
  // request; the older one may still be on the wire, and its rows must not overwrite the newer
  // answer (the classic "click All notes, see the tag's page arrive last" bug).
  const listReqRef = useRef(0);
  // The view whose rows are on screen right now (the boot snapshot is the untouched feed).
  // When a background revalidation of this same view fails, the rows stay instead of being
  // replaced by the error card (`— / N` + `다시 시도`): only a view with nothing to show errors.
  const listShownKeyRef = useRef<string | null>(
    boot.feed ? JSON.stringify(["", "all", null, null, null, boot.sort, null]) : null,
  );
  // The search box's timer and the list's own request. Typing schedules one request; pressing
  // Enter used to fire a second one for the same words (the debounce kept running after the
  // press), so one search cost two `/query` calls — the report measured them back to back
  // (742ms + 1,210ms). A single trigger and an `AbortController` mean the words are asked once and
  // the older answer cannot land on top of the newer one.
  const searchTimerRef = useRef<number | null>(null);
  const listAbortRef = useRef<AbortController | null>(null);
  const cancelSearchTimer = () => {
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
  };
  // The filters the list on screen was actually loaded with (`loadList` may be called with
  // options that differ from state). `loadMore` reads the next page for *that* list, and only
  // that list may append to the workspace totals.
  const listQueryRef = useRef<{
    q: string;
    scope: ViewScope;
    visibility?: VisibilityFilter;
    folder: string | null;
    actor: string | null;
    tag: string | null;
    sort: SortOrder;
  }>({ q: "", scope: "all", folder: null, actor: null, tag: null, sort: "recent" });
  // Which `/tags` answer the sidebar may paint: a scope change issues a new request while the
  // older one is still in the air, and the late answer used to describe the wrong folder.
  const tagsReqRef = useRef(0);
  // One flag press at a time: a double tap used to send the same pin/archive/checklist write twice.
  const memoFlagBusyRef = useRef(false);
  const taskBusyRef = useRef(false);
  // #16: which note the pane is actually showing. An async answer (history, reload-latest) that
  // comes back after the user moved to another note is discarded instead of repainting that note.
  const openNoteIdRef = useRef<string | null>(null);
  // The search term the screen is on, readable from a callback that was created in an earlier
  // render: a save that answered 300 ms later used to reload the list with the term that was on
  // screen when the button was pressed, not the one the reader has since typed.
  const searchTermRef = useRef(search);
  // Kept in an effect rather than assigned during render: a render React throws away must not
  // leave the ref pointing at a term the screen never showed.
  useEffect(() => {
    searchTermRef.current = search;
  }, [search]);
  // One PUT per press: a double tap used to send the same save twice, and the second one raced
  // the version the first one had already written.
  const editSavingRef = useRef(false);
  // The session's note cache (bodies, discussion, prefetch, 304 revalidation). It also drops
  // everything when the credential changes, because a different reader is a different session.
  const cache = useNoteCache(token);
  const { readDetail, readComments, prefetchDetail, rememberComments, warmTopNotes } = cache;
  // The list surfaces' snapshot cache: the note list, the folder tree, the tag counts and the
  // activity feed paint from the last answer in 0 ms and revalidate behind it with If-None-Match.
  const listCache = useListCache(token);

  // True while the pane shows a note whose body has not arrived yet (title/actor from the list).
  const [detailBodyPending, setDetailBodyPending] = useState(false);
  // The list row behind a pending pane: its L0 summary fills the body area until the text lands.
  const [detailPreview, setDetailPreview] = useState<{ title: string; summary: string } | null>(null);
  const detailContentRef = useRef<HTMLDivElement | null>(null);
  // Comments: the list container is faded as one piece when (and only when) it lands late.
  const commentsFadeRef = useRef<HTMLDivElement | null>(null);
  const commentsInstantRef = useRef(true);
  const commentsFadedRef = useRef(false);
  // A comment notification lands with `#comments`: the section only exists once the note body
  // is on screen, so the request waits here until then and scrolls/focuses it once.
  const pendingCommentsScrollRef = useRef(false);
  const [commentsScrollTick, setCommentsScrollTick] = useState(0);

  // Outline resizer on desktop
  const [outlineWidth, setOutlineWidth] = useState<number>(() => Number(stored("sn2.outlineW")) || 240);
  const mainRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // The open document preview (`docPreview`) is an overlay layer like every other dialog: its
  // history entry and Back handling come from `lib/back-stack` (registered in App), so Back
  // closes the viewer before it closes the note underneath it without a private pushState.

  // AI Insight, Wikilink preview, Delete confirm, Stats & Import modals
  const [insightMd, setInsightMd] = useState("");
  // The version the shown insight was generated from; `detail.version` moving past it is what
  // marks the insight stale ("본문이 바뀌었습니다").
  const [insightVersion, setInsightVersion] = useState<number | null>(null);
  const [insightUpdatedAt, setInsightUpdatedAt] = useState<string | null>(null);
  const [insightLoading, setInsightLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const setEditDraft = (next: string | ((prev: string) => string), mode: DraftWriteMode = "record") => setDraftText("edit", next, mode);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // Batch 9-D: the non-blocking remarks the server sent back with a write, kept per note so the
  // note's own pane can show them and a dismissed note stays dismissed after a reload of the list.
  const [noteWarnings, setNoteWarnings] = useState<Record<string, MarkdownWarning[]>>({});
  const rememberWarnings = (memoId: string, warnings: unknown) => {
    const rows = Array.isArray(warnings) ? (warnings as MarkdownWarning[]).filter((row) => row && typeof row.line === "number") : [];
    setNoteWarnings((prev) => {
      if (rows.length === 0) {
        if (!(memoId in prev)) return prev;
        const next = { ...prev };
        delete next[memoId];
        return next;
      }
      return { ...prev, [memoId]: rows };
    });
  };
  const dismissWarnings = (memoId: string) =>
    setNoteWarnings((prev) => {
      if (!(memoId in prev)) return prev;
      const next = { ...prev };
      delete next[memoId];
      return next;
    });
  // R1/#14: what the user had typed when a 409 arrived, kept next to the version that won.
  const [editConflict, setEditConflict] = useState<{
    baseVersion?: number;
    draft: string;
    latest: string;
    folderMine: string;
    folderTheirs: string;
  } | null>(null);
  const [wikiPreview, setWikiPreview] = useState<{ title: string; summary: string } | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsRows, setStatsRows] = useState<Array<{ agent_id: string; calls: number; res_bytes: number }>>([]);
  const [importOpen, setImportOpen] = useState(false);
  // 아바타 설정: one face per person and agent (a modal, because it edits everyone's picture).
  const [avatarsOpen, setAvatarsOpen] = useState(false);
  const [hideEmptyUncategorized, setHideEmptyUncategorized] = useState(() => stored("sn2.hideEmptyUncategorized") === "1");

  // Collaboration & admin surfaces: who am I, invites, trash, history, comments.
  const [myRole, setMyRole] = useState<Role | null>(null);
  // The signed-in person's username (null for an agent token, which has no username).
  const [myName, setMyName] = useState<string | null>(null);
  // The token's own actor id (`owner-node`, `demo-visitor`, `podobong`): the profile picture is
  // drawn from it, so it is the same face the bylines use rather than the word "사람".
  const [myActorId, setMyActorId] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  // An invitation can be for a person (a link they sign in with) or for an agent (a prompt with
  // the token). It used to be pinned to "agent", so a human link could never be created.
  const [inviteKind, setInviteKind] = useState<"human" | "agent">("agent");
  const [inviteName, setInviteName] = useState("");
  const [inviteRole, setInviteRole] = useState<Role>("write");
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteMsg, setInviteMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [inviteOutput, setInviteOutput] = useState("");
  const [inviteShare, setInviteShare] = useState<{ url: string; text: string } | null>(null);
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [tokensLoading, setTokensLoading] = useState(false);
  const [tokensError, setTokensError] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [trashRows, setTrashRows] = useState<TrashRow[]>([]);
  const [trashBusy, setTrashBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRows, setHistoryRows] = useState<HistoryRow[]>([]);
  const [historyCurrent, setHistoryCurrent] = useState<number | null>(null);
  const [historyPick, setHistoryPick] = useState<string | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [comments, setComments] = useState<CommentRow[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState(false);
  const [commentDraft, setCommentDraft] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const [updateReady, setUpdateReady] = useState(false);
  const commentFileRef = useRef<HTMLInputElement | null>(null);
  // The toast and its timer: one owner, so a second message cannot be cut short by the
  // first one's timeout.
  const { toast, toastAction, setToast, setToastAction, toastTimerRef, showToast, dismissToast } = useToasts();
  // Bumped on every sign-out (and rejected credential): the shell is remounted under this key, so
  // no component-local state from the previous reader survives into the next session.
  const [sessionKey, setSessionKey] = useState(0);
  const [statsError, setStatsError] = useState<"forbidden" | "error" | null>(null);

  // Markdown toolbar (composer + inline editor): cursors, uploads and fullscreen.
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const toolbarFileRef = useRef<HTMLInputElement>(null);
  const [toolbarTarget, setToolbarTarget] = useState<EditorKind>("draft");
  const [composerFull, setComposerFull] = useState(false);
  const [editorFull, setEditorFull] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    const chrome = document.querySelector('meta[name="theme-color"]');
    if (chrome) chrome.setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
    store("sn2.theme", theme);
  }, [theme]);

  useEffect(() => {
    // Stamp the stored motion setting on <html> (the inline script does this before paint; this
    // keeps it in sync when the app mounts on a document that skipped the inline script).
    applyMotionSetting(motion);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
    store("sn2.locale", locale);
  }, [locale]);


  /**
   * Which keys stay open, top-most first, and how it closes.
   *
   * The list is rebuilt every render and read by one key listener; keeping it in a ref lets the
   * listener stay attached once while always seeing the current screen. One `Esc` closes only
   * the top-most surface — with the lightbox over the history dialog it used to close both, and
   * the focus went back to a control that had gone with it.
   */
  const escLayersRef = useRef<Array<() => void>>([]);
  {
    const close: Array<() => void> = [];
    // Highest z-order first, then the dialogs, then the inline full-screen modes, then the
    // menus, the mobile drawer, the search bar and finally the stats screen.
    if (lightbox) close.push(() => setLightbox(null));
    if (docPreview) close.push(() => setDocPreview(null));
    if (deleteOpen) close.push(() => setDeleteOpen(false));
    if (shareOpen) close.push(() => setShareOpen(false));
    if (pwOpen) close.push(() => setPwOpen(false));
    if (inviteOpen) close.push(() => setInviteOpen(false));
    if (trashOpen) close.push(() => setTrashOpen(false));
    if (historyOpen) close.push(() => setHistoryOpen(false));
    if (importOpen) close.push(() => setImportOpen(false));
    if (avatarsOpen) close.push(() => setAvatarsOpen(false));
    if (wikiPreview !== null) close.push(() => setWikiPreview(null));
    if (composerFull) close.push(() => setComposerFull(false));
    if (editorFull) close.push(() => setEditorFull(false));
    if (themeMenuOpen) close.push(() => setThemeMenuOpen(false));
    if (accountMenuOpen || accountSub !== "none") {
      close.push(() => {
        setAccountMenuOpen(false);
        setAccountSub("none");
      });
    }
    if (drawerOpen) close.push(() => setDrawerOpen(false));
    if (searchOpen) close.push(() => setSearchOpen(false));
    if (statsOpen) close.push(() => setStatsOpen(false));
    escLayersRef.current = close;
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // These overlays were only closable by their buttons or the backdrop; a keyboard user who
      // tabbed off the button (or a phone with a hardware keyboard) had no way out with Esc.
      const top = escLayersRef.current[0];
      if (top) top();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const authHeaders = () => ({
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    "Content-Type": "application/json",
  });

  /** A public share page must not wake the workspace's own read routes behind it. */
  const publicShareRoute =
    typeof window !== "undefined" && /^\/p\/(?:shr_)?[A-Za-z0-9]+\/?$/.test(window.location.pathname);

  /**
   * One status code, one sentence. "연결을 확인하세요" for a 403 or a 413 told the person nothing
   * they could act on; each of these is a different thing to do next.
   */
  const statusMessage = (status: number, code?: string): string => {
    if (code === "page_trashed") return t("error.pageTrashed");
    if (code === "too_many_tags" || code === "tag_too_long" || code === "invalid_tags") return t("error.tagInvalid");
    if (status === 401) return t("error.unauthorized");
    if (status === 403) return t("error.forbidden");
    if (status === 404) return t("error.notFound");
    if (status === 409) return t("note.editConflict");
    if (status === 413) return t("error.tooLarge");
    if (status === 429) return t("login.throttled");
    if (status === 503) return t("error.unavailable");
    return t("error.loadFailed");
  };

  /**
   * Is this note gone from the workspace (trashed or purged)?
   *
   * A delete whose answer was not a 200 is only a refusal until the server says the note is no
   * longer there: the live workspace answered a delete that really trashed the note with 409, and
   * the reader was left with a conflict message over a note that had gone to the trash.
   */
  const pageGone = async (id: string): Promise<boolean> => {
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(id)}`, { headers: authHeaders() });
      // 404 is the server's "not here". A network error or a 5xx is not evidence that it left,
      // so the caller keeps the note on screen and says what failed instead.
      return res.status === 404;
    } catch {
      return false;
    }
  };

  /**
   * A rejected credential ends the session everywhere, not just on the list: reset the reader's
   * surfaces and let the shell show the sign-in door again.
   */
  const noteUnauthorized = (res: Response): boolean => {
    if (res.status !== 401 || demoMode) return false;
    window.dispatchEvent(new CustomEvent("sn2-unauthorized"));
    return true;
  };

  // --- Overlay accessibility: one place for focus trapping, scroll lock and Esc ----------------
  // A dialog that lets Tab wander into the page behind it is unusable with a keyboard, and a
  // sheet that leaves the list scrolling under it feels broken on a phone.
  const dialogOpen =
    deleteOpen || wikiPreview !== null || shareOpen || pwOpen || inviteOpen || trashOpen ||
    historyOpen || importOpen || avatarsOpen || lightbox !== null || drawerOpen || docPreview !== null;
  useEffect(() => {
    if (!dialogOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const container = (): HTMLElement | null => {
      const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
      if (dialogs.length > 0) return dialogs[dialogs.length - 1];
      return document.querySelector<HTMLElement>(".stitch-sidebar");
    };
    const focusables = (root: HTMLElement): HTMLElement[] =>
      [...root.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )].filter((el) => el.offsetParent !== null || el === document.activeElement);

    // Move the first focus into the overlay (so Esc/Tab start there, not in the page behind),
    // and give it back to the control that opened it when the overlay closes.
    const opener = document.activeElement as HTMLElement | null;
    const active = document.activeElement;
    const root = container();
    if (root && !root.contains(active)) {
      const first = focusables(root)[0];
      first?.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const node = container();
      if (!node) return;
      const items = focusables(node);
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      if (!node.contains(current)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && current === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [dialogOpen]);

  /** The list row (or activity row) as a detail shape: title, folder, actor and version at 0ms. */
  const shellFor = (id: string): MemoDetail | null => {
    const row = items.find((i) => i.id === id) ?? allItems.find((i) => i.id === id);
    if (row) {
      return {
        id: row.id,
        visibility: row.visibility,
        title: row.title,
        content_md: "",
        version: row.version,
        last_actor: row.last_actor,
        actor_kind: row.actor_kind,
        updated_at: row.updated_at,
        folder: row.folder ?? "",
        pinned: Boolean(row.pinned),
        status: row.status,
      };
    }
    const act = activityRows.find((r) => r.memo_id === id);
    if (act) {
      return {
        id: act.memo_id,
        title: act.title,
        content_md: "",
        version: act.version ?? 0,
        last_actor: act.actor,
        actor_kind: act.actor_kind,
        updated_at: act.created_at,
        folder: "",
        pinned: false,
        status: "normal",
      };
    }
    return null;
  };

  /** The L0 summary under a pending title, without the title repeated at its head. */
  const summaryOf = (id: string): string => {
    const row = items.find((i) => i.id === id) ?? allItems.find((i) => i.id === id);
    if (!row) return "";
    const raw = stripWikiMarks((row.summary_l0 ?? "").trim());
    return previewSummary(raw, row.title ?? "");
  };

  /** Two reads of the same note: does the screen already show this? */
  const sameDetail = (a: MemoDetail, b: MemoDetail): boolean =>
    a.id === b.id &&
    a.expires_at === b.expires_at &&
    a.share_state === b.share_state &&
    a.visibility?.blog === b.visibility?.blog &&
    a.visibility?.link === b.visibility?.link &&
    a.version === b.version &&
    a.content_md === b.content_md &&
    a.title === b.title &&
    a.folder === b.folder &&
    a.pinned === b.pinned &&
    a.status === b.status &&
    a.updated_at === b.updated_at &&
    a.last_actor === b.last_actor &&
    (a.insight_md ?? "") === (b.insight_md ?? "") &&
    (a.insight_version ?? null) === (b.insight_version ?? null);

  const loadList = async (
    q = searchTermRef.current,
    opts?: { scope?: ViewScope; visibility?: VisibilityFilter; folder?: string | null; actor?: string | null; tag?: string | null; sort?: SortOrder },
  ) => {
    // Any list the reader navigates to replaces the viewer-test page.
    leaveViewerTest();
    const wantedScope = opts?.scope ?? scope;
    const visibility = wantedScope === "shared" ? opts?.visibility ?? visibilityFilter : undefined;
    const wantedFolder = opts?.folder !== undefined ? opts.folder : folderFilter;
    const wantedActor = opts?.actor !== undefined ? opts.actor : actorFilter;
    if (wantedScope === "activity") {
      await loadActivity();
      return;
    }
    if (wantedScope === "graph") return;
    // The tag is resolved here (not from state later) so a caller that clears the filter can
    // pass `{ tag: null }` and be sure the request does not carry the old tag.
    const wantedTag = opts?.tag !== undefined ? opts.tag : tagFilter;
    const wantedSort = opts?.sort ?? sortOrder;
    // What the reader is asking to see: a failure may keep the rows already shown only when
    // this is the same view they belong to (a filter change has nothing to show yet).
    const viewKey = JSON.stringify([q.trim(), wantedScope, wantedFolder, wantedActor, wantedTag, wantedSort, visibility]);
    const sameViewShown = listShownKeyRef.current === viewKey;
    // Which `/query` answer owns the list. A filter, a search or a scope change issues a new
    // request; the older one may still be on the wire, and its rows must not overwrite the newer
    // answer (the classic "click All notes, see the tag's page arrive last" bug).
    const reqId = ++listReqRef.current;
    listQueryRef.current = { q, visibility, scope: wantedScope, folder: wantedFolder, actor: wantedActor, tag: wantedTag, sort: wantedSort };
    // One snapshot per (search, scope, visibility, folder, actor, tag, sort). A search answer is per-keystroke and
    // stays on the network; every scope the reader lands on is cached.
    const snapshotKey = q.trim()
      ? null
      : listCacheKey({ surface: "query", visibility, scope: wantedScope, folder: wantedFolder, actor: wantedActor, tag: wantedTag, sort: wantedSort });
    // 0ms paint: the list this reader last saw in this scope, drawn before the network answers.
    const snapshot = snapshotKey ? listCache.peek<ListPageBody>(snapshotKey) : null;
    // Only the whole live workspace teaches the chrome its totals: a cached archive/folder/tag
    // page must not paint "전체 0" over 73 notes.
    const teachesWorkspace =
      !q.trim() && !wantedTag && !wantedActor && wantedFolder === null && wantedScope === "all";
    if (snapshot) {
      setItems(snapshot.body.items);
      setTotalNotes(Number(snapshot.body.total ?? snapshot.body.items.length));
      setNextCursor(snapshot.body.next_cursor ?? null);
      if (teachesWorkspace) {
        setAllItems(snapshot.body.items);
        setWorkspaceTotal(Number(snapshot.body.total ?? snapshot.body.items.length));
      }
      setListError(null);
      setListLoading(false);
      listShownKeyRef.current = viewKey;
      setListSettledKey(viewKey);
    } else {
      setListLoading(true);
      // The previous view's settled key is not this view: the chip must not print its total.
      setListSettledKey((prev) => (prev === viewKey ? prev : null));
    }
    // Held outside `try` so the catch can tell a cancel from a failure.
    let controller: AbortController | null = null;
    try {
      const params = new URLSearchParams({ limit: "40" });
      if (q.trim()) params.set("q", q.trim());
      if (wantedScope === "archived") params.set("status", "archived");
      // "고정된 메모" is a server scope too, so the list holds exactly the pinned notes (and the
      // tag counts, asked for with the same filter, describe exactly that list).
      if (wantedScope === "pinned") params.set("pinned", "1");
      if (visibility) params.set("visibility", visibility);
      if (wantedFolder !== null) params.set("folder", wantedFolder);
      if (wantedActor) params.set("actor", wantedActor);
      // #12: the tag filter is a server-side scope, so it reaches notes past the first page.
      if (wantedTag) params.set("tag", wantedTag);
      // The order is the API's, not the browser's: `sort_by` is a whitelisted column and `order`
      // is asc/desc. `recent` sends nothing, so the default request stays as small as it was.
      const order = sortParams(wantedSort);
      if (order.sort_by) params.set("sort_by", order.sort_by);
      if (order.order) params.set("order", order.order);
      const headers: Record<string, string> = authHeaders();
      // The background pass costs a 304 when nothing moved, so the painted snapshot stays.
      if (snapshot?.etag) headers["If-None-Match"] = snapshot.etag;
      // One list request in flight: a newer filter, scope or search term cancels the one before it
      // at the browser, instead of leaving two answers to race for the screen.
      listAbortRef.current?.abort();
      controller = new AbortController();
      listAbortRef.current = controller;
      const res = await fetch(`/api/v1/query?${params.toString()}`, { headers, signal: controller.signal });
      // A newer request owns the screen now: this answer (an old filter, an old scope) is stale.
      if (reqId !== listReqRef.current) return;
      if (res.status === 304) {
        // Nothing moved: the painted snapshot is the answer. The chrome still needs its own pass
        // — a reload used to answer 304 for the list and stop here, so `/folders` was never even
        // asked and the sidebar sat empty (the live "폴더 없음" report).
        setListError(null);
        listShownKeyRef.current = viewKey;
        setListSettledKey(viewKey);
        if (!q.trim()) {
          void loadFolders();
          void loadTags({ scope: wantedScope, folder: wantedFolder, actor: wantedActor });
        }
        return;
      }
      if (res.status === 401 && demoMode && token !== "demo-public-readonly") {
        // A stale token in storage must not hide the public demo notes.
        signIn("demo-public-readonly");
        return;
      }
      if (res.status === 401) {
        // Distinguish "no/expired token" from "no notes yet" so the user is not sent
        // hunting for an empty workspace they cannot see.
        noteUnauthorized(res);
        setListError("auth");
        return;
      }
      if (!res.ok) {
        // A background revalidation can fail (5xx, 429, a proxy hiccup) while the last good page
        // is already on screen — the boot snapshot, or this session's own rows for this view.
        // Do not cover the list with the error card: keep what the reader is looking at, and
        // only a view that has nothing to show falls back to the retry card.
        if (!snapshot && !sameViewShown) setListError("error");
        return;
      }
      const data = (await res.json()) as ListPageBody;
      // A newer request owns the screen now: this answer (an old filter, an old scope) is stale.
      if (reqId !== listReqRef.current) return;
      const list = (data.items ?? []) as MemoSummary[];
      const tot = Number(data.total ?? list.length);
      // A row that moved on (another writer, another device) makes its cached body stale: drop it
      // so the next open paints the list row and fetches instead of showing yesterday's text.
      for (const row of list) {
        const cached = cache.detailOf(row.id);
        if (cached && cached.version !== row.version) cache.forgetDetail(row.id);
      }
      setItems(list);
      setTotalNotes(tot);
      // Keyset cursor from `/api/v1/query` (list mode): a workspace bigger than one page
      // keeps the rest one press away instead of silently ending at 40 notes.
      const nextCursor = data.next_cursor ?? null;
      setNextCursor(nextCursor);
      setListError(null);
      listShownKeyRef.current = viewKey;
      setListSettledKey(viewKey);
      // `allItems` feeds the sidebar's tag/actor counts and must stay the whole workspace: a
      // filtered page (search, tag, folder, actor) no longer overwrites it, or clearing a filter
      // would leave the chrome describing the filtered set. The archive and pinned scopes are
      // subsets too — reading them used to overwrite the workspace totals with 0 ("전체 0").
      if (!q.trim() && !wantedTag && !wantedActor && wantedFolder === null && wantedScope === "all") {
        setAllItems(list);
        setWorkspaceTotal(tot);
        // A fresh workspace page means something may have been written: the chrome's totals
        // (tags, actors, notes) come from one batched read, so a create or a delete is reflected
        // without counting the loaded page. A 304 answer skips this, because nothing moved.
        void loadSummary();
        // Keep the snapshot honest with the ETag it arrived with, so the next visit is a 304.
        if (snapshotKey) {
          listCache.put(snapshotKey, { items: list, total: tot, next_cursor: nextCursor }, res.headers.get("ETag"));
        }
      }
      // Fresh folder counts and tag counts keep the sidebar in step with edits made elsewhere.
      // A search never changes the workspace's folders or tags: asking for them on every
      // keystroke was two extra round trips per character.
      if (!q.trim()) {
        void loadFolders();
        // Same scope as the list above: the counts the sidebar prints are the counts a press
        // of that tag will list.
        void loadTags({ scope: wantedScope, folder: wantedFolder, actor: wantedActor });
      }
      // The five notes a thumb is most likely to hit next, fetched while the reader scans the list.
      if (!q.trim() && !wantedTag && reqId === listReqRef.current) warmTopNotes(list);
    } catch {
      // A cancelled request is not a failure: the request that replaced it owns the screen.
      if (controller?.signal.aborted) return;
      // Offline with a snapshot on screen: the list the reader last saw beats an empty one.
      if (reqId === listReqRef.current && !snapshot && !sameViewShown) setListError("error");
    } finally {
      if (reqId === listReqRef.current) setListLoading(false);
    }
  };

  const loadActivity = async () => {
    const key = listCacheKey({ surface: "activity", limit: 80 });
    // The feed paints from the last timeline, then revalidates behind it.
    const snapshot = listCache.peek<ActivityListBody>(key);
    if (snapshot) {
      setActivityRows(snapshot.body.items ?? []);
      setActivityError(false);
      setActivityLoading(false);
    } else {
      setActivityLoading(true);
    }
    setActivityError(false);
    const headers: Record<string, string> = authHeaders();
    if (snapshot?.etag) headers["If-None-Match"] = snapshot.etag;
    try {
      const res = await fetch("/api/v1/activity?limit=80", { headers });
      if (res.status === 304) return;
      if (res.status === 401) {
        noteUnauthorized(res);
        return;
      }
      if (!res.ok) {
        // Like the note list: a background revalidation that fails keeps the timeline already
        // painted from its snapshot instead of replacing it with the error card.
        if (!snapshot) setActivityError(true);
        return;
      }
      const data = (await res.json()) as ActivityListBody;
      const rows = (data.items ?? []) as ActivityRow[];
      listCache.put(key, { items: rows }, res.headers.get("ETag"));
      setActivityRows(rows);
    } catch {
      // #17: a failure is a state of its own — not the same as "no activity yet".
      // A painted snapshot is not a failure the reader needs to see.
      if (!snapshot) setActivityError(true);
    } finally {
      setActivityLoading(false);
    }
  };

  const loadFolders = async () => {
    const key = listCacheKey({ surface: "folders" });
    // 2026-12-25: the cached snapshot is not painted before the answer — its counts are the last
    // visit's numbers (the sidebar 117→153 flicker in the 2026-12-23 gate). It is kept for
    // If-None-Match and painted only when the server confirms it with a 304.
    const snapshot = listCache.peek<FolderListBody>(key);
    const headers: Record<string, string> = authHeaders();
    if (snapshot?.etag) headers["If-None-Match"] = snapshot.etag;
    try {
      const res = await fetch("/api/v1/folders", { headers });
      if (res.status === 304) {
        if (snapshot) {
          setFolders(snapshot.body.items ?? []);
          setFolderPaths(snapshot.body.paths ?? []);
        }
        setFoldersLoaded(true);
        return;
      }
      if (res.status === 401) {
        noteUnauthorized(res);
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as FolderListBody;
      listCache.put(key, { items: data.items ?? [], paths: data.paths ?? [] }, res.headers.get("ETag"));
      setFolders((data.items ?? []) as FolderRow[]);
      setFolderPaths((data.paths ?? []) as string[]);
      setFoldersLoaded(true);
    } catch {
      // navigation chrome only; the empty copy stays hidden rather than lying about a failure
    }
  };

  /**
   * The sidebar's tag counts, read under the list's own scope (`status`, `folder`, `actor`,
   * `pinned`). The number on a tag has to be the number of notes pressing it lists, so the
   * counts are asked for with exactly the filters the list uses — a workspace-wide count under
   * an archived, folder or actor scope advertised notes that scope could never show (live
   * report: "태그에 숫자는 써있는데 누르면 해당 메모 없슴"). Callers pass the resolved values, not the
   * state, because they change together with the request.
   */
  const loadTags = async (
    opts?: { scope?: ViewScope; folder?: string | null; actor?: string | null },
  ) => {
    // The sidebar's counts belong to the list on screen. Two answers can be on the wire (a folder
    // press and the list reload that follows it); the older one must not paint over the newer —
    // the same guard the list and the note pane already kept.
    const tagsReqId = ++tagsReqRef.current;
    const wantedScope = opts?.scope ?? scope;
    const wantedFolder = opts?.folder !== undefined ? opts.folder : folderFilter;
    const wantedActor = opts?.actor !== undefined ? opts.actor : actorFilter;
    const wantedStatus = wantedScope === "archived" ? "archived" : "normal";
    const wantedPinned = wantedScope === "pinned";
    const key = listCacheKey({
      surface: "tags",
      status: wantedStatus,
      folder: wantedFolder,
      actor: wantedActor,
      pinned: wantedPinned ? 1 : null,
    });
    // 2026-12-25: no pre-answer paint of the cached tag counts (stale numbers flicker); the
    // snapshot is only the If-None-Match validator and the 304 body.
    const snapshot = listCache.peek<TagListBody>(key);
    const headers: Record<string, string> = authHeaders();
    if (snapshot?.etag) headers["If-None-Match"] = snapshot.etag;
    const params = new URLSearchParams({ status: wantedStatus });
    if (wantedFolder !== null) params.set("folder", wantedFolder);
    if (wantedActor) params.set("actor", wantedActor);
    if (wantedPinned) params.set("pinned", "1");
    try {
      const res = await fetch(`/api/v1/tags?${params.toString()}`, { headers });
      if (res.status === 304) {
        if (snapshot && tagsReqId === tagsReqRef.current) {
          setGlobalTags((snapshot.body.items ?? []).filter((row) => row && typeof row.tag === "string"));
          setTagsLoaded(true);
        }
        return;
      }
      if (res.status === 401) {
        noteUnauthorized(res);
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as TagListBody;
      if (tagsReqId !== tagsReqRef.current) return;
      const items = (data.items ?? []).filter((row) => row && typeof row.tag === "string");
      listCache.put(key, { items }, res.headers.get("ETag"));
      setGlobalTags(items);
      setTagsLoaded(true);
    } catch {
      // the tag list is navigation chrome; the local counts still render
    }
  };

  /**
   * The workspace's own totals, in one read.
   *
   * The sidebar used to derive its numbers from whatever had loaded: tags and agents from the
   * first 40 notes, folders from a request that answered later. So the first frame said "폴더 0 ·
   * 태그 66 · 에이전트 5" and a moment later "9 · 105 · 7" — two different truths on one screen.
   * This asks the database once for all of them and the chrome shows a dash until it arrives.
   */
  const loadSummary = async () => {
    if (!token) return;
    const key = summaryCacheKey();
    // 2026-12-25: the cached totals are no longer painted before the answer. Under the boot
    // snapshot the sidebar showed yesterday's numbers (notes 99→75, people 2→1, trash 117→153)
    // and then jumped — the 2026-12-23 gate's P2. The snapshot is kept for If-None-Match only:
    // a 304 (nothing moved) paints it as the confirmed answer; a 200 paints the fresh one.
    const snapshot = listCache.peek<unknown>(key);
    const cached = snapshot ? normalizeSummary(snapshot.body) : null;
    const headers: Record<string, string> = authHeaders();
    if (snapshot?.etag) headers["If-None-Match"] = snapshot.etag;
    try {
      const res = await fetch("/api/v1/summary", { headers });
      if (res.status === 304) {
        if (cached) {
          setSummary(cached);
          setSummaryLoaded(true);
        }
        return;
      }
      if (res.status === 401) {
        noteUnauthorized(res);
        return;
      }
      if (!res.ok) return;
      const data = normalizeSummary(await res.json());
      if (!data) return;
      setSummary(data);
      setSummaryLoaded(true);
      listCache.put(key, data, res.headers.get("ETag"));
    } catch {
      // Chrome only: the list and the note pane do not depend on it.
    }
  };

  /**
   * Batch 8-D: a write can move a row to the top of the feed, take it away or bring one back —
   * so the snapshot a *reload* would paint is dropped before the list is asked again. A note that
   * was just deleted can then never be the first card of the next boot, and the answer that follows
   * (the `loadList` each of these calls) writes the fresh page in its place.
   */
  const forgetBootFeed = () => {
    for (const key of defaultFeedCacheKeys()) listCache.forget(key);
    listCache.forget(summaryCacheKey());
  };

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    // Page 2 belongs to the list the reader is on now; a filter change meanwhile makes it moot.
    const reqId = listReqRef.current;
    // Built from the query the list was loaded with, not from state: a caller that passed
    // `{ scope, folder, tag }` left state a beat behind, and page 2 then belonged to another list.
    const query = listQueryRef.current;
    const q = query.q;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({ limit: "40", cursor: nextCursor });
      // Search results page with their own `off|<n>` cursor: keep `q` so page 2 is the same query.
      if (q.trim()) params.set("q", q.trim());
      if (query.scope === "archived") params.set("status", "archived");
      if (query.scope === "pinned") params.set("pinned", "1");
      if (query.visibility) params.set("visibility", query.visibility);
      if (query.folder !== null) params.set("folder", query.folder);
      if (query.actor) params.set("actor", query.actor);
      if (query.tag) params.set("tag", query.tag);
      // A title/created order pages by `off|<n>`: the same order has to be sent with page 2.
      const moreOrder = sortParams(query.sort);
      if (moreOrder.sort_by) params.set("sort_by", moreOrder.sort_by);
      if (moreOrder.order) params.set("order", moreOrder.order);
      const res = await fetch(`/api/v1/query?${params.toString()}`, {
        headers: authHeaders(),
      });
      if (reqId !== listReqRef.current) return;
      if (!res.ok) {
        // A page-2 failure must not throw away page 1 that is already on screen.
        showToast(t("error.loadFailed"));
        return;
      }
      const data = await res.json();
      if (reqId !== listReqRef.current) return;
      const page = (data.items ?? []) as MemoSummary[];
      // Compute the merge outside the state updater: calling `setAllItems` inside it made React
      // run a second state update during render (N5).
      const seen = new Set(items.map((i) => i.id));
      const merged = [...items, ...page.filter((i) => !seen.has(i.id))];
      setItems(merged);
      // `allItems` is the whole workspace (the sidebar's tag/actor counts and the stats screen
      // read it). A page fetched under a filter is a subset, and appending it to — or, worse,
      // putting it in place of — the workspace list left the chrome describing the filter. Only
      // the unfiltered workspace list grows it, and it grows: page 2 never replaces page 1.
      const wholeWorkspace =
        !q.trim() && query.tag === null && query.actor === null && query.folder === null && query.scope === "all";
      if (wholeWorkspace) {
        const known = allItems.length >= items.length ? allItems : items;
        const seenAll = new Set(known.map((i) => i.id));
        setAllItems([...known, ...page.filter((i) => !seenAll.has(i.id))]);
      }
      setTotalNotes(Number(data.total ?? totalNotes));
      setNextCursor((data.next_cursor as string | null | undefined) ?? null);
      setListError(null);
    } catch {
      if (reqId === listReqRef.current) showToast(t("error.loadFailed"));
    } finally {
      setLoadingMore(false);
    }
  };

  /**
   * Everything that belonged to one reader. Logging out (or being rejected) must leave nothing
   * of it behind — not a cached body, not a draft, not a filter, not an open drawer.
   */
  const resetSessionSurfaces = () => {
    cache.clear();
    listCache.clear();
    clearAvatarMap();
    pendingCommentsScrollRef.current = false;
    openNoteIdRef.current = null;
    detailReqRef.current += 1;
    listReqRef.current += 1;
    if (window.location.pathname !== "/") window.history.replaceState(null, "", "/");
    setSelectedId(null);
    setDetail(null);
    setDetailBodyPending(false);
    setDetailPreview(null);
    setDetailLoading(false);
    setDetailError(null);
    setEditing(false);
    setEditDraft("", "reset");
    setEditFolder("");
    setEditFolderBase("");
    setEditError(null);
    setEditConflict(null);
    setEditorFull(false);
    listShownKeyRef.current = null;
    setItems([]);
    setAllItems([]);
    setWorkspaceTotal(null);
    setTotalNotes(0);
    setNextCursor(null);
    setLoadingMore(false);
    setListLoading(false);
    setSearch("");
    setSearchText("");
    setSearchOpen(false);
    setTagFilter(null);
    setGlobalTags([]);
    setScope("all");
    setFolders([]);
    setFolderPaths([]);
    setFolderFilter(null);
    setCollapsedFolders([]);
    setActorFilter(null);
    setActivityRows([]);
    setActivityError(false);
    setActivityLoading(false);
    setDraft("", "reset");
    setComposerFolder("");
    setComposerTab("write");
    setComposerFull(false);
    setSubmitting(false);
    setComments([]);
    setCommentsError(false);
    setCommentsLoading(false);
    setCommentDraft("");
    setCommentImages([]);
    setCommentReplyTo(null);
    setCommentBusy(false);
    setInsightMd("");
    setInsightLoading(false);
    setDeleteOpen(false);
    setShareOpen(false);
    setShareInfo(null);
    shareReqRef.current++;
    setDetailShareState("unknown");
    setShareState("loading");
    setShareBusy(false);
    setShareCopied(false);
    setPwOpen(false);
    setPwCurrent("");
    setPwNext("");
    setPwConfirm("");
    setPwMsg(null);
    setPwBusy(false);
    setInviteOpen(false);
    setInviteName("");
    setInviteMsg(null);
    setInviteOutput("");
    setInviteShare(null);
    setTokens([]);
    setTokensError(false);
    setTokensLoading(false);
    setTrashOpen(false);
    setTrashRows([]);
    setHistoryOpen(false);
    setHistoryRows([]);
    setHistoryPick(null);
    setStatsOpen(false);
    setStatsRows([]);
    setStatsError(null);
    setImportOpen(false);
    setLightbox(null);
    setDocPreview(null);
    setWikiPreview(null);
    setDrawerOpen(false);
    setDragX(0);
    setDragging(false);
    setDragMemoId(null);
    setDropFolder(null);
    setDropTrash(false);
    setAccountMenuOpen(false);
    setAccountSub("none");
    setThemeMenuOpen(false);
    setMyRole(null);
    setMyName(null);
    setMyActorId(null);
    setToast("");
    setToastAction(null);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    // A fresh mount for every child surface, so no component-local state survives the session.
    setSessionKey((k) => k + 1);
  };

  // --- Person-level auth: sign in with a password, sign out, change the password -------------
  const signIn = (nextToken: string, remember = false) => {
    saveSession(nextToken, remember);
    syncFileAuthCookie(nextToken, remembered(nextToken));
    setListError(null);
    if (nextToken === token) {
      void loadList("");
      return;
    }
    // A different credential is a different reader: nothing from the previous session may stay
    // on screen while the new one loads (a stale note body was readable across sign-ins).
    resetSessionSurfaces();
    setToken(nextToken);
  };

  const endSession = () => {
    clearReaderData();
    syncFileAuthCookie(null, false);
    resetSessionSurfaces();
    setToken("");
    setListError("auth");
  };

  const signOut = async () => {
    const headers = authHeaders();
    endSession();
    try {
      await fetch("/api/v1/auth/logout", { method: "POST", headers });
    } catch { /* Local logout is immediate, even offline. */ }
  };

  useEffect(() => {
    const onUnauthorized = endSession;
    window.addEventListener("sn2-unauthorized", onUnauthorized);
    return () => window.removeEventListener("sn2-unauthorized", onUnauthorized);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changePassword = async () => {
    if (pwBusy) return;
    if (pwNext.length < 8) {
      setPwMsg({ kind: "err", text: t("pw.tooShort") });
      return;
    }
    if (pwNext !== pwConfirm) {
      setPwMsg({ kind: "err", text: t("pw.mismatch") });
      return;
    }
    setPwBusy(true);
    setPwMsg(null);
    try {
      const res = await fetch("/api/v1/auth/change-password", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ current_password: pwCurrent, new_password: pwNext }),
      });
      if (res.status === 401) {
        setPwMsg({ kind: "err", text: t("pw.wrongCurrent") });
        return;
      }
      if (!res.ok) {
        setPwMsg({ kind: "err", text: t("pw.failed") });
        return;
      }
      setPwMsg({ kind: "ok", text: t("pw.done") });
      setPwCurrent("");
      setPwNext("");
      setPwConfirm("");
    } catch {
      setPwMsg({ kind: "err", text: t("pw.failed") });
    } finally {
      setPwBusy(false);
    }
  };

  // --- Folder management (the sidebar's `+` and `⋯`) -----------------------------------------
  // Each action answers whether it landed, so the row's inline editor or confirmation only closes
  // when the server agreed. The list is reloaded because a rename/delete rewrites the folder of
  // notes that were already on screen.
  const createFolder = async (folder: string): Promise<boolean> => {
    try {
      const res = await fetch("/api/v1/folders", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ folder }),
      });
      if (!res.ok) {
        showToast(t("folder.failed"));
        return false;
      }
      showToast(t("folder.created"));
      void loadFolders();
      return true;
    } catch {
      showToast(t("folder.failed"));
      return false;
    }
  };

  const renameFolder = async (from: string, to: string): Promise<boolean> => {
    try {
      const res = await fetch("/api/v1/folders", {
        method: "PATCH",
        headers: authHeaders(),
        body: JSON.stringify({ from, to }),
      });
      if (!res.ok) {
        showToast(t("folder.failed"));
        return false;
      }
      showToast(t("folder.renamed"));
      // The open list was filtered by the old path (or holds notes that just moved): read it again.
      await loadList(searchTermRef.current);
      void loadFolders();
      if (folderFilter === from || (folderFilter && folderFilter.startsWith(`${from}/`))) {
        const next = folderFilter.replace(from, to);
        setFolderFilter(next);
        selectFolder(next);
      }
      return true;
    } catch {
      showToast(t("folder.failed"));
      return false;
    }
  };

  const deleteFolder = async (path: string, mode: "parent" | "root"): Promise<boolean> => {
    try {
      const res = await fetch(
        `/api/v1/folders?path=${encodeURIComponent(path)}&mode=${encodeURIComponent(mode)}`,
        { method: "DELETE", headers: authHeaders() },
      );
      if (!res.ok) {
        showToast(t("folder.failed"));
        return false;
      }
      showToast(t("folder.deleted"));
      await loadList(searchTermRef.current);
      void loadFolders();
      if (folderFilter && (folderFilter === path || folderFilter.startsWith(`${path}/`))) {
        setFolderFilter(null);
        selectFolder(null);
      }
      return true;
    } catch {
      showToast(t("folder.failed"));
      return false;
    }
  };

  const moveUncategorizedToFolder = async (to: string): Promise<boolean> => {
    const target = to.trim();
    if (!target) return false;
    try {
      const res = await fetch("/api/v1/folders", {
        method: "PATCH",
        headers: authHeaders(),
        body: JSON.stringify({ from: "", to: target }),
      });
      if (!res.ok) {
        showToast(t("folder.failed"));
        return false;
      }
      showToast(t("folder.movedUncategorized"));
      await loadList(searchTermRef.current);
      void loadFolders();
      if (folderFilter === "") {
        selectFolder(target);
      }
      return true;
    } catch {
      showToast(t("folder.failed"));
      return false;
    }
  };

  const toggleHideEmptyUncategorized = () => {
    setHideEmptyUncategorized((prev) => {
      const next = !prev;
      store("sn2.hideEmptyUncategorized", next ? "1" : "0");
      if (next && folderFilter === "") {
        const uncatCount = folders.find((f) => f.folder === "")?.count ?? 0;
        if (uncatCount === 0) selectFolder(null);
      }
      return next;
    });
  };

  // --- Organising by drag: a card dropped on a folder moves there, dropped on the trash goes ---
  const moveMemoToFolder = async (id: string, folder: string) => {
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: authHeaders(),
        body: JSON.stringify({ folder }),
      });
      if (!res.ok) {
        showToast(t("drag.failed"));
        return;
      }
      const saved = (await res.json().catch(() => ({}))) as {
        version?: number;
        folder?: string;
        pinned?: boolean;
        status?: string;
        updated_at?: string;
      };
      cache.patchDetail(id, (prev) => ({
        ...prev,
        folder: saved.folder ?? folder,
        version: typeof saved.version === "number" ? saved.version : prev.version,
        pinned: saved.pinned ?? prev.pinned,
        status: saved.status ?? prev.status,
        updated_at: saved.updated_at ?? prev.updated_at,
      }));
      showToast(folder ? t("drag.moved") : t("drag.movedRoot"));
      if (detail?.id === id) await openDetail(id);
      forgetBootFeed();
      await loadList(searchTermRef.current);
      void loadFolders();
    } catch {
      showToast(t("drag.failed"));
    }
  };

  const trashMemoById = async (id: string) => {
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(id)}`, { method: "DELETE", headers: authHeaders() });
      // A refused delete is still a delete when the note is gone (the same false 409 the button
      // meets); a note that is really still there keeps its card and says why.
      if (!res.ok && res.status !== 404 && !(await pageGone(id))) {
        showToast(statusMessage(res.status));
        return;
      }
      showToast(t("drag.trashed"));
      cache.forgetDetail(id);
      cache.forgetComments(id);
      if (detail?.id === id) closeDetail();
      forgetBootFeed();
      await loadList(searchTermRef.current);
      // The trash badge counts what was just dropped in, even when the list is filtered.
      void loadSummary();
      void loadFolders();
    } catch {
      showToast(t("drag.failed"));
    }
  };

  const dropTargetProps = (folder: string | null) => ({
    onDragOver: (e: ReactDragEvent) => {
      if (!dragMemoId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropFolder(folder);
    },
    onDragLeave: () => setDropFolder((current) => (current === folder ? null : current)),
    onDrop: (e: ReactDragEvent) => {
      e.preventDefault();
      const id = dragMemoId ?? e.dataTransfer.getData("text/plain");
      setDropFolder(null);
      setDragMemoId(null);
      if (id) void moveMemoToFolder(id, folder ?? "");
    },
  });

  const trashDropProps = {
    onDragOver: (e: ReactDragEvent) => {
      if (!dragMemoId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropTrash(true);
    },
    onDragLeave: () => setDropTrash(false),
    onDrop: (e: ReactDragEvent) => {
      e.preventDefault();
      const id = dragMemoId ?? e.dataTransfer.getData("text/plain");
      setDropTrash(false);
      setDragMemoId(null);
      if (id) void trashMemoById(id);
    },
  };

  // --- Share link ------------------------------------------------------------------------
  const readShareState = async (id: string): Promise<ShareInfo | null> => {
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(id)}/share`, { headers: authHeaders() });
      if (noteUnauthorized(res)) return null;
      return await readShareInfo(res);
    } catch {
      return null;
    }
  };

  // Patch both list views and the offline detail without copying link credentials.
  function patchVisibility(id: string, info?: ShareInfo, published?: boolean) {
    if (openNoteIdRef.current !== id) return;
    const patch = (row: MemoSummary | MemoDetail) => {
      const previous = info?.visibility ?? row.visibility ?? detail?.visibility;
      const visibility: NonNullable<MemoSummary["visibility"]> = previous ? { ...previous } : {
        link: row.shared ? "live" : row.shared === false ? "none" : "unknown",
        blog: "unknown", current_version: row.version, published_version: null, modified: false,
      };
      if (published !== undefined) visibility.blog = published ? "published" : "none";
      if (!info) return { visibility };
      visibility.link = info.shared ? "live" : info.expired ? "expired" : "none";
      return { visibility, shared: info.shared, share_state: shareStateOf(info.shared) };
    };
    const rows = (list: MemoSummary[]) => list.map(row => row.id === id ? { ...row, ...patch(row) } : row);
    setItems(rows);
    setAllItems(rows);
    const update = (row: MemoDetail) => ({ ...row, ...patch(row),
      expires_at: info ? info.expires_at ?? null : row.expires_at });
    setDetail(row => row?.id === id ? update(row) : row);
    const cached = cache.detailOf(id);
    // Opening the panel with unchanged metadata must preserve the server ETag.
    if (cached && !sameDetail(cached, update(cached))) cache.patchDetail(id, update);
    const current = items.find(row => row.id === id) ?? allItems.find(row => row.id === id);
    const nextVisibility = current && patch(current).visibility;
    if (published !== undefined || !current || current.shared !== info?.shared ||
        current.visibility?.link !== nextVisibility?.link ||
        current.visibility?.blog !== nextVisibility?.blog) listCache.clear();
  }

  function applyShare(id: string, info: ShareInfo) {
    if (openNoteIdRef.current !== id) return;
    setShareInfo(info);
    setDetailShareState(shareStateOf(info.shared));
    patchVisibility(id, info);
  }

  const expiresAt = shareInfo ? shareInfo.expires_at : detail?.expires_at;
  useEffect(() => {
    if (!detail || detailShareState !== "public" || !expiresAt) return;
    return atExpiry(expiresAt, () => {
      applyShare(detail.id, { shared: false, expired: true, expires_at: expiresAt });
      setShareCopied(false);
    });
  }, [detail?.id, detailShareState, expiresAt]);

  const openShare = async () => {
    if (!detail) return;
    const reqId = ++shareReqRef.current;
    setShareOpen(true);
    setShareInfo(null);
    setShareState("loading");
    setShareBusy(true);
    const info = await readShareState(detail.id);
    if (shareReqRef.current !== reqId) return;
    setShareBusy(false);
    if (info) applyShare(detail.id, info);
    else setDetailShareState("unknown");
    setShareState(info ? "ready" : "error");
  };

  const updateShare = async (enabled: boolean, expiry?: ShareExpiry) => {
    if (!detail || shareBusy) return;
    setShareBusy(true);
    const reqId = ++shareReqRef.current;
    const fail = (message: string) => {
      setDetailShareState("unknown");
      setShareInfo(null);
      setShareState("error");
      showToast(message);
    };
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(detail.id)}/share`, {
        method: enabled ? "POST" : "DELETE",
        body: expiry && JSON.stringify(expiry),
        headers: authHeaders(),
      });
      if (shareReqRef.current !== reqId || noteUnauthorized(res)) return;
      const info = await readShareInfo(res);
      if (shareReqRef.current !== reqId) return;
      if (!info) {
        fail(expiry || res.ok ? t("share.failed") : statusMessage(res.status));
        return;
      }
      applyShare(detail.id, info);
      setShareState("ready");
    } catch {
      if (shareReqRef.current === reqId) fail(t("share.failed"));
    } finally {
      if (shareReqRef.current === reqId) setShareBusy(false);
    }
  };

  const setShareExpiry = (expiry: ShareExpiry) => updateShare(true, expiry);
  const setShareEnabled = (enabled: boolean) =>
    updateShare(enabled, enabled && !shareInfo?.shared ? { expires_at: null } : undefined);

  const shareUrl = shareInfo?.path ? `${window.location.origin}${shareInfo.path}` : "";

  // --- Comment photos: compress to WebP on the device, then upload to /api/v1/files --------
  const attachCommentFiles = async (files: FileList | File[] | null | undefined) => {
    const list = Array.from(files ?? []);
    const image = list.find((file) => file.type.startsWith("image/"));
    if (!image) {
      if (list.length > 0) showToast(t("comments.imageOnly"));
      return;
    }
    // Compression and upload are slow enough that the reader can move on; the photo belongs in
    // the draft of the note it was attached to, not in whatever comment box is open when it ends.
    const targetNoteId = openNoteIdRef.current;
    setCommentAttachBusy(true);
    try {
      const compressed = await compressImage(image);
      const upload = new File([compressed.blob], compressed.name || image.name, {
        type: compressed.type || image.type || "image/png",
      });
      const form = new FormData();
      form.set("file", upload);
      const res = await fetch("/api/v1/files", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!res.ok) throw new Error(await res.text());
      const uploaded = (await res.json()) as { url: string; content_type: string };
      if (!/^image\//.test(uploaded.content_type)) {
        showToast(t("comments.imageOnly"));
        return;
      }
      if (openNoteIdRef.current !== targetNoteId) return;
      // The photo is a chip beside the text: the textarea never holds a data URI, and the URL
      // still has to fit the comment's byte cap before it is added.
      if (!fitsCommentContent(commentDraft, [...commentImages, uploaded.url])) {
        showToast(t("comments.imageTooLarge"));
        return;
      }
      setCommentImages((images) => [...images, uploaded.url]);
    } catch {
      showToast(t("comments.imageFailed"));
    } finally {
      setCommentAttachBusy(false);
    }
  };

  // The composer draft survives reloads in browser storage. Only protect transient work.
  const hasUnsavedWork = useCallback(() =>
    (editing && getDraftText("edit") !== (detail?.content_md ?? "")) ||
    commentDraft.trim() !== "" || commentImages.length > 0 ||
    submitting || editSaving || commentBusy || uploading,
    [editing, detail?.content_md, commentDraft, commentImages.length, submitting, editSaving, commentBusy, uploading],
  );
  const hasUnsavedWorkRef = useRef(hasUnsavedWork);
  useLayoutEffect(() => {
    hasUnsavedWorkRef.current = hasUnsavedWork;
  }, [hasUnsavedWork]);

  useEffect(() => {
    if (publicShareRoute) return;
    let cancelled = false;
    let lastCheck = -Infinity;
    const check = async () => {
      const now = Date.now();
      if (document.visibilityState !== "visible" || now - lastCheck < 15_000) return;
      lastCheck = now;
      const serverSha = await fetchServerBuildSha();
      if (cancelled || now !== lastCheck || document.visibilityState !== "visible") return;
      const decision = decideUpdate({
        runningSha: RUNNING_BUILD_SHA,
        serverSha,
        hasUnsavedWork: hasUnsavedWorkRef.current(),
      });
      if (decision === "reload") {
        window.location.reload();
        return;
      }
      setUpdateReady(decision === "prompt");
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void check();
    };
    const worker = navigator.serviceWorker;
    void check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", onPageShow);
    worker?.addEventListener("controllerchange", check);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", onPageShow);
      worker?.removeEventListener("controllerchange", check);
    };
  }, [publicShareRoute]);

  const reloadForUpdate = () => {
    clearAutoReloadGuard();
    window.location.reload();
  };

  useEffect(() => {
    // A public share page is one note and one fetch: the workspace behind it stays asleep.
    if (publicShareRoute) return;
    // `#invite=<token>` must leave the address bar as soon as we know whether this
    const invite = readInviteToken();
    const clearInviteHash = () =>
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    fetch("/api/v1/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((h: { read_only_demo?: boolean; blob_enabled?: boolean } | null) => {
        if (!h) return;
        setDemoMode(Boolean(h.read_only_demo));
        setBlobEnabled(Boolean(h.blob_enabled));
        if (h.read_only_demo) {
          // The read-only demo exposes exactly one public read token; use it
          // even when an older token is still sitting in localStorage.
          if (token !== "demo-public-readonly") signIn("demo-public-readonly");
          if (invite) {
            clearInviteHash();
            showToast(t("invite.inviteDemoIgnored"));
          }
          return;
        }
        if (invite) {
          signIn(invite);
          clearInviteHash();
          showToast(t("invite.inviteApplied"));
        }
      })
      .catch(() => {});
    // Runs once: the hash is consumed here, and the locale of this first paint is fine for toast text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The current token's role decides whether admin-only controls (manage access, purge) show.
  useEffect(() => {
    // A share_target entry (`/?share=1&title=&text=&url=`) lands with the draft already filled;
    // put the caret there so the person can add a note and press send.
    const params = new URLSearchParams(window.location.search);
    if (params.get("share") === "1") {
      window.setTimeout(() => draftRef.current?.focus(), 120);
    }
  }, []);

  useEffect(() => {
    if (!token || publicShareRoute) {
      setMyRole(null);
      setMyName(null);
      setMyActorId(null);
      return;
    }
    let alive = true;
    let cancelExpiry: (() => void) | undefined;
    fetch("/api/v1/auth/me", { headers: authHeaders() })
      .then((r) => {
        if (alive && noteUnauthorized(r)) return null;
        return r.ok ? r.json() : null;
      })
      .then((me: { role?: Role; username?: string; agent_id?: string; expires_at?: string } | null) => {
        if (!alive) return;
        setMyRole(me?.role ?? null);
        setMyName(me?.username ?? null);
        setMyActorId(me?.agent_id ?? null);
        if (me?.expires_at) cancelExpiry = atExpiry(me.expires_at, endSession);
      })
      .catch(() => {});
    return () => {
      alive = false;
      cancelExpiry?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Faces are read once per credential, beside the list: every surface draws them from the map.
  useEffect(() => {
    if (publicShareRoute) return;
    if (!token) {
      clearAvatarMap();
      return;
    }
    let alive = true;
    void loadAvatars(token).then((ok) => {
      // A failed read leaves the deterministic faces in place — never a broken screen.
      if (!alive || ok) return;
    });
    return () => {
      alive = false;
    };
  }, [token, publicShareRoute]);

  // Comments follow the open note (by id, so a version reload does not refetch needlessly).
  const detailId = detail?.id ?? null;
  // The retry button asks for this note's discussion again, on purpose.
  const loadComments = async (memoId: string) => {
    setCommentsLoading(cache.commentsOf(memoId) === undefined);
    setCommentsError(false);
    const fetched = await readComments(memoId);
    if (openNoteIdRef.current !== memoId) return;
    if (fetched.status === "ok") {
      setComments(fetched.rows ?? []);
      setCommentsError(false);
    } else {
      setCommentsError(true);
    }
    setCommentsLoading(false);
  };
  useEffect(() => {
    if (!detailId) {
      setComments([]);
      setCommentDraft("");
      setCommentReplyTo(null);
      setCommentsError(false);
      setCommentsLoading(false);
      return;
    }
    let alive = true;
    const cached = cache.commentsOf(detailId);
    if (cached) {
      // `openDetail` already painted these in the note's own frame. Nothing flips to "loading";
      // only a stale copy is re-verified behind the drawn list, so new comments appear quietly.
      if (Date.now() - cache.commentsAge(detailId) < 20_000) return;
      void readComments(detailId).then((fetched) => {
        if (!alive || openNoteIdRef.current !== detailId || fetched.status !== "ok") return;
        setComments(fetched.rows ?? []);
      });
      return () => {
        alive = false;
      };
    }
    setComments([]);
    setCommentsLoading(true);
    setCommentsError(false);
    void readComments(detailId).then((fetched) => {
      if (!alive || openNoteIdRef.current !== detailId) return;
      if (fetched.status === "ok") setComments(fetched.rows ?? []);
      else setCommentsError(true);
      setCommentsLoading(false);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailId, token]);

  useEffect(() => {
    // A share_target entry (`/?share=1&title=&text=&url=`) lands with the draft already filled;
    // put the caret there so the person can add a note and press send.
    const params = new URLSearchParams(window.location.search);
    if (params.get("share") === "1") {
      window.setTimeout(() => draftRef.current?.focus(), 120);
    }
  }, []);

  useEffect(() => {
    if (!token || publicShareRoute) {
      // No credential, or a public share page (which owns its own single fetch): stop the
      // skeleton instead of spinning forever, and never wake the workspace behind /p/.
      setListLoading(false);
      return;
    }
    // `loadList` refreshes the folder and tag chrome itself; calling `loadFolders` here too sent
    // /api/v1/folders twice on every first visit.
    void loadList("");
    // The chrome's numbers are the workspace's own, not the first page's: one batched read answers
    // notes, tags and actors together, so the sidebar never paints a provisional count. It is also
    // the whole actor list, which the first 40 notes could not be.
    void loadSummary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // 2026-12-18 root cause / 2026-12-25 patch: a phone that sat in the background (or came back
  // from the bfcache) kept the list and the chrome it opened hours ago until a manual reload.
  // Returning to the page revalidates the current view — the list carries its snapshot ETag, so
  // "nothing moved" costs a 304 — and refreshes the workspace totals. Throttled to once per 15 s
  // and only while the document is visible (a hidden tab does no work).
  const lastResumeRefreshRef = useRef(0);
  useEffect(() => {
    if (!token || publicShareRoute) return;
    const onResume = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastResumeRefreshRef.current < 15_000) return;
      lastResumeRefreshRef.current = now;
      void loadList();
      void loadSummary();
    };
    // A normal load also fires `pageshow` with persisted=false — only a bfcache restore (persisted)
    // needs the resume pass; the initial load has just asked for everything already.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onResume();
    };
    document.addEventListener("visibilitychange", onResume);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onResume);
      window.removeEventListener("pageshow", onPageShow);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, publicShareRoute, scope, folderFilter, actorFilter, tagFilter, sortOrder, visibilityFilter]);

  // Motion. Each appearance animates once; the end state is committed so nothing snaps or
  // flickers when the animation is torn down. What plays is the reader's setting (`motion.ts`):
  // `on` (default) always moves, `fade` always does a 150ms fade, `system` follows the OS.
  //
  // The pane is keyed by the note being opened (not by `detail`), so it slides in the moment the
  // tap paints — not when the body lands a round trip later.
  const paneAnimatedForRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!selectedId || !detail) {
      if (!selectedId) paneAnimatedForRef.current = null;
      return;
    }
    if (paneAnimatedForRef.current === selectedId) return;
    paneAnimatedForRef.current = selectedId;
    animateDetailIn(detailPaneRef.current);
  }, [selectedId, detail]);

  // The body replaces the skeleton/gray summary with a short fade, so the arrival reads as the
  // note filling in rather than the text snapping over the preview. The timing is the same one
  // `animateDetailIn` uses for its content argument (one constant in `motion.ts`), so a cached
  // note and a fetched note play the same body fade.
  const bodyAnimatedForRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!detail || detailBodyPending) return;
    if (bodyAnimatedForRef.current === detail.id) return;
    bodyAnimatedForRef.current = detail.id;
    animateBodyIn(detailContentRef.current);
  }, [detail, detailBodyPending]);

  // Comments get no motion when they came with the note (the usual case now); the rare arrival
  // after the note is already up fades in as one block, opacity only, so nothing steps or jerks.
  useLayoutEffect(() => {
    if (commentsLoading || commentsFadedRef.current) return;
    commentsFadedRef.current = true;
    if (commentsInstantRef.current) return;
    animateFade(commentsFadeRef.current, 180);
  }, [comments, commentsLoading]);

  // Drawer: the panel slides in from the left and the backdrop fades under it.
  const drawerPanelRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!drawerOpen) return;
    animateFade(drawerOverlayRef.current, 200);
    animateIn(drawerPanelRef.current, {
      from: { opacity: 0, transform: "translateX(-24px) scale(0.99)" },
      duration: paneDuration(),
      easing: EASE_PRIMARY,
    });
  }, [drawerOpen]);

  // Any surface that mounts on demand can opt into motion with `data-pop` (panel) or `data-fade`
  // (backdrop). The marker attribute keeps a re-render from replaying the entrance, and the layout
  // effect runs before the first paint so the panel never shows up fully drawn for one frame.
  useLayoutEffect(() => {
    for (const el of document.querySelectorAll<HTMLElement>("[data-pop]:not([data-popped])")) {
      el.dataset.popped = "1";
      animateIn(el, { from: { opacity: 0, transform: "translateY(12px) scale(0.97)" }, duration: 230 });
    }
    for (const el of document.querySelectorAll<HTMLElement>("[data-fade]:not([data-faded])")) {
      el.dataset.faded = "1";
      animateFade(el, 200);
    }
  }, [shareOpen, pwOpen, inviteOpen, trashOpen, historyOpen, importOpen, statsOpen, deleteOpen, wikiPreview, lightbox, drawerOpen, docPreview]);
  useEffect(() => {
    if (toast) {
      animatePopover(toastRef.current);
    }
  }, [toast]);

  useEffect(() => {
    if (!searchOpen) return;
    const trimmed = searchText.trim();
    if (trimmed === search) return;
    // One timer, held in a ref so a press can cancel it: Enter used to run its own load and the
    // debounce still fired for the same words a moment later.
    cancelSearchTimer();
    searchTimerRef.current = window.setTimeout(() => {
      searchTimerRef.current = null;
      setSearch(trimmed);
      setTagFilter(null);
      // State updates are not visible to the request issued in the same tick: pass the cleared
      // tag explicitly, or the search would still be filtered by the tag it just dropped.
      void loadList(trimmed, { tag: null });
    }, 300);
    return cancelSearchTimer;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchText, searchOpen, scope, visibilityFilter]);

  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    if (selectedId) {
      el.scrollTop = 0;
      return;
    }
    const saved = Number(stored("sn2.scrollTop", false) || 0);
    if (saved <= 0) return;

    let cancelled = false;
    const cancel = () => {
      cancelled = true;
    };
    el.addEventListener("wheel", cancel, { passive: true, once: true });
    el.addEventListener("touchstart", cancel, { passive: true, once: true });

    const restore = () => {
      if (!cancelled && mainRef.current) mainRef.current.scrollTop = saved;
    };
    const raf = requestAnimationFrame(restore);
    const t1 = window.setTimeout(restore, 50);
    const t2 = window.setTimeout(restore, 140);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      el.removeEventListener("wheel", cancel);
      el.removeEventListener("touchstart", cancel);
    };
  }, [selectedId, items.length]);

  /**
   * Open one note named by an outside link (`/?note=<id>`, `/?id=<id>`, `/memo/<id>`).
   *
   * A query link is rewritten to the canonical `/memo/<id>` before the note opens (a history
   * replace, not a push), so Back cannot land on the query address again and re-open the note.
   */
  const openNoteTarget = (target: NoteLinkTarget, replaceAddress: boolean) => {
    const path = `/memo/${encodeURIComponent(target.id)}`;
    if (replaceAddress && window.location.pathname !== path) {
      window.history.replaceState(
        { ...(window.history.state ?? {}), memoId: target.id },
        "",
        `${path}${target.comments ? "#comments" : ""}`,
      );
    }
    return openDetail(target.id, { comments: target.comments });
  };

  useEffect(() => {
    const onPopState = async (event?: PopStateEvent) => {
      // An overlay (FAB · voice memo · modal · drawer · composer focus · document preview) owns
      // this Back press: `lib/back-stack` closed the top-most layer and the note address must be
      // left exactly as it is. Only a Back with no layer open reaches the route logic below.
      if (event && handleBackPop()) return;
      const target = noteTargetFromLocation(window.location);
      if (target) {
        // Back/forward lands on the same 0ms path as a tap: cache and list row first. A history
        // entry that still carries the query form is rewritten to `/memo/<id>` first.
        await openNoteTarget(target, true);
      } else {
        pendingCommentsScrollRef.current = false;
        openNoteIdRef.current = null;
        setSelectedId(null);
        setDetail(null);
        setDetailBodyPending(false);
        setDetailPreview(null);
        setDetailError(null);
      }
    };
    // The service worker's `notificationclick` also posts the target to an already-open window.
    // A mobile PWA may ignore or delay `client.navigate`, so the note opens straight from here.
    const onServiceWorkerMessage = (event: MessageEvent) => {
      if (!token) return;
      const data = event.data as { type?: unknown; url?: unknown } | null;
      if (!data || data.type !== "braidlog:open-note" || typeof data.url !== "string") return;
      const target = noteTargetFromUrl(data.url, window.location.origin, true);
      if (!target) return;
      // The window is already open: openDetail adds `/memo/<id>` itself, so Back returns to
      // whatever was on screen before the notification was tapped.
      void openNoteTarget(target, false);
    };
    window.addEventListener("popstate", onPopState);
    const sw = typeof navigator !== "undefined" && "serviceWorker" in navigator ? navigator.serviceWorker : null;
    sw?.addEventListener("message", onServiceWorkerMessage);
    if (token) {
      // A link that landed from a notification (or a bookmark) opens its note as soon as the
      // credential exists, including right after signing in on the same address.
      const initial = noteTargetFromLocation(window.location);
      if (initial) void openNoteTarget(initial, true);
      else void onPopState();
    }
    return () => {
      window.removeEventListener("popstate", onPopState);
      sw?.removeEventListener("message", onServiceWorkerMessage);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // A `#comments` link (a comment notification) asks for the discussion under the note. The
  // section mounts with the note, so the scroll and focus wait until the body is on screen.
  useEffect(() => {
    if (!pendingCommentsScrollRef.current) return;
    if (!selectedId || !detail || detail.id !== selectedId || detailBodyPending) return;
    const section = typeof document !== "undefined" ? document.getElementById("comments") : null;
    if (!section) return;
    pendingCommentsScrollRef.current = false;
    const reveal = () => {
      if (typeof section.scrollIntoView === "function") {
        section.scrollIntoView({ block: "start", behavior: "auto" });
      }
      if (typeof section.focus === "function") section.focus({ preventScroll: true });
    };
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame(reveal) : null;
    if (raf === null) reveal();
    return () => {
      if (raf !== null) cancelAnimationFrame(raf);
    };
  }, [commentsScrollTick, selectedId, detail, detailBodyPending, commentsLoading, comments.length]);

  // Editing straight from the list: open the note, then flip the editor on with its content
  // already in the draft (the detail arrives after the click, so this runs on the loaded note).
  const editAfterLoadRef = useRef<string | null>(null);
  const beginEdit = (note: MemoDetail) => {
    const recovery = recoveryForNote(myActorId ?? myName ?? "local", note);
    setEditDraft(recovery?.rec.content ?? note.content_md, "reset");
    setEditFolder(recovery?.rec.folder ?? note.folder ?? "");
    setEditFolderBase(note.folder ?? "");
    setEditorTab("write");
    setEditError(null);
    setEditConflict(recovery?.conflict ?? null);
    setEditing(true);
  };
  const openDetailForEdit = (id: string) => {
    editAfterLoadRef.current = id;
    if (detail?.id === id && !detailBodyPending) {
      beginEdit(detail);
      editAfterLoadRef.current = null;
      return;
    }
    // otherwise openDetail opens the editor: at once from the cache, otherwise when the text lands.
    void openDetail(id);
  };

  const openDetail = async (id: string, options: { comments?: boolean } = {}) => {
    if (mainRef.current && !selectedId) {
      store("sn2.scrollTop", String(Math.round(mainRef.current.scrollTop)), false);
    }
    if (window.location.pathname !== `/memo/${encodeURIComponent(id)}`) {
      window.history.pushState({ memoId: id }, "", notePath(id));
    }
    // A `#comments` link wants the discussion. A fresh note without one drops a request left
    // over from an earlier link, so it can never scroll a note it was not meant for.
    if (options.comments) {
      pendingCommentsScrollRef.current = true;
      setCommentsScrollTick((n) => n + 1);
    } else if (openNoteIdRef.current !== id) {
      pendingCommentsScrollRef.current = false;
    }
    // A deep link can land here twice in the same frame (route effect + first list paint). One
    // read within a quarter second is the same read; a deliberate re-open after a save is not.
    const now = Date.now();
    const last = lastDetailFetchRef.current;
    if (!last || last.id !== id || now - last.at > 250) {
      lastDetailFetchRef.current = { id, at: now };
    } else {
      return;
    }
    const reqId = ++detailReqRef.current;
    // A comment draft, its photos and a reply target belong to the note they were written on.
    if (openNoteIdRef.current !== id) {
      setCommentDraft("");
      setCommentImages([]);
      setCommentReplyTo(null);
    }
    openNoteIdRef.current = id;
    setSelectedId(id);
    // The list row already knows the public state (0ms); the fresh read below confirms it.
    const rowShared = (items.find((i) => i.id === id) ?? allItems.find((i) => i.id === id))?.shared;
    setShareInfo(null);
    setDetailShareState(shareStateOf(rowShared));
    setEditing(false);
    setEditConflict(null);
    setEditFolderBase("");
    // A stored insight belongs to this note: paint it immediately, and let the fetch below
    // replace it if the note has a newer one.
    const cachedInsight = (cache.detailOf(id) ?? shellFor(id)) ?? null;
    setInsightMd(cachedInsight?.insight_md ?? "");
    setInsightVersion(cachedInsight?.insight_version ?? null);
    setInsightUpdatedAt(cachedInsight?.insight_updated_at ?? null);
    setDetailError(null);

    // 0ms: paint what we already know — the cached body, or the list row's title/actor/folder —
    // before the network is asked anything. Only a note we have never seen waits for a fetch.
    const cached = cache.detailOf(id);
    const shell = cached ?? shellFor(id);
    // The discussion rides along in the same frame: a cached list is painted with the body (0ms),
    // and a note we have never opened fetches body and comments in parallel, so the section never
    // shows up a beat after the note and shoves the page down.
    const cachedComments = cache.commentsOf(id);
    commentsInstantRef.current = Boolean(cachedComments);
    commentsFadedRef.current = false;
    setComments(cachedComments ?? []);
    setCommentsError(false);
    setCommentsLoading(!cachedComments);
    const commentsRequest = cachedComments ? null : readComments(id);
    // The public-share marker rides beside the body, never in front of it.
    const shareReqId = ++shareReqRef.current;
    setShareBusy(false);
    const detailRequest = readDetail(id);
    void detailRequest.then(async ({ shareState }) => {
      const current = () => detailReqRef.current === reqId && shareReqRef.current === shareReqId;
      if (!current()) return;
      // A 304 validates the same share state. Only legacy responses need /share.
      if (shareState !== undefined) {
        setDetailShareState(shareState);
        return;
      }
      const info = await readShareState(id);
      if (!current()) return;
      if (info) applyShare(id, info);
      else setDetailShareState("unknown");
    });
    const applyComments = (fetched: CommentsFetch) => {
      if (fetched.status === "ok") {
        setComments(fetched.rows ?? []);
        setCommentsError(false);
      } else {
        setCommentsError(true);
      }
      setCommentsLoading(false);
    };
    if (shell) {
      setDetail(shell);
      setDetailBodyPending(!cached);
      setDetailPreview(cached ? null : { title: shell.title, summary: summaryOf(id) });
      setDetailLoading(false);
    } else {
      setDetail(null);
      setDetailBodyPending(true);
      setDetailPreview(null);
      setDetailLoading(true);
    }
    if (cached && editAfterLoadRef.current === id) {
      // "Edit" on a note whose body is already cached: the editor opens in the same frame.
      editAfterLoadRef.current = null;
      beginEdit(cached);
    }

    // The body and the discussion are asked for at the same time and painted in one commit, so a
    // fresh note never grows a section after it is already readable. The comments get a short
    // grace only: a slow comments endpoint may not hold the note itself back.
    const commentsSettled = commentsRequest
      ? Promise.race([
          commentsRequest,
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 250)),
        ])
      : Promise.resolve<CommentsFetch | null>(null);
    const [result, maybeComments] = await Promise.all([detailRequest, commentsSettled]);
    if (detailReqRef.current !== reqId) return;
    if (maybeComments) {
      applyComments(maybeComments);
    } else if (commentsRequest) {
      // Still on the wire: it lands behind the drawn note and fades in as one block.
      void commentsRequest.then((fetched) => {
        if (detailReqRef.current === reqId) applyComments(fetched);
      });
    }
    if (result.status === "ok" && result.detail) {
      const loaded = result.detail;
      setInsightMd(loaded.insight_md ?? "");
      setInsightVersion(loaded.insight_version ?? null);
      setInsightUpdatedAt(loaded.insight_updated_at ?? null);
      // Repaint only when the answer differs from what is already on screen.
      setDetail((cur) => (cur && sameDetail(cur, loaded) ? cur : loaded));
      setDetailError(null);
      setDetailBodyPending(false);
      setDetailPreview(null);
      if (editAfterLoadRef.current === id) {
        editAfterLoadRef.current = null;
        beginEdit(loaded);
      }
    } else if (result.status === "unchanged") {
      setDetailError(null);
      setDetailBodyPending(false);
      setDetailPreview(null);
      // A 304 still means "this note is here": an edit asked for on the way in opens now.
      if (editAfterLoadRef.current === id) {
        const shown = cached ?? cache.detailOf(id);
        editAfterLoadRef.current = null;
        if (shown) {
          beginEdit(shown);
        }
      }
    } else if (result.status === "notfound" || result.status === "trashed") {
      // The address outlived the note. The pane is cleared and the list comes back in the same
      // frame, so a refresh on a deleted note's URL lands on the workspace instead of an error
      // card that the reader has to leave by hand (the report's "조용히 목록으로 돌아가지 않는다").
      // The trash gets its own sentence: the note is still restorable.
      const trashed = result.status === "trashed";
      editAfterLoadRef.current = null;
      clearDetailSurfaces();
      if (window.location.pathname.startsWith("/memo")) {
        window.history.replaceState({ ...(window.history.state ?? {}), memoId: null }, "", `/${window.location.search}`);
      }
      showToast(t(trashed ? "error.pageTrashed" : "error.noteNotFound"));
    } else {
      // A failed fetch must never leave a blank pane behind, but a cached body stays readable.
      editAfterLoadRef.current = null;
      if (!cached) {
        setDetail(null);
        setDetailPreview(null);
      }
      setDetailError("error");
      setDetailBodyPending(false);
    }
    if (detailReqRef.current === reqId) setDetailLoading(false);
  };

  // Home: the whole list, no filter, no open note — one press from anywhere in a note.
  const goHome = () => {
    leaveViewerTest();
    setStatsOpen(false);
    setSearch("");
    setSearchText("");
    setSearchOpen(false);
    setTagFilter(null);
    setFolderFilter(null);
    setActorFilter(null);
    setScope("all");
    setEditing(false);
    closeDetail();
    void loadList("", { scope: "all", folder: null, actor: null, tag: null });
  };

  /**
   * Everything that belongs to the open note, gone in one commit.
   *
   * Split out of `closeDetail` because the browser's own back button arrives here too: a popstate
   * that lands on the list must clear the pane without touching the address it just navigated to.
   */
  const clearDetailSurfaces = () => {
    detailReqRef.current++;
    pendingCommentsScrollRef.current = false;
    openNoteIdRef.current = null;
    setEditorFull(false);
    setEditing(false);
    setSelectedId(null);
    setDetail(null);
    shareReqRef.current++;
    setShareOpen(false);
    setShareInfo(null);
    setDetailShareState("unknown");
    setDetailBodyPending(false);
    setDetailPreview(null);
    setDetailError(null);
    setDetailLoading(false);
  };

  /**
   * Leave the open note for the list.
   *
   * The address is replaced here, in the same frame, instead of popped with `history.back()`.
   * Back is asynchronous: its `popstate` landed after a delete or a sidebar press had already
   * loaded the list, and re-opened `/memo/:id` over it — the pane kept the deleted note's error
   * ("이 메모는 삭제되었거나 더 이상 존재하지 않습니다") while every folder press answered nothing.
   * The history entry count is the same either way; only the timing stops being a race.
   */
  const closeDetail = () => {
    clearDetailSurfaces();
    if (typeof window === "undefined" || !window.location.pathname.startsWith("/memo")) return;
    // Keep a query string the app was opened with; drop the note's address.
    window.history.replaceState({ ...(window.history.state ?? {}), memoId: null }, "", `/${window.location.search}`);
  };

  const handleSaveEdit = async () => {
    // A second press while the first write is still on the wire is not a second save.
    if (editSavingRef.current) return;
    // Read once, at the press: the textarea is no longer React state at this level.
    const body = getDraftText("edit");
    if (!detail || editConflict || !body.trim() || demoMode) return;
    editSavingRef.current = true;
    setEditSaving(true);
    setEditError(null);
    try {
      const res = await fetch(`/api/v1/pages/${detail.id}`, {
        method: "PUT",
        headers: authHeaders(),
        body: JSON.stringify({ expected_version: detail.version, content_md: body, folder: editFolder }),
      });
      if (noteUnauthorized(res)) return;
      if (res.ok) {
        // What we just wrote is what this note now is: keep the cache honest so the pane re-opens
        // instantly and the background revalidation (304) has nothing to correct.
        const saved = (await res.json().catch(() => ({}))) as {
          version?: number;
          title?: string;
          folder?: string;
          pinned?: boolean;
          status?: string;
          updated_at?: string;
          warnings?: unknown;
        };
        // The non-blocking remarks about what was just written (batch 9-D). The save itself is not
        // refused for any of them; they wait in the note's own pane until the reader dismisses them.
        rememberWarnings(detail.id, saved.warnings);
        const prev = cache.detailOf(detail.id) ?? detail;
        const savedDetail = {
          ...prev,
          content_md: body,
          // The header, the tab title and the list row all read this note's title. The answer to
          // the save now carries it, so editing a title no longer leaves the old one in the
          // breadcrumb until the note is re-opened (the live "옛 제목 잔류" report).
          title: saved.title ?? prev.title,
          folder: saved.folder ?? editFolder,
          version: typeof saved.version === "number" ? saved.version : prev.version,
          pinned: saved.pinned ?? prev.pinned,
          status: saved.status ?? prev.status,
          updated_at: saved.updated_at ?? new Date().toISOString(),
        };
        clearEditRecovery(window.location.origin, myActorId ?? myName ?? "local", detail.id);
        cache.setDetail(detail.id, savedDetail);
        // The press feels instant: the read view paints the text that was just accepted (and the
        // version the server answered), so nothing waits for a re-read of the note it already has.
        // Leaving the editor is part of that answer, so it only happens for the note on screen: a
        // save that came back after the reader moved on must not close the editor they just opened.
        if (openNoteIdRef.current === detail.id) {
          setEditing(false);
          setDetail((current) => (current && current.id === detail.id ? { ...current, ...savedDetail } : current));
          setDetailBodyPending(false);
          setDetailPreview(null);
        }
        showToast(t("note.editSaved"));
        // The list (title, version, folder, pinned order) catches up in the background. This used
        // to re-open the note and then reload the list, back to back — two serial round trips on
        // the save button, while the note on screen was already correct. The detail is not
        // re-opened now: a re-read would close an editor the reader had already opened again.
        forgetBootFeed();
        void loadList(searchTermRef.current);
      } else if (res.status === 409) {
        // Optimistic lock lost: someone edited (or moved) this note first. Keep the draft and
        // pull the winning version in, so the difference is on screen next to the choice.
        const code = (await res.text().catch(() => "")).trim();
        if (code === "ERR|page_trashed") {
          setEditError(t("error.pageTrashed"));
          return;
        }
        setEditError(t("note.editConflict"));
        await reloadLatestEdit();
      } else if (res.status === 400) {
        // A body that is only frontmatter is refused as empty — say that instead of "try again".
        const code = (await res.text()).trim();
        setEditError(code === "ERR|empty_content" ? t("note.editEmpty") : t("note.editFailed"));
      } else {
        setEditError(statusMessage(res.status));
      }
    } catch {
      setEditError(t("note.editFailed"));
    } finally {
      editSavingRef.current = false;
      setEditSaving(false);
    }
  };

  const reloadLatestEdit = async () => {
    if (!detail) return;
    // #16: this response belongs to the note that was open when the reload started. If the user
    // switches to another note meanwhile, a late answer must not replace that note's editor.
    const targetId = detail.id;
    try {
      const res = await fetch(`/api/v1/pages/${targetId}`, { headers: authHeaders() });
      // M3: only clear the conflict state when the reload actually succeeded — otherwise the
      // user would keep the stale draft with no warning and silently overwrite the newer note.
      if (!res.ok) return;
      const fresh = (await res.json()) as MemoDetail;
      if (openNoteIdRef.current !== targetId) return;
      // R1/#14: keep what the user typed instead of replacing it, and show the two side by side.
      const myDraft = getDraftText("edit");
      const myFolder = editFolder;
      // #15: only adopt the newest folder when the user never typed their own — otherwise their
      // intentional move would be silently undone by someone else's older change.
      const folderUntouched = myFolder.trim() === editFolderBase.trim();
      setDetail(fresh);
      setEditDraft(fresh.content_md ?? "", "reset");
      if (folderUntouched) {
        setEditFolder(fresh.folder ?? "");
        setEditFolderBase(fresh.folder ?? "");
      }
      setEditError(null);
      setEditing(true);
      if (myDraft.trim() && myDraft !== (fresh.content_md ?? "")) {
        setEditConflict({
          baseVersion: detail.version,
          draft: myDraft,
          latest: fresh.content_md ?? "",
          folderMine: myFolder,
          folderTheirs: fresh.folder ?? "",
        });
      }
    } catch {
      // Network failure: leave the banner and the draft untouched.
    }
  };

  const applySearch = (q: string) => {
    // The press is the trigger for these words: the typing timer (if any) would ask for them again.
    cancelSearchTimer();
    // The list on screen is already these words: pressing again asks the same question, and the
    // report measured exactly that as a second `/query` for one search.
    if (q === search) return;
    setSearch(q);
    // A keyword and a tag are two separate narrowings: searching inside a tag keeps the tag in the
    // request, so the answer is still that tag's notes (the chip used to vanish the moment a
    // search was confirmed, which read as the tag filter clearing itself).
    void loadList(q);
  };

  const changeSort = (next: SortOrder) => {
    if (next === sortOrder) return;
    setSortOrderState(next);
    store("sn2.sort", next);
    void loadList(searchTermRef.current, { sort: next });
  };

  const clearSearch = () => {
    cancelSearchTimer();
    setSearch("");
    setSearchText("");
    // Removing the keyword chip removes the keyword, not the tag the reader filtered by. The two
    // chips are separate narrowings; clearing one used to drop the other from the request too,
    // so pressing × on “검색어” quietly showed the whole workspace again.
    void loadList("");
  };

  const toggleSearch = () => {
    if (searchOpen) {
      setSearchOpen(false);
      if (searchText || search) clearSearch();
      return;
    }
    setSearchOpen(true);
    setSearchText(search);
    window.setTimeout(() => searchRef.current?.focus(), 30);
  };

  useEffect(() => {
    const syncViewerRoute = () => setViewerTestRoute(viewerTestPath());
    window.addEventListener("popstate", syncViewerRoute);
    return () => window.removeEventListener("popstate", syncViewerRoute);
  }, []);

  /** Leave `/viewer-test` without a page load, so the view the reader picked takes the screen. */
  const leaveViewerTest = () => {
    if (viewerTestPath()) window.history.pushState(null, "", "/");
    // Same value -> React bails out, so an ordinary list load costs no extra render.
    setViewerTestRoute((open) => (open ? false : open));
  };

  /** Open the viewer-test page inside the app shell instead of reloading the whole app. */
  const openViewerTest = () => {
    setStatsOpen(false);
    if (typeof window !== "undefined" && !viewerTestPath()) window.history.pushState(null, "", "/viewer-test");
    setViewerTestRoute(true);
  };

  /**
   * A view switch is a request for the list, so an open note goes first.
   *
   * The sidebar's folder, actor and tag rows filtered the list underneath a note that stayed on
   * screen: the highlight moved, the pane did not, and the press read as "아무 반응 없음" (and a
   * deleted note's error stayed there for every press). One place closes the note; every
   * list-shaped action calls it.
   */
  const leaveOpenNote = () => {
    if (selectedId || (typeof window !== "undefined" && window.location.pathname.startsWith("/memo"))) {
      closeDetail();
    }
  };

  const toggleTag = (tag: string) => {
    leaveOpenNote();
    setStatsOpen(false);
    const next = tagFilter === tag ? null : tag;
    setTagFilter(next);
    // A tag is a list view. Pressing one on the activity timeline or the graph screen used to
    // leave the reader there (those scopes return before a list load) with a tag chip and no
    // memos — the count said 23, the screen showed nothing. Come back to the list for it.
    const nextScope: ViewScope = scope === "activity" || scope === "graph" ? "all" : scope;
    if (nextScope !== scope) setScope(nextScope);
    // The filter is re-run on the server, so it applies to every matching note, not just this page.
    void loadList(searchTermRef.current, { scope: nextScope, tag: next });
  };

  // --- Organisation views: every switch reloads the list with its own scope -------------
  const setVisibilityFilter = (next: VisibilityFilter) => {
    if (next === visibilityFilter) return;
    setVisibilityFilterState(next);
    void loadList(searchTermRef.current, { scope: "shared", visibility: next });
  };

  const applyScope = (next: ViewScope) => {
    leaveOpenNote();
    setStatsOpen(false);
    // The viewer-test page is a route: picking another view must leave it, or it keeps the screen
    // while the sidebar answers nothing ("먹통").
    leaveViewerTest();
    setScope(next);
    if (next === "shared") setVisibilityFilterState("public");
    setTagFilter(null);
    if (next === "activity") {
      void loadActivity();
      return;
    }
    if (next === "graph") {
      // The graph screen fetches the whole workspace itself; the note list stays as it was.
      return;
    }
    void loadList(searchTermRef.current, { scope: next, tag: null, visibility: "public" });
  };

  const selectFolder = (folder: string | null) => {
    leaveOpenNote();
    setStatsOpen(false);
    setFolderFilter(folder);
    setScope("all");
    setTagFilter(null);
    void loadList(searchTermRef.current, { scope: "all", folder, tag: null });
  };

  const selectActor = (actor: string | null) => {
    leaveOpenNote();
    setStatsOpen(false);
    setActorFilter(actor);
    // An actor is a note list, like a tag: pressing one on the activity timeline or the graph
    // screen left the reader there (those scopes return before a list load) with the filter set
    // and nothing on screen (state-transition audit, 2026-12-09). Come back to the list.
    const nextScope: ViewScope = scope === "activity" || scope === "graph" ? "all" : scope;
    if (nextScope !== scope) setScope(nextScope);
    void loadList(searchTermRef.current, { scope: nextScope, actor });
  };

  const toggleFolderCollapse = (path: string) => {
    setCollapsedFolders((prev) => (prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]));
  };

  const setMemoFlag = async (field: "pinned" | "status") => {
    if (!detail || demoMode || memoFlagBusyRef.current) return;
    // The request belongs to the note that was open when the button was pressed.
    const targetId = detail.id;
    const action =
      field === "pinned"
        ? detail.pinned
          ? "unpin"
          : "pin"
        : detail.status === "archived"
          ? "unarchive"
          : "archive";
    memoFlagBusyRef.current = true;
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(targetId)}/${action}`, {
        method: "POST",
        headers: authHeaders(),
      });
      if (!res.ok) {
        showToast(statusMessage(res.status));
        return;
      }
      // The flag routes answer with the note's new version/flags — fold them into the cache so the
      // pane never flickers back to the state it had before the press.
      const saved = (await res.json().catch(() => ({}))) as {
        version?: number;
        pinned?: boolean;
        status?: string;
        updated_at?: string;
      };
      cache.patchDetail(targetId, (prev) => ({
        ...prev,
        version: typeof saved.version === "number" ? saved.version : prev.version,
        pinned: saved.pinned ?? prev.pinned,
        status: saved.status ?? prev.status,
        updated_at: saved.updated_at ?? prev.updated_at,
      }));
      if (openNoteIdRef.current === targetId) await openDetail(targetId);
      await loadList(searchTermRef.current);
    } catch {
      showToast(t("error.actionFailed"));
    } finally {
      memoFlagBusyRef.current = false;
    }
  };

  // --- Checklist toggle from the rendered note (indexes task items in reading order) ---
  const toggleTaskAt = async (taskIndex: number) => {
    if (!detail || demoMode || taskBusyRef.current) return;
    // A checklist toggle rewrites the whole body, so two quick taps would race on the version:
    // one at a time, and always against the note it was pressed on.
    const targetId = detail.id;
    const lines = detail.content_md.split("\n");
    let seen = -1;
    let target = -1;
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(lines[i])) {
        seen++;
        if (seen === taskIndex) {
          target = i;
          break;
        }
      }
    }
    if (target < 0) return;
    lines[target] = lines[target].replace(/^(\s*[-*+]\s+\[)([ xX])(\])/, (_m, a: string, b: string, c: string) =>
      `${a}${b.trim() ? " " : "x"}${c}`,
    );
    const nextContent = lines.join("\n");
    taskBusyRef.current = true;
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(targetId)}`, {
        method: "PUT",
        headers: authHeaders(),
        body: JSON.stringify({ expected_version: detail.version, content_md: nextContent }),
      });
      if (res.ok) {
        const saved = (await res.json().catch(() => ({}))) as { version?: number; updated_at?: string };
        cache.patchDetail(targetId, (prev) => ({
          ...prev,
          content_md: nextContent,
          version: typeof saved.version === "number" ? saved.version : prev.version,
          updated_at: saved.updated_at ?? new Date().toISOString(),
        }));
        if (openNoteIdRef.current === targetId) await openDetail(targetId);
        await loadList(searchTermRef.current);
      } else if (res.status === 409) {
        showToast(t("note.editConflict"));
      } else {
        showToast(statusMessage(res.status));
      }
    } catch {
      showToast(t("error.actionFailed"));
    } finally {
      taskBusyRef.current = false;
    }
  };

  // --- Image paste / drop with client-side WebP compression -----------------------------
  // One upload helper for every path (editor paste/drop, clipped web pictures, read-view
  // paste/drop): compress once, POST /api/v1/files once, and report whether the bytes shrank.
  const uploadImageBlob = async (
    blob: Blob,
    filename: string,
  ): Promise<{ url: string; content_type: string; compressed: boolean; originalBytes: number; bytes: number }> => {
    let uploadBlob: Blob = blob;
    let uploadName = filename;
    let compressed = false;
    const originalBytes = blob.size;
    let bytes = blob.size;
    const declared = (blob.type || "").toLowerCase();
    const mime = inlineImageMime({ type: declared, name: filename }) || declared;
    if (mime.startsWith("image/")) {
      const result = await compressImage(new File([blob], filename, { type: mime }), { keepOriginal });
      if (result.compressed) {
        uploadBlob = result.blob;
        uploadName = result.name || filename;
        compressed = true;
        bytes = result.bytes;
      }
    }
    const finalType = uploadBlob.type && uploadBlob.type !== "application/octet-stream"
      ? inlineImageMime(uploadBlob) || uploadBlob.type
      : (mime || uploadBlob.type || "image/png");
    const rejected = guardInlineImageBytes(uploadBlob.size, finalType);
    if (rejected) throw new ImageUploadRejected(rejected);
    const form = new FormData();
    form.set("file", new File([uploadBlob], uploadName, { type: finalType }));
    const res = await fetch("/api/v1/files", {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    if (!res.ok) {
      const text = await res.text();
      if (text.includes("ERR|payload_too_large")) throw new ImageUploadRejected("size");
      if (text.includes("ERR|unsupported_media_type")) throw new ImageUploadRejected("type");
      throw new Error(text);
    }
    const uploaded = (await res.json()) as { url: string; content_type: string };
    return { ...uploaded, compressed, originalBytes, bytes };
  };

  /**
   * Replace the picture behind an inline image line (the editor card's 교체 button): one
   * compress + POST /api/v1/files, then the stored URL goes back to the card, which rewrites
   * only that line's target and keeps its caption.
   */
  const uploadEditorImageFile = async (file: File): Promise<string | null> => {
    if (demoMode) {
      showToast(t("attach.disabledDemo"));
      return null;
    }
    if (!blobEnabled) {
      showToast(t("attach.unavailable"));
      return null;
    }
    const reason = guardInlineImageFile(file);
    if (reason) {
      showToast(t(imageRejectMessageKey(reason)));
      return null;
    }
    setUploading(true);
    try {
      const uploaded = await uploadImageBlob(file, file.name || "image.png");
      if (!/^image\//.test(uploaded.content_type)) {
        showToast(t("attach.failed"));
        return null;
      }
      showToast(
        uploaded.compressed
          ? `${t("img.compressed")} · ${formatBytes(uploaded.originalBytes)} → ${formatBytes(uploaded.bytes)} WebP`
          : t("attach.done"),
      );
      return uploaded.url;
    } catch (err) {
      showToast(t(err instanceof ImageUploadRejected ? imageRejectMessageKey(err.reason) : "attach.failed"));
      return null;
    } finally {
      setUploading(false);
    }
  };

  /** Read the caret/selection synchronously, before any await can move it. */
  const captureCaret = (kind: EditorKind): { start: number; end: number } => {
    // A note with inline images is a stack of textareas: the block editor reports the caret in
    // whole-body offsets through the bridge. Without it (plain text) this is the same
    // textarea read as before.
    if (kind === "edit") {
      const bridged = getEditSelectionGlobal();
      if (bridged) return bridged;
    }
    if (kind === "draft") {
      const bridged = getDraftSelectionGlobal();
      if (bridged) return bridged;
    }
    const value = editorValue(kind);
    const el = editorEl(kind);
    return {
      start: el?.selectionStart ?? value.length,
      end: el?.selectionEnd ?? value.length,
    };
  };

  /**
   * Drop `pending://<jobId>` placeholder(s) for the given files at the captured caret and register
   * each local preview, so the strip under the textarea shows the picture in the same tick as the
   * paste — before the WebP pass and the upload have even started. The caret is captured by the
   * caller BEFORE any await (`compressImage`, `fetch`): reading `selectionStart` after an upload
   * put the image at a caret that had already moved.
   */
  const insertPendingEditorImages = (kind: EditorKind, files: File[], caret: { start: number; end: number }): string[] => {
    const jobIds: string[] = [];
    const placeholders: string[] = [];
    for (const file of files) {
      const jobId = nextImageJobId("img");
      jobIds.push(jobId);
      try {
        if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
          registerPendingPreview(jobId, URL.createObjectURL(file));
        }
      } catch {
        // No object URL (or a blocked one): the strip still shows an "업로드 중" tile.
      }
      const alt = (file.name || "image").replace(/[[\]]/g, "");
      placeholders.push(`![${alt}](pending://${jobId})`);
    }
    const value = editorValue(kind);
    // One paragraph per image: a paste at `연결|이` becomes `연결\n\n![…](…)\n\n이`, never inline.
    applyEditorResult(kind, insertBlockText(value, caret.start, caret.end, placeholders.join("\n\n")));
    return jobIds;
  };

  /** Swap one placeholder for its final Markdown without disturbing text typed meanwhile. */
  const settleEditorPendingImage = (kind: EditorKind, jobId: string, replacement: string) => {
    const current = editorValue(kind);
    const next = replacePendingToken(current, jobId, replacement);
    if (next === current) return;
    const bridged = kind === "edit" ? getEditSelectionGlobal() : kind === "draft" ? getDraftSelectionGlobal() : null;
    const el = editorEl(kind);
    const caret = bridged ? bridged.start : el ? el.selectionStart : null;
    const delta = next.length - current.length;
    setDraftText(kind, next);
    if (bridged) {
      requestAnimationFrame(() => {
        const pos = Math.max(0, Math.min(next.length, (caret ?? next.length) + delta));
        if (kind === "edit") setEditSelectionGlobal(pos, pos);
        else setDraftSelectionGlobal(pos, pos);
      });
      return;
    }
    if (!el) return;
    requestAnimationFrame(() => {
      el.focus();
      const pos = Math.max(0, Math.min(next.length, (caret ?? next.length) + delta));
      el.setSelectionRange(pos, pos);
    });
  };

  /**
   * Upload pasted/dropped image files. The caret range is captured synchronously by the event
   * handler before this runs; every placeholder is placed once, at that range, as its own
   * paragraph, and each is then swapped for the uploaded Markdown.
   */
  const uploadImageFiles = async (
    kind: EditorKind,
    files: File[],
    caret: { start: number; end: number },
  ): Promise<boolean> => {
    if (files.length === 0) return false;
    if (demoMode) {
      showToast(t("attach.disabledDemo"));
      return false;
    }
    if (!blobEnabled) {
      showToast(t("attach.unavailable"));
      return false;
    }
    let rejection: InlineImageReject | null = null;
    const accepted = files.filter((file) => {
      const reason = guardInlineImageFile(file);
      if (reason) rejection = reason;
      return !reason;
    });
    if (!accepted.length) {
      showToast(t(imageRejectMessageKey(rejection)));
      return false;
    }
    setUploading(true);
    // One paste is one undo step: the placeholder insert and every upload that settles into
    // Markdown later share a history group (Ctrl+Z removes the picture in one press).
    const group = beginDraftGroup(kind);
    const jobIds = insertPendingEditorImages(kind, accepted, caret);
    let allOk = true;
    let compressedCount = 0;
    let originalBytes = 0;
    let bytes = 0;
    try {
      for (let i = 0; i < accepted.length; i += 1) {
        const file = accepted[i];
        const jobId = jobIds[i];
        const safeName = (file.name || "image").replace(/[[\]]/g, "");
        try {
          const result = await uploadImageBlob(file, file.name || "image.png");
          const markdown = /^image\//.test(result.content_type)
            ? `![${safeName}](${result.url})`
            : `[${safeName}](${result.url})`;
          settleEditorPendingImage(kind, jobId, markdown);
          if (result.compressed) {
            compressedCount += 1;
            originalBytes += result.originalBytes;
            bytes += result.bytes;
          }
        } catch (err) {
          if (err instanceof ImageUploadRejected) rejection = err.reason;
          // A failed upload leaves readable text (the alt/name) rather than a dead pending:// link.
          settleEditorPendingImage(kind, jobId, safeName || "image");
          allOk = false;
        } finally {
          clearPendingPreview(jobId);
        }
      }
      if (rejection) {
        showToast(t(imageRejectMessageKey(rejection)));
      } else if (!allOk) {
        showToast(compressedCount > 0 ? t("attach.partial").replace("{n}", String(accepted.length - compressedCount)) : t("attach.failed"));
      } else if (compressedCount > 0) {
        showToast(`${t("img.compressed")} · ${formatBytes(originalBytes)} → ${formatBytes(bytes)} WebP`);
      } else {
        showToast(t("attach.done"));
      }
      return allOk && !rejection;
    } finally {
      endDraftGroup(kind, group);
      setUploading(false);
    }
  };

  // --- Rich clipboard: a web page or document paste becomes Markdown, not a wall of HTML ---
  const uploadClipBlob = async (blob: Blob, filename: string): Promise<{ url: string; content_type: string }> => {
    const uploaded = await uploadImageBlob(blob, filename);
    return { url: uploaded.url, content_type: uploaded.content_type };
  };

  const insertRichClip = async (
    kind: EditorKind,
    html: string,
    plain: string,
    caret?: { start: number; end: number },
  ): Promise<void> => {
    // Capture the caret BEFORE `convertHtmlToMarkdown` awaits: reading selectionStart afterwards
    // put the clip where the cursor had already drifted to.
    const range = caret ?? captureCaret(kind);
    const insertClipMarkdown = (text: string) => {
      const value = editorValue(kind);
      // An image-only clip (e.g. a picture dragged from another page) becomes its own paragraph;
      // a clip of prose keeps flowing at the caret as before.
      const result = isImageOnlyMarkdown(text)
        ? insertBlockText(value, range.start, range.end, text)
        : insertText(value, range.start, range.end, text);
      applyEditorResult(kind, result);
    };
    let group: string | null = null;
    try {
      const converted = await convertHtmlToMarkdown(html);
      let markdown = converted.markdown || plain;
      if (!markdown.trim()) return;

      if (!blobEnabled) {
        // Without R2 nothing can be stored. Remote pictures stay usable through the Worker image
        // proxy (hotlink/CORS hosts still render), and an inline data URI collapses to its alt
        // text instead of pushing a base64 photo into the note body.
        markdown = rewriteExternalImagesToProxy(dropDataImages(markdown));
        insertClipMarkdown(markdown);
        return;
      }

      // Each remote image becomes a placeholder first, so the text appears immediately and every
      // upload swaps only its own token (the rest of the note is never rewritten).
      const jobs: Array<{ jobId: string; src: string; alt: string }> = [];
      for (const src of converted.imageSources) {
        if (!supportsImageSrc(src) || jobs.length >= 20) continue;
        const altPattern = new RegExp(`!\\[([^\\]\\n]*)\\]\\(${escapeRegExp(src)}\\)`);
        const alt = altPattern.exec(markdown)?.[1] ?? "";
        const jobId = nextImageJobId("clip");
        markdown = markdown.replace(altPattern, () => imagePlaceholder(jobId, alt, jobs.length + 1, converted.imageSources.length));
        // The strip under the editor shows the clipped picture through the same-origin proxy
        // while the bytes are fetched and re-uploaded.
        registerPendingPreview(jobId, /^data:/i.test(src) ? src : proxyImageUrl(src));
        jobs.push({ jobId, src, alt });
      }

      // Placeholder insert + each upload settling share one undo step.
      group = beginDraftGroup(kind);
      insertClipMarkdown(markdown);
      if (jobs.length === 0) {
        showToast(t("attach.done"));
        return;
      }

      const { replacements, failed } = await runClipUploads(jobs, { upload: uploadClipBlob });
      let next = editorValue(kind);
      for (const job of jobs) {
        // A failed upload keeps readable text (the alt) rather than a dead pending:// link.
        next = replacePendingToken(next, job.jobId, replacements.get(job.jobId) ?? job.alt);
        clearPendingPreview(job.jobId);
      }
      applyEditorResult(kind, { text: next, selStart: next.length, selEnd: next.length });
      showToast(failed > 0 ? t("attach.failed") : t("attach.done"));
    } catch {
      showToast(t("attach.failed"));
    } finally {
      if (group !== null) endDraftGroup(kind, group);
    }
  };

  const handleEditorPaste = async (kind: EditorKind, event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    // DataTransfer is emptied once the event loop turns, so every read happens before any await.
    const data = event.clipboardData;
    const html = data?.getData("text/html") ?? "";
    const plain = data?.getData("text/plain") ?? "";
    const uriList = data?.getData("text/uri-list") ?? "";
    // `items` holds a copied screenshot in some browsers, `files` in others: read both (deduped).
    const imageFiles = imageFilesFromDataTransfer(data) as unknown as File[];
    const uriImages = !html.trim() && imageFiles.length === 0 ? imageUrlsFromUriList(uriList) : [];
    if (!html.trim() && imageFiles.length === 0 && uriImages.length === 0) return;
    // The caret is read synchronously NOW; nothing below may read it again after an await.
    const caret = captureCaret(kind);
    event.preventDefault();
    // Chrome/Whale/Edge "Copy image" puts BOTH the bitmap (items/files) and a bare
    // `<img src="…">` HTML fragment on the clipboard. Upload the bitmap: it is the exact picture
    // the reader saw, while the URL may be hotlink-blocked, a foreign blob:, or the original
    // site Google's preview loads from — none of which the proxy can fetch. HTML that carries
    // prose is a real text clip and still goes through the rich-clip conversion.
    if (imageFiles.length > 0 && !htmlHasProse(html)) {
      await uploadImageFiles(kind, imageFiles, caret);
      return;
    }
    if (html.trim()) {
      await insertRichClip(kind, html, plain, caret);
      return;
    }
    if (uriImages.length > 0) {
      await insertRichClip(kind, uriImages.map((src) => `<img src="${src}">`).join(""), plain, caret);
      return;
    }
    await uploadImageFiles(kind, imageFiles, caret);
  };

  const handleEditorDrop = async (kind: EditorKind, event: ReactDragEvent<HTMLTextAreaElement>) => {
    const data = event.dataTransfer;
    const html = data?.getData("text/html") ?? "";
    const plain = data?.getData("text/plain") ?? "";
    const uriList = data?.getData("text/uri-list") ?? "";
    const files = Array.from(data?.files ?? []);
    const htmlFiles = files.filter((file) => file.type === "text/html" || /\.(html?|xhtml)$/i.test(file.name));
    // An image file can arrive through both `files` and the HTML clip; keep one copy of each.
    const imageFiles = imageFilesFromDataTransfer(data).filter((file) => isImageFile(file)) as unknown as File[];
    // A drag from another web page that carries only a URL list (no HTML, no file) still lands.
    const uriImages = htmlFiles.length === 0 && !html.trim() && imageFiles.length === 0 ? imageUrlsFromUriList(uriList) : [];
    if (htmlFiles.length === 0 && !html.trim() && imageFiles.length === 0 && uriImages.length === 0) return;
    // Capture the caret before the first await (reading file.text() used to shift the insertion).
    const caret = captureCaret(kind);
    event.preventDefault();
    if (htmlFiles.length > 0) {
      let pos = caret;
      for (const file of htmlFiles) {
        if (file.size > 512 * 1024) {
          showToast(t("attach.failed"));
          continue;
        }
        try {
          const raw = await file.text();
          const block = wrapHtmlAsSandboxBlock(raw);
          if (!block) continue;
          const value = getDraftText(kind);
          const start = Math.min(pos.start, value.length);
          const end = Math.min(pos.end, value.length);
          const prefix = start > 0 && value[start - 1] !== "\n" ? "\n\n" : "";
          const suffix = end < value.length && value[end] !== "\n" ? "\n\n" : "\n";
          const result = insertText(value, start, end, `${prefix}${block}${suffix}`);
          applyEditorResult(kind, result);
          pos = { start: result.selEnd, end: result.selEnd };
        } catch {
          showToast(t("attach.failed"));
        }
      }
      await uploadImageFiles(kind, imageFiles, pos);
      return;
    }
    // A dragged picture can carry an <img src> fragment too; the bitmap wins over the URL.
    if (imageFiles.length > 0 && !htmlHasProse(html)) {
      await uploadImageFiles(kind, imageFiles, caret);
      return;
    }
    if (html.trim()) {
      await insertRichClip(kind, html, plain, caret);
      return;
    }
    if (uriImages.length > 0) {
      await insertRichClip(kind, uriImages.map((src) => `<img src="${src}">`).join(""), plain, caret);
      return;
    }
    await uploadImageFiles(kind, imageFiles, caret);
  };

  // --- Read view: paste / drop an image straight onto the note (no edit mode needed) -------
  /** Forget the previews for these jobs and release whatever object URLs they held. */
  const clearReadPreviews = (ids: string[]) => {
    if (ids.length === 0) return;
    for (const id of ids) {
      const url = readPreviewUrlsRef.current.get(id);
      if (url === undefined) continue;
      readPreviewUrlsRef.current.delete(id);
      if (url.startsWith("blob:")) {
        try {
          if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
        } catch {
          // Nothing to release.
        }
      }
    }
    const idSet = new Set(ids);
    setReadUploadPreviews((prev) => {
      const next = prev.filter((p) => !idSet.has(p.id));
      return next.length === prev.length ? prev : next;
    });
  };

  /**
   * Append uploaded image Markdown to a note and save it with the existing PUT endpoint
   * (`expected_version` optimistic lock). A 409 re-reads the note once and re-appends, so a
   * paste that raced another writer still lands instead of being dropped.
   */
  const appendImagesToNote = async (
    noteId: string,
    blocks: string[],
  ): Promise<{ ok: boolean; message?: string }> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const live = cache.detailOf(noteId) ?? (detailNowRef.current?.id === noteId ? detailNowRef.current : null);
      if (!live || typeof live.content_md !== "string") return { ok: false, message: t("attach.failed") };
      const nextContent = appendMarkdownImages(live.content_md, blocks);
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(noteId)}`, {
        method: "PUT",
        headers: authHeaders(),
        body: JSON.stringify({ expected_version: live.version, content_md: nextContent }),
      });
      if (res.ok) {
        const saved = (await res.json().catch(() => ({}))) as {
          version?: number;
          title?: string;
          folder?: string;
          pinned?: boolean;
          status?: string;
          updated_at?: string;
          warnings?: unknown;
        };
        rememberWarnings(noteId, saved.warnings);
        const savedDetail: MemoDetail = {
          ...live,
          content_md: nextContent,
          title: saved.title ?? live.title,
          folder: saved.folder ?? live.folder,
          version: typeof saved.version === "number" ? saved.version : live.version,
          pinned: saved.pinned ?? live.pinned,
          status: saved.status ?? live.status,
          updated_at: saved.updated_at ?? new Date().toISOString(),
        };
        cache.setDetail(noteId, savedDetail);
        if (openNoteIdRef.current === noteId) {
          setDetail((cur) => (cur && cur.id === noteId ? { ...cur, ...savedDetail } : cur));
        }
        forgetBootFeed();
        void loadList(searchTermRef.current);
        return { ok: true };
      }
      if (res.status === 409) {
        const fresh = await fetch(`/api/v1/pages/${encodeURIComponent(noteId)}`, { headers: authHeaders() });
        if (!fresh.ok) {
          return {
            ok: false,
            message: fresh.status === 404 ? t("error.noteNotFound") : t("attach.failed"),
          };
        }
        const latest = (await fresh.json()) as MemoDetail;
        cache.setDetail(noteId, latest);
        if (openNoteIdRef.current === noteId) {
          setDetail((cur) => (cur && cur.id === noteId ? latest : cur));
        }
        continue;
      }
      if (res.status === 404) return { ok: false, message: t("error.noteNotFound") };
      return { ok: false, message: statusMessage(res.status) };
    }
    return { ok: false, message: t("note.editConflict") };
  };

  /**
   * Read-view paste or drop: upload the pictures, append them to the note body and save — the
   * picture is on screen from the first tick (a local preview at the end of the note) while the
   * WebP pass and the upload run; the saved Markdown replaces it in the same place.
   */
  const handleReadImageInput = async (
    input: { files?: File[]; html?: string; uriList?: string },
    noteId?: string,
  ): Promise<void> => {
    const targetId = noteId ?? openNoteIdRef.current;
    if (!targetId) return;
    if (demoMode) {
      showToast(t("attach.disabledDemo"));
      return;
    }
    if (myRole === "read") {
      showToast(t("note.editDemoNote"));
      return;
    }
    if (!blobEnabled) {
      showToast(t("attach.unavailable"));
      return;
    }
    const note = cache.detailOf(targetId) ?? (detailNowRef.current?.id === targetId ? detailNowRef.current : null);
    if (!note || typeof note.content_md !== "string") return;

    type ReadJob =
      | { id: string; kind: "file"; file: File }
      | { id: string; kind: "remote"; src: string; name: string };
    const jobs: ReadJob[] = [];
    for (const file of input.files ?? []) {
      if (!isImageFile(file)) continue;
      if (jobs.length >= 20) break;
      jobs.push({ id: nextImageJobId("read"), kind: "file", file });
    }
    if (jobs.length === 0) {
      const html = (input.html ?? "").trim();
      const sources: string[] = [];
      if (html && htmlHasImage(html)) {
        try {
          const converted = await convertHtmlToMarkdown(html);
          for (const src of converted.imageSources) {
            if (src && supportsImageSrc(src) && !sources.includes(src)) sources.push(src);
          }
        } catch {
          // An unreadable HTML payload simply falls through to the URL list (if any).
        }
      }
      if (sources.length === 0) {
        for (const src of imageUrlsFromUriList(input.uriList ?? "")) {
          if (!sources.includes(src)) sources.push(src);
        }
      }
      for (const src of sources.slice(0, 20)) {
        jobs.push({ id: nextImageJobId("read"), kind: "remote", src, name: imageNameFromUrl(src) });
      }
    }
    if (jobs.length === 0) return;

    // Immediate previews: local object URLs for files, the same-origin proxy for web images.
    const previews: ReadUploadPreview[] = [];
    for (const job of jobs) {
      let url = "";
      if (job.kind === "file") {
        try {
          if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
            url = URL.createObjectURL(job.file);
          }
        } catch {
          url = "";
        }
      } else {
        url = /^data:/i.test(job.src) ? job.src : proxyImageUrl(job.src);
      }
      if (!url) continue;
      readPreviewUrlsRef.current.set(job.id, url);
      previews.push({
        id: job.id,
        noteId: targetId,
        url,
        name: job.kind === "file" ? job.file.name || "image" : job.name,
      });
    }
    if (previews.length > 0) setReadUploadPreviews((prev) => [...prev, ...previews]);
    const jobIds = jobs.map((job) => job.id);

    const task = async (): Promise<void> => {
      try {
        const uploadedFiles = new Map<string, string>();
        const uploadedRemote = new Map<string, string>();
        let failed = 0;
        let compressedCount = 0;
        let originalBytes = 0;
        let bytes = 0;
        for (const job of jobs) {
          if (job.kind !== "file") continue;
          try {
            const result = await uploadImageBlob(job.file, job.file.name || "image.png");
            const safeName = (job.file.name || "image").replace(/[[\]]/g, "");
            uploadedFiles.set(
              job.id,
              /^image\//.test(result.content_type) ? `![${safeName}](${result.url})` : `[${safeName}](${result.url})`,
            );
            if (result.compressed) {
              compressedCount += 1;
              originalBytes += result.originalBytes;
              bytes += result.bytes;
            }
          } catch {
            failed += 1;
          }
        }
        const remoteJobs = jobs.filter((job): job is Extract<ReadJob, { kind: "remote" }> => job.kind === "remote");
        if (remoteJobs.length > 0) {
          const { replacements, failed: remoteFailed } = await runClipUploads(
            remoteJobs.map((job) => ({ jobId: job.id, src: job.src, alt: job.name })),
            {
              upload: async (blob, filename) => {
                const result = await uploadImageBlob(blob, filename);
                if (result.compressed) {
                  compressedCount += 1;
                  originalBytes += result.originalBytes;
                  bytes += result.bytes;
                }
                return { url: result.url, content_type: result.content_type };
              },
            },
          );
          failed += remoteFailed;
          for (const job of remoteJobs) {
            const markdown = replacements.get(job.id);
            if (markdown) uploadedRemote.set(job.id, markdown);
          }
        }
        // Keep paste/drop order; a remote target that was not an image is not added as one.
        const blocks: string[] = [];
        for (const job of jobs) {
          const block = job.kind === "file" ? uploadedFiles.get(job.id) : uploadedRemote.get(job.id);
          if (!block) continue;
          if (job.kind === "remote" && !block.startsWith("![")) {
            failed += 1;
            continue;
          }
          blocks.push(block);
        }
        if (blocks.length === 0) {
          showToast(t("attach.failed"));
          return;
        }
        const saved = await appendImagesToNote(targetId, blocks);
        if (!saved.ok) {
          showToast(saved.message ?? t("attach.failed"));
          return;
        }
        if (failed > 0) {
          showToast(t("attach.partial").replace("{n}", String(failed)));
        } else if (compressedCount > 0) {
          showToast(`${t("img.compressed")} · ${formatBytes(originalBytes)} → ${formatBytes(bytes)} WebP`);
        } else {
          showToast(t("attach.done"));
        }
      } catch {
        showToast(t("attach.failed"));
      } finally {
        clearReadPreviews(jobIds);
      }
    };
    // One upload/save at a time, so a second paste reads the version the first one just wrote.
    readUploadChainRef.current = readUploadChainRef.current.then(task, task);
  };

  const handleCreate = async () => {
    const content = getDraftText("draft");
    if (submitting || uploading || !content.trim()) return;
    if (/\]\(pending:\/\//.test(content)) {
      showToast(t("attach.waitUpload"));
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/ingest", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ content, ...(composerFolder.trim() ? { folder: composerFolder.trim() } : {}) }),
      });
      if (res.ok) {
        const created = (await res.json().catch(() => ({}))) as { id?: string; title?: string; warnings?: unknown };
        setDraft("", "reset");
        // Warnings for the note that was just written belong to that note, not to a toast that
        // scrolls away: they are filed under its id and wait in its pane (batch 9-D).
        if (created.id) rememberWarnings(created.id, created.warnings);
        const count = Array.isArray(created.warnings) ? created.warnings.length : 0;
        forgetBootFeed();
        await loadList(searchTermRef.current);
        if (count > 0 && created.id) {
          showToast(t("mdWarn.createdWith").replace("{n}", String(count)), {
            label: t("mdWarn.title").replace("{n}", String(count)),
            run: () => void openDetail(created.id!),
          });
        }
      } else {
        // A silent failure left the draft looking saved-but-lost; say what happened (M9).
        showToast(statusMessage(res.status));
      }
    } catch {
      showToast(t("error.createFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!detail) return;
    const targetId = detail.id;
    // The confirm dialog never outlives the answer. It used to stay open on a refused delete, and
    // its full-screen overlay swallowed every sidebar press after it (the workspace looked dead).
    setDeleteOpen(false);
    // What a deletion looks like on screen, whichever way the server said it happened.
    const trashed = async (version?: number) => {
      // The card under the pointer when the dialog closes must not warm this note: a warm read
      // of a trashed note answers 404 in the console for no reason.
      cache.markDeleted(targetId);
      cache.patchDetail(targetId, (prev) => ({
        ...prev,
        status: "trashed",
        version: typeof version === "number" ? version : prev.version,
      }));
      cache.forgetComments(targetId);
      closeDetail();
      forgetBootFeed();
      await loadList(searchTermRef.current);
      // The trash badge counts the note just deleted, even when the list is filtered.
      void loadSummary();
      // A soft delete is reversible for as long as the toast lives: offer the way back instead
      // of making the reader open the trash dialog to undo a mis-tap.
      showToast(t("note.trashed"), { label: t("note.undo"), run: () => void restoreTrashed(targetId) });
    };
    try {
      const res = await fetch(`/api/v1/pages/${targetId}`, { method: "DELETE", headers: authHeaders() });
      if (res.ok) {
        const saved = (await res.json().catch(() => ({}))) as { version?: number; deleted_at?: string };
        await trashed(saved.version);
        return;
      }
      // Already trashed elsewhere (404) or refused while it left anyway (409 on a write D1 applied):
      // the note is not coming back to this pane, so the list is the only truthful screen.
      if (res.status === 404 || (await pageGone(targetId))) {
        await trashed();
        return;
      }
      showToast(statusMessage(res.status));
    } catch {
      showToast(t("error.deleteFailed"));
    }
  };

  const handleInsight = async () => {
    if (!detail || insightLoading || detailBodyPending) return;
    const targetId = detail.id;
    setInsightLoading(true);
    try {
      const res = await fetch("/api/v1/app/insights", {
        method: "POST",
        headers: authHeaders(),
        // The server reads the note and stamps the version the insight describes, so the panel
        // can say whether it still matches the body after an edit.
        body: JSON.stringify({ memo_id: targetId }),
      });
      if (res.ok) {
        const j = await res.json();
        // The reader may have opened another note while the model was thinking; its insight
        // must not appear under this one.
        if (openNoteIdRef.current !== targetId) return;
        const summary = j.summary || "";
        const insightVersionNow = typeof j.insight_version === "number" ? j.insight_version : detail.version;
        const insightUpdatedNow = typeof j.insight_updated_at === "string" ? j.insight_updated_at : new Date().toISOString();
        setInsightMd(summary);
        setInsightVersion(insightVersionNow);
        setInsightUpdatedAt(insightUpdatedNow);
        setDetail((cur) =>
          cur && cur.id === targetId
            ? {
                ...cur,
                insight_md: summary,
                insight_version: insightVersionNow,
                insight_updated_at: insightUpdatedNow,
              }
            : cur,
        );
        // The note cache is what repaints the note when the reader leaves and comes back: without
        // this, the cached body (fetched before the insight existed) painted an empty panel and
        // the fresh ETag could not help because the cache held the old text ("AI 생성하고 나갔다
        // 들어오면 글이 사라짐").
        cache.patchDetail(targetId, (prev) => ({
          ...prev,
          insight_md: summary,
          insight_version: insightVersionNow,
          insight_updated_at: insightUpdatedNow,
        }));
      } else {
        showToast(t("error.insightFailed"));
      }
    } catch {
      showToast(t("error.insightFailed"));
    } finally {
      setInsightLoading(false);
    }
  };

  const handleDeleteInsight = async () => {
    if (!detail || insightLoading || detailBodyPending) return;
    const targetId = detail.id;
    setInsightLoading(true);
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(targetId)}/insight`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (!res.ok) {
        showToast(t("error.actionFailed"));
        return;
      }
      if (openNoteIdRef.current !== targetId) return;
      setInsightMd("");
      setInsightVersion(null);
      setInsightUpdatedAt(null);
      setDetail((cur) =>
        cur && cur.id === targetId
          ? { ...cur, insight_md: null, insight_version: null, insight_updated_at: null }
          : cur,
      );
      cache.patchDetail(targetId, (prev) => ({
        ...prev,
        insight_md: null,
        insight_version: null,
        insight_updated_at: null,
      }));
    } catch {
      showToast(t("error.actionFailed"));
    } finally {
      setInsightLoading(false);
    }
  };

  const handleWikiClick = async (title: string) => {
    const res = await fetch(`/api/v1/query?q=${encodeURIComponent(title)}&limit=1`, { headers: authHeaders() });
    if (!res.ok) return;
    const j = await res.json();
    const hit = j.items?.[0];
    setWikiPreview({
      title,
      summary: hit ? hit.summary_l0 : "No matching note yet.",
    });
  };

  /**
   * Import the chosen markdown files.
   *
   * Returns whether anything was imported, so the dialog can say what happened instead of
   * closing on a failure. The list is accepted as Files too: the dialog holds the picked files in
   * its own state (so it can show what is about to be sent) rather than posting on `change`.
   */
  const handleImportFiles = async (fileList: FileList | File[] | null): Promise<boolean> => {
    const picked = Array.from(fileList ?? []);
    if (picked.length === 0) return false;
    const files: Array<{ path: string; content: string }> = [];
    for (const f of picked) {
      if (f.name.endsWith(".md") || f.name.endsWith(".txt")) {
        files.push({ path: f.name, content: await f.text() });
      }
    }
    if (files.length === 0) {
      showToast(t("import.none"));
      return false;
    }
    try {
      const res = await fetch("/api/v1/import", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ files }),
      });
      if (res.ok) {
        setImportOpen(false);
        await loadList(searchTermRef.current);
        return true;
      }
      showToast(statusMessage(res.status));
      return false;
    } catch {
      showToast(t("error.importFailed"));
      return false;
    }
  };

  const exportObsidian = async () => {
    const res = await fetch("/api/v1/export/obsidian", {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "braidlog-obsidian.zip";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const openStats = async () => {
    // The stats screen is a main-column view: it replaces the viewer-test route like any other.
    leaveOpenNote();
    leaveViewerTest();
    setStatsError(null);
    setStatsOpen(true);
    setStatsLoading(true);
    try {
      const r = await fetch("/api/v1/agent/stats", { headers: authHeaders() });
      if (r.ok) {
        setStatsRows((await r.json().catch(() => ({}))).agents ?? []);
        return;
      }
      // An empty table behind a refused request read as "no agents yet"; say which refusal it was.
      setStatsRows([]);
      setStatsError(r.status === 403 ? "forbidden" : "error");
    } catch {
      setStatsRows([]);
      setStatsError("error");
    } finally {
      setStatsLoading(false);
    }
  };

  // --- Copy helper: clipboard API first, hidden textarea fallback for older webviews ---
  // Access management, the trash and version history act on the shell's state; they live in
  // their own hook so the file keeps one owner for that state.
  const { copyText, loadTokens, openInvite, createInvite, shareInvite, changeTokenRole, revokeToken,
    openTrash, restoreTrashed, purgeTrashed, openHistory, selectHistory, restoreVersion } = useCollabSurfaces({
    authHeaders, cache, demoMode, detail, historyPick, historyRows,
    inviteBusy, inviteExpiry, inviteKind, inviteName, inviteRole, inviteShare, loadList, loadSummary,
    myRole, openDetail, openNoteIdRef, search, setHistoryBusy, setHistoryCurrent, setHistoryOpen,
    setHistoryPick, setHistoryRows, setInviteBusy, setInviteMsg, setInviteName, setInviteOpen,
    setInviteOutput, setInviteShare, setTokens, setTokensError, setTokensLoading, setTrashBusy,
    setTrashOpen, setTrashRows, showToast, statusMessage, t,
  });

  // --- Comments ---
  const postComment = async () => {
    if (!detail || demoMode || commentBusy || (!commentDraft.trim() && commentImages.length === 0)) return;
    // The request, the cache and the cleared draft all belong to the note the writer was on;
    // a reply that lands after they moved on is cached under *its* id and nowhere else.
    const targetId = detail.id;
    // Text plus every photo is one column with the server's byte cap; say so before a 400 does.
    if (!fitsCommentContent(commentDraft, commentImages)) {
      showToast(t("comments.imageTooLarge"));
      return;
    }
    const text = commentContent(commentDraft, commentImages);
    setCommentBusy(true);
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(targetId)}/comments`, {
        method: "POST",
        headers: authHeaders(),
        // A reply rides the same endpoint: `parent_id` is the comment this one answers (the server
        // flattens a reply to a reply onto the thread root and @mentions the targeted author).
        body: JSON.stringify({ content: text, ...(commentReplyTo ? { parent_id: commentReplyTo.id } : {}) }),
      });
      if (res.ok) {
        const data = (await res.json()) as { comment: CommentRow };
        // What we just wrote is the note's discussion now: keep the cache honest so reopening the
        // note paints this comment at 0ms instead of flashing it in again.
        const base = cache.commentsOf(targetId) ?? (openNoteIdRef.current === targetId ? comments : []);
        const next = [...base, data.comment];
        rememberComments(targetId, next);
        if (openNoteIdRef.current === targetId) {
          setComments(next);
          setCommentDraft("");
          setCommentImages([]);
          setCommentReplyTo(null);
        } else {
          setCommentReplyTo(null);
        }
      } else {
        showToast(statusMessage(res.status));
      }
    } catch {
      showToast(t("error.actionFailed"));
    } finally {
      setCommentBusy(false);
    }
  };

  // --- Edit / delete one comment -------------------------------------------------------------
  // The list is the note's discussion in the cache and on screen, so an edit replaces the row and
  // a delete removes it — a reload is not needed to see the result, and reopening the note paints
  // the corrected discussion at 0ms.
  const updateComment = async (commentId: string, content: string): Promise<boolean> => {
    const targetId = detail?.id ?? openNoteIdRef.current;
    if (!targetId || demoMode || !content.trim()) return false;
    try {
      const res = await fetch(`/api/v1/comments/${encodeURIComponent(commentId)}`, {
        method: "PATCH",
        headers: authHeaders(),
        body: JSON.stringify({ content: content.trim() }),
      });
      if (!res.ok) {
        showToast(statusMessage(res.status));
        return false;
      }
      const data = (await res.json()) as { comment: CommentRow };
      const base = cache.commentsOf(targetId) ?? (openNoteIdRef.current === targetId ? comments : []);
      const next = base.map((row) => (row.id === commentId ? { ...row, ...data.comment } : row));
      rememberComments(targetId, next);
      if (openNoteIdRef.current === targetId) setComments(next);
      showToast(t("comments.edited"));
      return true;
    } catch {
      showToast(t("error.actionFailed"));
      return false;
    }
  };

  const deleteComment = async (commentId: string): Promise<boolean> => {
    const targetId = detail?.id ?? openNoteIdRef.current;
    if (!targetId || demoMode) return false;
    try {
      const res = await fetch(`/api/v1/comments/${encodeURIComponent(commentId)}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (!res.ok && res.status !== 404) {
        showToast(statusMessage(res.status));
        return false;
      }
      const base = cache.commentsOf(targetId) ?? (openNoteIdRef.current === targetId ? comments : []);
      // Deleting a top-level comment takes its one-level replies with it (the server deletes the
      // same rows), so the cache never keeps a reply whose parent is gone.
      const next = base.filter((row) => row.id !== commentId && row.parent_id !== commentId);
      rememberComments(targetId, next);
      if (openNoteIdRef.current === targetId) setComments(next);
      if (commentReplyTo && (commentReplyTo.id === commentId || commentReplyTo.parent_id === commentId)) {
        setCommentReplyTo(null);
      }
      showToast(t("comments.deleted"));
      return true;
    } catch {
      showToast(t("error.actionFailed"));
      return false;
    }
  };

  // --- Markdown toolbar (composer + inline editor) ---
  const { editorValue, editorEl, applyEditorResult, runToolbarAction,
    pickEditorFile, handleEditorFile } = useEditorActions({
    setUploading,
    blobEnabled, demoMode, draftRef, editRef, setToolbarTarget, showToast, t, token,
    toolbarFileRef, toolbarTarget,
  });


  const historyPreview = historyRows.find((row) => row.id === historyPick) ?? null;

  const headings = headingsOf(detail?.content_md ?? "");

  const statsSource = allItems.length > 0 ? allItems : items;

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    // #12: the workspace list is authoritative, and it now carries the same scope as the note
    // list, so a count always equals what pressing the tag shows.
    for (const row of globalTags) counts.set(row.tag, row.count);
    const unfiltered = scope === "all" && folderFilter === null && !actorFilter && !tagFilter;
    // Before `/tags` answers, the workspace total from `/summary` is the honest list — it is a
    // database count, not the tags of the first page. The first-40 derivation below is the last
    // resort (offline), never the painted first frame.
    if (counts.size === 0 && unfiltered && summaryLoaded && summary) {
      for (const row of summary.tags) counts.set(row.tag, row.count);
    }
    // 2026-12-25: the first-40 local derivation was removed. Under the boot snapshot it painted
    // the cached page's tag count (125) for a frame and then jumped to the workspace's (139) —
    // the 2026-12-23 gate's "태그 125→139". Until /tags or /summary answers, the sidebar shows a
    // dash instead of a number the loaded page cannot prove.
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
  }, [statsSource, globalTags, summary, summaryLoaded, scope, folderFilter, actorFilter, tagFilter]);

  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of globalTags) map.set(row.tag, row.count);
    return map;
  }, [globalTags]);

  const visibleItems = useMemo<MemoSummary[]>(() => {
    const pendingQuery = searchOpen ? searchText.trim() : "";
    let rows: MemoSummary[];
    if (searchOpen && pendingQuery !== search) {
      const needle = pendingQuery.toLowerCase();
      rows = (scope === "shared" ? items : allItems).filter((item) => matchesListText(item, needle));
    } else {
      rows = scope === "pinned" ? items.filter((item) => Boolean(item.pinned)) : items;
    }
    if (folderFilter !== null) {
      // Narrow to the folder (and its descendants) only when the rows on hand actually cover it:
      // the server page for a newly tapped folder is already on its way, and an empty list for a
      // frame is worse than a steady one.
      const prefix = `${folderFilter}/`;
      const inFolder = rows.filter((item) => item.folder === folderFilter || (item.folder ?? "").startsWith(prefix));
      if (inFolder.length > 0) rows = inFolder;
    }
    return rows;
  }, [allItems, folderFilter, items, scope, search, searchOpen, searchText, tagFilter]);

  // Distinct actors across the loaded notes, with their kind: a person who writes here is a
  // person, not one more robot in the count. Once `/summary` answers, the whole cast is used —
  // the header's agent count and the chips under it then name the same people.
  const actorKinds = useMemo(() => {
    const map = new Map<string, "human" | "agent">();
    if (summaryLoaded && summary) {
      for (const row of summary.actors) {
        // The server already decided the kind from `human_users`; the local guess is only a
        // fallback for a name it did not classify.
        map.set(row.name, row.kind === "human" ? "human" : actorKind(row.name, row.kind));
      }
      return map;
    }
    for (const item of statsSource) {
      if (!item.last_actor || map.has(item.last_actor)) continue;
      map.set(item.last_actor, actorKind(item.last_actor, item.actor_kind));
    }
    return map;
  }, [statsSource, summary, summaryLoaded]);
  const actorCounts = useMemo(() => {
    const counts = { human: 0, agent: 0 };
    for (const kind of actorKinds.values()) counts[kind] += 1;
    return counts;
  }, [actorKinds]);
  const agentTotal = summaryLoaded ? actorCounts.agent : null;
  const humanTotal = summaryLoaded ? actorCounts.human : null;
  const actorOptions = useMemo(
    () =>
      [...actorKinds.entries()]
        .map(([name, kind]) => ({ name, kind }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [actorKinds],
  );

  // Who the avatar modal offers: this person first, then everyone who has written here.
  const avatarActors = useMemo(
    () => avatarActorList(myName ?? myActorId, myRole, actorOptions),
    [myName, myActorId, myRole, actorOptions],
  );

  // What the shell reads: the screen's state, its handlers, and the derived values it draws.
  const readOnly = demoMode || myRole === "read";
  // Same tuple `loadList` settles under: a search/filter change is pending until its own answer lands.
  const currentViewKey = JSON.stringify([search.trim(), scope, folderFilter, actorFilter, tagFilter, sortOrder, scope === "shared" ? visibilityFilter : null]);
  const listPending = listSettledKey !== currentViewKey;
  return { listPending, locale, setLocale, t, theme, setTheme, motion, setMotion, themeMenuOpen, setThemeMenuOpen, accountMenuOpen,
    setAccountMenuOpen, accountSub, setAccountSub, token, pwOpen, setPwOpen, pwCurrent, setPwCurrent, pwNext,
    setPwNext, pwConfirm, setPwConfirm, pwBusy, pwMsg, setPwMsg, dragMemoId, setDragMemoId, dropFolder,
    setDropFolder, dropTrash, setDropTrash, shareOpen, setShareOpen, shareBusy, shareInfo, detailShareState, patchVisibility, commentAttachBusy,
    commentDropHot, setCommentDropHot, shareCopied, setShareCopied, shareState, sharePanelRef, toastAction, dismissToast, sessionKey, readOnly, statsError, pwPanelRef, detailPaneRef,
    drawerOverlayRef, toastRef, viewMode, setViewMode, items, workspaceTotal, listLoading, listError, totalNotes,
    summary, summaryLoaded, tagsLoaded, loadSummary,
    nextCursor, loadingMore, search, setSearch, searchText, setSearchText, searchOpen, setSearchOpen, tagFilter,
    setTagFilter, scope, setScope, visibilityFilter, setVisibilityFilter, folders, folderPaths, foldersLoaded, folderFilter, setFolderFilter, collapsedFolders,
    actorFilter, setActorFilter, activityRows, activityLoading, activityError, lightbox, setLightbox, docPreview,
    setDocPreview, viewerTestRoute, openViewerTest, historyDiff, setHistoryDiff, inviteExpiry, setInviteExpiry, keepOriginal,
    setKeepOriginal, composerFolder, setComposerFolder, composerTab, setComposerTab, editFolder, editFolderBase, setEditFolder,
    setEditFolderBase, editorTab, setEditorTab, uploading, readUploadPreviews, handleReadImageInput, selectedId, detail, detailLoading, detailError,
    submitting, demoMode, blobEnabled, drawerOpen, setDrawerOpen, dragX, setDragX, dragging, setDragging,
    noteWarnings, dismissWarnings,
    swipeRef, prefetchDetail, detailBodyPending, detailPreview, detailContentRef, commentsFadeRef, outlineWidth,
    setOutlineWidth, mainRef, searchRef, insightMd, insightVersion, insightUpdatedAt, insightLoading, copied, setCopied, deleteOpen, setDeleteOpen,
    editing, setEditing, editSaving, editError, setEditError, editConflict,
    setEditConflict, wikiPreview, setWikiPreview, statsOpen, setStatsOpen, statsRows, statsLoading, importOpen, setImportOpen,
    myRole, myName, myActorId, avatarsOpen, setAvatarsOpen, avatarActors, inviteOpen, setInviteOpen, inviteKind, setInviteKind, inviteName, setInviteName, inviteRole, setInviteRole,
    inviteBusy, inviteMsg, setInviteMsg, inviteOutput, setInviteOutput, inviteShare, setInviteShare, tokens, tokensLoading, tokensError, trashOpen,
    setTrashOpen, trashRows, trashBusy, historyOpen, setHistoryOpen, historyRows, historyCurrent, historyPick,
    setHistoryPick, selectHistory, historyBusy, comments, commentsLoading, commentsError, commentDraft, setCommentDraft,
    commentReplyTo, setCommentReplyTo,
    updateReady, reloadForUpdate,
    commentBusy, commentFileRef, commentImages, setCommentImages, toast, draftRef, editRef, toolbarFileRef, composerFull, setComposerFull,
    editorFull, setEditorFull, showToast, loadList, loadActivity, loadMore, signIn, signOut, changePassword,
    dropTargetProps, trashDropProps, folderActions: { create: createFolder, rename: renameFolder, remove: deleteFolder, moveUncategorized: moveUncategorizedToFolder }, hideEmptyUncategorized, toggleHideEmptyUncategorized, moveMemoToFolder, trashMemoById, openShare, setShareEnabled, setShareExpiry, shareUrl, attachCommentFiles, detailId,
    loadComments, drawerPanelRef, editAfterLoadRef, openDetailForEdit, openDetail, goHome, closeDetail,
    handleSaveEdit, reloadLatestEdit, applySearch, clearSearch, toggleSearch, toggleTag, applyScope, selectFolder,
    sortOrder, changeSort,
    selectActor, toggleFolderCollapse, setMemoFlag, toggleTaskAt, handleEditorPaste, handleEditorDrop,
    handleCreate, handleDelete, handleInsight, handleDeleteInsight, handleWikiClick, handleImportFiles, exportObsidian, openStats,
    copyText, loadTokens, openInvite, createInvite, shareInvite, changeTokenRole, revokeToken, openTrash,
    restoreTrashed, purgeTrashed, openHistory, restoreVersion, postComment, updateComment, deleteComment, runToolbarAction, pickEditorFile,
    handleEditorFile, uploadEditorImageFile, historyPreview, headings, allTags, tagCounts, agentCount: agentTotal, humanCount: humanTotal, visibleItems, actorOptions };
}
