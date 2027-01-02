import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { DragEvent as ReactDragEvent } from "react";
import { commentContent, fitsCommentContent } from "../lib/comment-photos";
import { animateBodyIn, animateDetailIn, animateFade, animateIn, animatePopover, applyMotionSetting, EASE_PRIMARY, paneDuration } from "../lib/motion";
import { actorKind } from "../lib/actor";
import { RUNNING_BUILD_SHA, fetchServerBuildSha, decideUpdate, clearAutoReloadGuard } from "../lib/app-update";
import { stored, store } from "../lib/session-store";
import { getDraftText } from "../lib/draft-store";
import { avatarActorList } from "../lib/avatar-actors";
import { headingsOf } from "../lib/note-utils";
import { listCacheKey } from "./useListCache";
import { defaultFeedCacheKeys, normalizeSummary, summaryCacheKey } from "./boot-feed";
import { matchesListText, sortParams, type ActivityListBody, type FolderListBody, type ListPageBody, type SortOrder, type TagListBody } from "./workspace/list-types";
import { useCollabSurfaces } from "./workspace/useCollabSurfaces";
import type { ActivityRow, CommentRow, FolderRow, MemoSummary, ViewScope, VisibilityFilter } from "../types";

import { useWorkspaceState } from "./workspace/useWorkspaceState";
import { useShare } from "./workspace/useShare";
import { useSession } from "./workspace/useSession";
import { useNoteEditor } from "./workspace/useNoteEditor";
import { useNoteDetail } from "./workspace/useNoteDetail";
import { useAttachments } from "./workspace/useAttachments";
export type { ShareInfo, ShareExpiry } from "./workspace/useShare";

