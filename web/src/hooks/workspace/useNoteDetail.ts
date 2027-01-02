import { useEffect, useRef, useState } from "react";
import { handleBackPop } from "../../lib/back-stack";
import { store } from "../../lib/session-store";
import { notePath, noteTargetFromLocation, noteTargetFromUrl, type NoteLinkTarget } from "../../lib/note-link";
import { previewSummary, stripWikiMarks } from "../../lib/note-utils";
import type { CommentsFetch, MemoDetail } from "../../types";
import type { ShareInfo } from "./share-types";
import { sameDetail } from "./detail-utils";

import type { WorkspaceState } from "./useWorkspaceState";
import { shareStateOf } from "./useShare";

interface Dependencies {
  state: WorkspaceState;
  loadList: (query?: string) => Promise<void>;
  loadSummary: () => Promise<void>;
  beginEdit: (note: MemoDetail) => void;
  readShareState: (id: string) => Promise<ShareInfo | null>;
  applyShare: (id: string, info: ShareInfo) => void;
}

export function useNoteDetail({ state, loadList, loadSummary, beginEdit, readShareState, applyShare }: Dependencies) {
  const {
    items, allItems, activityRows, detail, setCommentsLoading, cache, setCommentsError, readComments,
    openNoteIdRef, setComments, setCommentDraft, setCommentReplyTo, token, publicShareRoute, scope,
    folderFilter, actorFilter, tagFilter, sortOrder, visibilityFilter, pendingCommentsScrollRef,
    setSelectedId, setDetail, setDetailBodyPending, setDetailPreview, setDetailError, selectedId,
    detailBodyPending, commentsLoading, comments, editAfterLoadRef, mainRef, detailReqRef, setCommentImages,
    setShareInfo, setDetailShareState, setEditing, setEditConflict, setEditFolderBase, setInsightMd,
    setInsightVersion, setInsightUpdatedAt, commentsInstantRef, commentsFadedRef, shareReqRef, setShareBusy,
    readDetail, setDetailLoading, setMissingNoteNotice, setEditorFull, setShareOpen,
  } = state;

  const lastDetailFetchRef = useRef<{ id: string; at: number } | null>(null);
  const [commentsScrollTick, setCommentsScrollTick] = useState(0);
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
    setMissingNoteNotice(null);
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
    const cached = cache.detailOf(id) ?? (detail?.id === id && !detailBodyPending ? detail : null);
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
      if (loaded.id && loaded.id !== id && openNoteIdRef.current === id) {
        // A short id prefix in the address (`/memo/ada08f9e`) resolves to the full id on the
        // server. Remember the resolved id so the guards that compare `openNoteIdRef.current`
        // with `detail.id` (history rows, comments) compare like with like.
        openNoteIdRef.current = loaded.id;
        setSelectedId(loaded.id);
      }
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
      setMissingNoteNotice(trashed ? "error.pageTrashed" : "error.noteNotFound");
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

  return {
    openDetail, closeDetail, detailId, loadComments, openDetailForEdit,
  };
}
