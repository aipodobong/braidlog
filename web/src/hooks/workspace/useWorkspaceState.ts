import { useEffect, useRef, useState } from "react";
import { createTranslator, isLocaleLoaded, loadLocale, type Locale } from "../../i18n";
import { syncFileAuthCookie } from "../../lib/file-auth-cookie";
import { applyMotionSetting, readMotionSetting, type MotionSetting } from "../../lib/motion";
import { remembered, sessionToken, stored } from "../../lib/session-store";
import { setDraftText, type DraftWriteMode } from "../../lib/draft-store";
import { useNoteCache } from "../useNoteCache";
import { useListCache } from "../useListCache";
import { readBootState } from "../boot-feed";
import { type SortOrder, type WorkspaceSummary } from "./list-types";
import { useToasts } from "./useToasts";
import type { ActivityRow, CommentRow, FolderRow, HistoryRow, MarkdownWarning, MemoDetail, MemoSummary, ShareState, Role, TokenRow, TrashRow, ViewScope, VisibilityFilter } from "../../types";
import type { ShareInfo } from "./share-types";

function useSessionState() {
  const [token, setToken] = useState<string>(sessionToken);
  useEffect(() => {
    syncFileAuthCookie(token, remembered(token));
  }, [token]);
  // Batch 8-D: the snapshot this reader's last visit wrote, read here — synchronously, inside the
  // first render — so the feed's first card does not wait for an effect and, through it, for
  // `/api/v1/query`. `token` is empty on the sign-in screen, and that read returns nothing.
  const [boot] = useState(() => readBootState(token));
  const [pwOpen, setPwOpen] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  // Collaboration & admin surfaces: who am I, invites, trash, history, comments.
  const [myRole, setMyRole] = useState<Role | null>(null);
  // The signed-in person's username (null for an agent token, which has no username).
  const [myName, setMyName] = useState<string | null>(null);
  // The token's own actor id (`owner-node`, `demo-visitor`, `podobong`): the profile picture is
  // drawn from it, so it is the same face the bylines use rather than the word "사람".
  const [myActorId, setMyActorId] = useState<string | null>(null);
  const authHeaders = () => ({
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    "Content-Type": "application/json",
  });

  /** A public share page must not wake the workspace's own read routes behind it. */
  const publicShareRoute =
    typeof window !== "undefined" && /^\/p\/(?:shr_)?[A-Za-z0-9]+\/?$/.test(window.location.pathname);
  /**
   * A rejected credential ends the session everywhere, not just on the list: reset the reader's
   * surfaces and let the shell show the sign-in door again.
   */
  const noteUnauthorized = (res: Response): boolean => {
    if (res.status !== 401 || demoMode) return false;
    window.dispatchEvent(new CustomEvent("sn2-unauthorized"));
    return true;
  };

  return {
    boot, token, pwOpen, setPwOpen, authHeaders, demoMode, noteUnauthorized, setMyRole, setMyName,
    setMyActorId, setToken, publicShareRoute, setDemoMode, myActorId, myName, myRole,
  };
}

function useNoteDetailState(token: string) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemoDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<"notfound" | "error" | null>(null);
  const detailReqRef = useRef(0);
  // The note currently painted (kept readable from async read-view uploads).
  const detailNowRef = useRef<MemoDetail | null>(null);
  useEffect(() => {
    detailNowRef.current = detail;
  }, [detail]);
  // #16: which note the pane is actually showing. An async answer (history, reload-latest) that
  // comes back after the user moved to another note is discarded instead of repainting that note.
  const openNoteIdRef = useRef<string | null>(null);
  // The session's note cache (bodies, discussion, prefetch, 304 revalidation). It also drops
  // everything when the credential changes, because a different reader is a different session.
  const cache = useNoteCache(token);
  const { readDetail, readComments, prefetchDetail, rememberComments, warmTopNotes } = cache;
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

  return {
    cache, warmTopNotes, pendingCommentsScrollRef, openNoteIdRef, detailReqRef, setSelectedId, setDetail,
    setDetailBodyPending, setDetailPreview, setDetailLoading, setDetailError, detail, readComments,
    selectedId, detailBodyPending, detailContentRef, commentsFadedRef, commentsInstantRef, commentsFadeRef,
    readDetail, detailNowRef, rememberComments, detailLoading, detailError, prefetchDetail, detailPreview,
  };
}

