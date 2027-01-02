import { useEffect, useRef, useState } from "react";
import { syncFileAuthCookie } from "../../lib/file-auth-cookie";
import { clearReaderData, remembered, saveSession } from "../../lib/session-store";
import { clearAvatarMap, loadAvatars } from "../../lib/avatars";
import { readInviteToken } from "../../lib/note-utils";
import type { Role } from "../../types";
import { atExpiry } from "./detail-utils";

import type { WorkspaceState } from "./useWorkspaceState";

interface Dependencies {
  state: WorkspaceState;
  loadList: (query?: string) => Promise<void>;
  resetSharePanel: () => void;
}

export function useSession({ state, loadList, resetSharePanel }: Dependencies) {
  const {
    cache, listCache, pendingCommentsScrollRef, openNoteIdRef, detailReqRef, listReqRef, setSelectedId,
    setDetail, setDetailBodyPending, setDetailPreview, setDetailLoading, setDetailError, setEditing,
    setEditDraft, setEditFolder, setEditFolderBase, setEditError, setEditConflict, setEditorFull,
    listShownKeyRef, setItems, setAllItems, setWorkspaceTotal, setTotalNotes, setNextCursor, setLoadingMore,
    setListLoading, setSearch, setSearchText, setSearchOpen, setTagFilter, setGlobalTags, setScope,
    setFolders, setFolderPaths, setFolderFilter, setCollapsedFolders, setActorFilter, setActivityRows,
    setActivityError, setActivityLoading, setDraft, setComposerFolder, setComposerTab, setComposerFull,
    setSubmitting, setComments, setCommentsError, setCommentsLoading, setCommentDraft, setCommentImages,
    setCommentReplyTo, setCommentBusy, setInsightMd, setInsightLoading, setDeleteOpen, setShareOpen,
    setShareInfo, shareReqRef, setDetailShareState, setShareBusy, setPwOpen, setInviteOpen, setInviteName,
    setInviteMsg, setInviteOutput, setInviteShare, setTokens, setTokensError, setTokensLoading, setTrashOpen,
    setTrashRows, setHistoryOpen, setHistoryRows, setHistoryPick, setStatsOpen, setStatsRows, setStatsError,
    setImportOpen, setLightbox, setDocPreview, setWikiPreview, setDrawerOpen, setDragX, setDragging,
    setDragMemoId, setDropFolder, setDropTrash, setAccountMenuOpen, setAccountSub, setThemeMenuOpen,
    setMyRole, setMyName, setMyActorId, setToast, setToastAction, toastTimerRef, setListError, token,
    setToken, authHeaders, t, publicShareRoute, setDemoMode, setBlobEnabled, showToast, noteUnauthorized,
  } = state;

  // Password change dialog (the only credential a person manages from inside the app).
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNext, setPwNext] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const pwPanelRef = useRef<HTMLDivElement | null>(null);
  // Bumped on every sign-out (and rejected credential): the shell is remounted under this key, so
  // no component-local state from the previous reader survives into the next session.
  const [sessionKey, setSessionKey] = useState(0);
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
    resetSharePanel();
    setShareBusy(false);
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

  return {
    signIn, pwCurrent, setPwCurrent, pwNext, setPwNext, pwConfirm, setPwConfirm, pwBusy, pwMsg, setPwMsg,
    sessionKey, pwPanelRef, signOut, changePassword,
  };
}