export function useWorkspace() {
  const state = useWorkspaceState();
  const {
    theme, motion, locale, lightbox, setLightbox, docPreview, setDocPreview, deleteOpen, setDeleteOpen,
    shareOpen, setShareOpen, pwOpen, setPwOpen, inviteOpen, setInviteOpen, trashOpen, setTrashOpen,
    historyOpen, setHistoryOpen, importOpen, setImportOpen, avatarsOpen, setAvatarsOpen, wikiPreview,
    setWikiPreview, composerFull, setComposerFull, editorFull, setEditorFull, themeMenuOpen,
    setThemeMenuOpen, accountMenuOpen, accountSub, setAccountMenuOpen, setAccountSub, drawerOpen,
    setDrawerOpen, searchOpen, setSearchOpen, statsOpen, setStatsOpen, authHeaders, searchTermRef, scope,
    visibilityFilter, folderFilter, actorFilter, tagFilter, sortOrder, listShownKeyRef, listReqRef,
    listQueryRef, listCache, setItems, setTotalNotes, setNextCursor, setAllItems, setWorkspaceTotal,
    setListError, setListLoading, setListSettledKey, listAbortRef, demoMode, token, noteUnauthorized, cache,
    warmTopNotes, setActivityRows, setActivityError, setActivityLoading, setFolders, setFolderPaths,
    setFoldersLoaded, tagsReqRef, setGlobalTags, setTagsLoaded, setSummary, setSummaryLoaded, nextCursor,
    loadingMore, setLoadingMore, showToast, t, items, allItems, totalNotes, setFolderFilter,
    setHideEmptyUncategorized, folders, detail, statusMessage, dragMemoId, setDropFolder, setDragMemoId,
    setDropTrash, editing, commentDraft, commentImages, submitting, commentBusy, publicShareRoute,
    setUpdateReady, missingNoteNotice, setMissingNoteNotice, draftRef, selectedId, detailPaneRef, detailBodyPending, detailContentRef,
    commentsLoading, commentsFadedRef, commentsInstantRef, commentsFadeRef, comments, drawerOverlayRef,
    toast, toastRef, searchText, search, cancelSearchTimer, searchTimerRef, setSearch, setTagFilter, mainRef,
    setSearchText, setActorFilter, setScope, setEditing, setSortOrderState, searchRef, setViewerTestRoute,
    viewerTestPath, setVisibilityFilterState, setCollapsedFolders, memoFlagBusyRef, openNoteIdRef,
    taskBusyRef, setSubmitting, composerFolder, setDraft, rememberWarnings, insightLoading,
    setInsightLoading, setInsightMd, setInsightVersion, setInsightUpdatedAt, setDetail, setStatsError,
    setStatsLoading, setStatsRows, historyPick, historyRows, inviteBusy, inviteExpiry, inviteKind,
    inviteName, inviteRole, inviteShare, myRole, setHistoryBusy, setHistoryCurrent, setHistoryPick,
    setHistoryRows, setInviteBusy, setInviteMsg, setInviteName, setInviteOutput, setInviteShare, setTokens,
    setTokensError, setTokensLoading, setTrashBusy, setTrashRows, setCommentBusy, commentReplyTo,
    rememberComments, setComments, setCommentDraft, setCommentImages, setCommentReplyTo, globalTags,
    summaryLoaded, summary, myName, myActorId, listSettledKey, setLocale, setTheme, setMotion, dropFolder,
    dropTrash, shareBusy, shareInfo, detailShareState, toastAction, dismissToast, statsError, viewMode,
    setViewMode, workspaceTotal, listLoading, listError, tagsLoaded, folderPaths, foldersLoaded,
    collapsedFolders, activityRows, activityLoading, activityError, viewerTestRoute, historyDiff,
    setHistoryDiff, setInviteExpiry, keepOriginal, setKeepOriginal, setComposerFolder, composerTab,
    setComposerTab, editFolder, editFolderBase, setEditFolder, setEditFolderBase, detailLoading, detailError,
    blobEnabled, dragX, setDragX, dragging, setDragging, noteWarnings, dismissWarnings, swipeRef,
    prefetchDetail, detailPreview, outlineWidth, setOutlineWidth, insightMd, insightVersion,
    insightUpdatedAt, copied, setCopied, editError, setEditError, editConflict, setEditConflict, statsRows,
    statsLoading, setInviteKind, setInviteRole, inviteMsg, inviteOutput, tokens, tokensLoading, tokensError,
    trashRows, trashBusy, historyCurrent, historyBusy, commentsError, updateReady, editRef,
    hideEmptyUncategorized, editAfterLoadRef,
  } = state;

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
      if (noteUnauthorized(res)) return false;
      // 404 is the server's "not here". A network error or a 5xx is not evidence that it left,
      // so the caller keeps the note on screen and says what failed instead.
      return res.status === 404;
    } catch {
      return false;
    }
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
      if (noteUnauthorized(res)) return;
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

  const {
    setShareCopied, readShareState, applyShare, patchVisibility, shareCopied, shareState,
    sharePanelRef, openShare, setShareEnabled, setShareExpiry, shareUrl, resetSharePanel,
  } = useShare({ state });
  const {
    signIn, pwCurrent, setPwCurrent, pwNext, setPwNext, pwConfirm, setPwConfirm, pwBusy, pwMsg, setPwMsg,
    sessionKey, pwPanelRef, signOut, changePassword,
  } = useSession({ state, loadList, resetSharePanel });
  const {
    editSaving, beginEdit, editorTab, setEditorTab, handleSaveEdit, reloadLatestEdit,
  } = useNoteEditor({ state, forgetBootFeed, loadList });
  const {
    openDetail, closeDetail, detailId, loadComments, openDetailForEdit,
  } = useNoteDetail({ state, loadList, loadSummary, beginEdit, readShareState, applyShare });
  const {
    uploading, commentAttachBusy, commentDropHot, setCommentDropHot, readUploadPreviews,
    handleReadImageInput, commentFileRef, toolbarFileRef, attachCommentFiles, handleEditorPaste,
    handleEditorDrop, runToolbarAction, pickEditorFile, handleEditorFile, uploadEditorImageFile,
  } = useAttachments({ state, forgetBootFeed, loadList });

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
      if (noteUnauthorized(res)) return false;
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
      if (noteUnauthorized(res)) return false;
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
      if (noteUnauthorized(res)) return false;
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
      if (noteUnauthorized(res)) return false;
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
      if (noteUnauthorized(res)) return;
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
      if (noteUnauthorized(res)) return;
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
      setUpdateReady(decision === "prompt" ? serverSha : null);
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

  useEffect(() => {
    setMissingNoteNotice(null);
  }, [scope, folderFilter, tagFilter, actorFilter, visibilityFilter, search]);

  const reloadForUpdate = () => {
    clearAutoReloadGuard();
    window.location.reload();
  };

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
  }, [selectedId, selectedId ? 0 : items.length]);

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
      if (noteUnauthorized(res)) return;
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
      const patch = (prev: typeof detail) => saved.version && saved.version < prev.version ? prev : ({
        ...prev,
        version: typeof saved.version === "number" ? saved.version : prev.version,
        pinned: saved.pinned ?? prev.pinned,
        status: saved.status ?? prev.status,
        updated_at: saved.updated_at ?? prev.updated_at,
      });
      cache.patchDetail(targetId, patch);
      setDetail(prev => prev?.id === targetId ? patch(prev) : prev);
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
      if (noteUnauthorized(res)) return;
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
      if (noteUnauthorized(res)) return;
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
      if (noteUnauthorized(res)) return;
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
      if (noteUnauthorized(res)) return;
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
      if (noteUnauthorized(res)) return;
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
    if (noteUnauthorized(res)) return;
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
      if (noteUnauthorized(res)) return false;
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
    if (noteUnauthorized(res)) return;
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
      if (noteUnauthorized(r)) return;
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
    authHeaders, noteUnauthorized, cache, demoMode, detail, historyPick, historyRows,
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
      if (noteUnauthorized(res)) return;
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
      if (noteUnauthorized(res)) return false;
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
      if (noteUnauthorized(res)) return false;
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
    updateReady, setUpdateReady, reloadForUpdate, missingNoteNotice, setMissingNoteNotice,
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