function useNoteEditorState() {
  const [editFolder, setEditFolder] = useState("");
  // The folder as it was when editing started, so a reload knows whether the user typed their own
  // value (keep it) or never touched it (adopt whatever the newest version says).
  const [editFolderBase, setEditFolderBase] = useState("");
  const [editing, setEditing] = useState(false);
  const setEditDraft = (next: string | ((prev: string) => string), mode: DraftWriteMode = "record") => setDraftText("edit", next, mode);
  const [editError, setEditError] = useState<string | null>(null);
  // R1/#14: what the user had typed when a 409 arrived, kept next to the version that won.
  const [editConflict, setEditConflict] = useState<{
    baseVersion?: number;
    draft: string;
    latest: string;
    folderMine: string;
    folderTheirs: string;
  } | null>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const [editorFull, setEditorFull] = useState(false);
  // Editing straight from the list: open the note, then flip the editor on with its content
  // already in the draft (the detail arrives after the click, so this runs on the loaded note).
  const editAfterLoadRef = useRef<string | null>(null);

  return {
    editorFull, setEditorFull, setEditing, setEditDraft, setEditFolder, setEditFolderBase, setEditError,
    setEditConflict, editing, editAfterLoadRef, editConflict, editFolder, editFolderBase, editRef, editError,
  };
}

function useAttachmentsState() {
  // Photos attached to the next comment. They live beside the text instead of inside it, so the
  // textarea never shows a 200 KB data URI.
  const [commentImages, setCommentImages] = useState<string[]>([]);
  // Optimistic until `/health` answers: the attach button used to sit disabled for the first
  // frames of every load (2026-12-23 gate P3). If the deployment has no blob store the health
  // answer flips it off; a click before that simply gets the server's ERR|blob_not_configured.
  const [blobEnabled, setBlobEnabled] = useState(true);

  return {
    setCommentImages, commentImages, setBlobEnabled, blobEnabled,
  };
}

function useShareState() {
  // Share link dialog for the open note.
  const [shareOpen, setShareOpen] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareInfo, setShareInfo] = useState<ShareInfo | null>(null);
  const [detailShareState, setDetailShareState] = useState<ShareState>("unknown");
  const shareReqRef = useRef(0);

  return {
    shareOpen, setShareOpen, setShareInfo, shareReqRef, setDetailShareState, setShareBusy, shareInfo,
    detailShareState, shareBusy,
  };
}

function useWorkspaceShell({ boot, token }: ReturnType<typeof useSessionState>) {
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

  // Drag & drop: a note card carried onto a sidebar folder, or onto the trash.
  const [dragMemoId, setDragMemoId] = useState<string | null>(null);
  const [dropFolder, setDropFolder] = useState<string | null>(null);
  const [dropTrash, setDropTrash] = useState(false);
  // The comment this reply is being written for (one-level threads): the banner above the
  // comment box reads `↪ @author님에게 답글 작성 중` and the next post sends `parent_id`.
  const [commentReplyTo, setCommentReplyTo] = useState<CommentRow | null>(null);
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
  // The composer's text and the inline editor's body live outside React (`lib/draft-store`): they
  // used to be state at this root, so every keystroke — and every chunk of a long paste — repainted
  // the sidebar tree, the 40-card list and the modals. Only the textarea subscribes now; the
  // handlers below read the store when they run, so an async reply writes over what was typed.
  const setDraft = (next: string | ((prev: string) => string), mode: DraftWriteMode = "record") => setDraftText("draft", next, mode);
  const [submitting, setSubmitting] = useState(false);

  // Mobile drawer swipe state (zero flash on close)
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const swipeRef = useRef<{ x: number; y: number; active: boolean | null }>({ x: 0, y: 0, active: null });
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
  // The search term the screen is on, readable from a callback that was created in an earlier
  // render: a save that answered 300 ms later used to reload the list with the term that was on
  // screen when the button was pressed, not the one the reader has since typed.
  const searchTermRef = useRef(search);
  // Kept in an effect rather than assigned during render: a render React throws away must not
  // leave the ref pointing at a term the screen never showed.
  useEffect(() => {
    searchTermRef.current = search;
  }, [search]);
  // The list surfaces' snapshot cache: the note list, the folder tree, the tag counts and the
  // activity feed paint from the last answer in 0 ms and revalidate behind it with If-None-Match.
  const listCache = useListCache(token);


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
  const [wikiPreview, setWikiPreview] = useState<{ title: string; summary: string } | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsRows, setStatsRows] = useState<Array<{ agent_id: string; calls: number; res_bytes: number }>>([]);
  const [importOpen, setImportOpen] = useState(false);
  // 아바타 설정: one face per person and agent (a modal, because it edits everyone's picture).
  const [avatarsOpen, setAvatarsOpen] = useState(false);
  const [hideEmptyUncategorized, setHideEmptyUncategorized] = useState(() => stored("sn2.hideEmptyUncategorized") === "1");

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
  const [updateReady, setUpdateReady] = useState<string | null>(null);
  const [missingNoteNotice, setMissingNoteNotice] = useState<"error.pageTrashed" | "error.noteNotFound" | null>(null);
  // The toast and its timer: one owner, so a second message cannot be cut short by the
  // first one's timeout.
  const { toast, toastAction, setToast, setToastAction, toastTimerRef, showToast, dismissToast } = useToasts();
  const [statsError, setStatsError] = useState<"forbidden" | "error" | null>(null);

  // Markdown toolbar (composer + inline editor): cursors, uploads and fullscreen.
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const [composerFull, setComposerFull] = useState(false);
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

  return {
    theme, motion, locale, lightbox, setLightbox, docPreview, setDocPreview, deleteOpen, setDeleteOpen,
    inviteOpen, setInviteOpen, trashOpen, setTrashOpen, historyOpen, setHistoryOpen, importOpen,
    setImportOpen, avatarsOpen, setAvatarsOpen, wikiPreview, setWikiPreview, composerFull, setComposerFull,
    themeMenuOpen, setThemeMenuOpen, accountMenuOpen, accountSub, setAccountMenuOpen, setAccountSub,
    drawerOpen, setDrawerOpen, searchOpen, setSearchOpen, statsOpen, setStatsOpen, items, allItems,
    activityRows, searchTermRef, scope, visibilityFilter, folderFilter, actorFilter, tagFilter, sortOrder,
    listShownKeyRef, listReqRef, listQueryRef, listCache, setItems, setTotalNotes, setNextCursor,
    setAllItems, setWorkspaceTotal, setListError, setListLoading, setListSettledKey, listAbortRef,
    setActivityRows, setActivityError, setActivityLoading, setFolders, setFolderPaths, setFoldersLoaded,
    tagsReqRef, setGlobalTags, setTagsLoaded, setSummary, setSummaryLoaded, nextCursor, loadingMore,
    setLoadingMore, showToast, t, totalNotes, setSearch, setSearchText, setTagFilter, setScope,
    setFolderFilter, setCollapsedFolders, setActorFilter, setDraft, setComposerFolder, setComposerTab,
    setSubmitting, setComments, setCommentsError, setCommentsLoading, setCommentDraft, setCommentReplyTo,
    setCommentBusy, setInsightMd, setInsightLoading, setInviteName, setInviteMsg, setInviteOutput,
    setInviteShare, setTokens, setTokensError, setTokensLoading, setTrashRows, setHistoryRows,
    setHistoryPick, setStatsRows, setStatsError, setDragX, setDragging, setDragMemoId, setDropFolder,
    setDropTrash, setToast, setToastAction, toastTimerRef, setHideEmptyUncategorized, folders, statusMessage,
    dragMemoId, commentDraft, submitting, commentBusy, setUpdateReady, missingNoteNotice, setMissingNoteNotice, draftRef, detailPaneRef,
    commentsLoading, comments, drawerOverlayRef, toast, toastRef, searchText, search, cancelSearchTimer,
    searchTimerRef, mainRef, setInsightVersion, setInsightUpdatedAt, rememberWarnings, setSortOrderState,
    searchRef, setViewerTestRoute, viewerTestPath, setVisibilityFilterState, memoFlagBusyRef, taskBusyRef,
    keepOriginal, composerFolder, insightLoading, setStatsLoading, historyPick, historyRows, inviteBusy,
    inviteExpiry, inviteKind, inviteName, inviteRole, inviteShare, setHistoryBusy, setHistoryCurrent,
    setInviteBusy, setTrashBusy, commentReplyTo, globalTags, summaryLoaded, summary, listSettledKey,
    setLocale, setTheme, setMotion, dropFolder, dropTrash, toastAction, dismissToast, statsError, viewMode,
    setViewMode, workspaceTotal, listLoading, listError, tagsLoaded, folderPaths, foldersLoaded,
    collapsedFolders, activityLoading, activityError, viewerTestRoute, historyDiff, setHistoryDiff,
    setInviteExpiry, setKeepOriginal, composerTab, dragX, dragging, noteWarnings, dismissWarnings, swipeRef,
    outlineWidth, setOutlineWidth, insightMd, insightVersion, insightUpdatedAt, copied, setCopied, statsRows,
    statsLoading, setInviteKind, setInviteRole, inviteMsg, inviteOutput, tokens, tokensLoading, tokensError,
    trashRows, trashBusy, historyCurrent, historyBusy, commentsError, updateReady, hideEmptyUncategorized,
  };
}

/** Initialise shared state before wiring actions that can reset several surfaces at once. */
export function useWorkspaceState() {
  const session = useSessionState();
  const detail = useNoteDetailState(session.token);
  const editor = useNoteEditorState();
  const attachments = useAttachmentsState();
  const share = useShareState();
  const shell = useWorkspaceShell(session);
  return { ...session, ...detail, ...editor, ...attachments, ...share, ...shell };
}

export type WorkspaceState = ReturnType<typeof useWorkspaceState>;
