/**
 * Access management and the two read-only dialogs it opens: issuing invites, listing and
 * revoking tokens, the trash and a note's version history. These are actions only — the
 * state they read and write still lives in `useWorkspace` and arrives as `deps`.
 */
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { createTranslator } from "../../i18n";
import { agentOnboardingPrompt } from "../../lib/note-utils";
import type { HistoryRow, MemoDetail, Role, TokenRow, TrashRow, ViewScope } from "../../types";
import type { useNoteCache } from "../useNoteCache";

export interface CollabDeps {
  noteUnauthorized: (res: Response) => boolean;
  authHeaders: () => Record<string, string>;
  cache: ReturnType<typeof useNoteCache>;
  demoMode: boolean;
  detail: MemoDetail | null;
  historyPick: string | null;
  historyRows: HistoryRow[];
  inviteBusy: boolean;
  inviteExpiry: number;
  inviteKind: "human" | "agent";
  inviteName: string;
  inviteRole: Role;
  inviteShare: { url: string; text: string } | null;
  loadList: (q?: string, opts?: { scope?: ViewScope; folder?: string | null; actor?: string | null; tag?: string | null }) => Promise<void>;
  /** Re-reads `/summary` so the sidebar's trash badge follows a restore or a purge at once. */
  loadSummary: () => Promise<void>;
  myRole: Role | null;
  openDetail: (id: string) => Promise<void>;
  openNoteIdRef: MutableRefObject<string | null>;
  search: string;
  setHistoryBusy: Dispatch<SetStateAction<boolean>>;
  setHistoryCurrent: Dispatch<SetStateAction<number | null>>;
  setHistoryOpen: Dispatch<SetStateAction<boolean>>;
  setHistoryPick: Dispatch<SetStateAction<string | null>>;
  setHistoryRows: Dispatch<SetStateAction<HistoryRow[]>>;
  setInviteBusy: Dispatch<SetStateAction<boolean>>;
  setInviteMsg: Dispatch<SetStateAction<{ kind: "ok" | "err"; text: string } | null>>;
  setInviteName: Dispatch<SetStateAction<string>>;
  setInviteOpen: Dispatch<SetStateAction<boolean>>;
  setInviteOutput: Dispatch<SetStateAction<string>>;
  setInviteShare: Dispatch<SetStateAction<{ url: string; text: string } | null>>;
  setTokens: Dispatch<SetStateAction<TokenRow[]>>;
  setTokensError: Dispatch<SetStateAction<boolean>>;
  setTokensLoading: Dispatch<SetStateAction<boolean>>;
  setTrashBusy: Dispatch<SetStateAction<boolean>>;
  setTrashOpen: Dispatch<SetStateAction<boolean>>;
  setTrashRows: Dispatch<SetStateAction<TrashRow[]>>;
  showToast: (message: string, action?: { label: string; run: () => void }) => void;
  statusMessage: (status: number, code?: string) => string;
  t: ReturnType<typeof createTranslator>;
}

export function useCollabSurfaces(deps: CollabDeps) {
  const {
    authHeaders, noteUnauthorized, cache, demoMode, detail, historyPick, historyRows,
    inviteBusy, inviteExpiry, inviteKind, inviteName, inviteRole, inviteShare, loadList, loadSummary,
    myRole, openDetail, openNoteIdRef, search, setHistoryBusy, setHistoryCurrent, setHistoryOpen,
    setHistoryPick, setHistoryRows, setInviteBusy, setInviteMsg, setInviteName, setInviteOpen,
    setInviteOutput, setInviteShare, setTokens, setTokensError, setTokensLoading, setTrashBusy,
    setTrashOpen, setTrashRows, showToast, statusMessage, t,
  } = deps;

  const copyText = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        return ok;
      } catch {
        return false;
      }
    }
  };

  // --- Invite / access management ---
  const loadTokens = async () => {
    setTokensLoading(true);
    setTokensError(false);
    try {
      const r = await fetch("/api/v1/tokens", { headers: authHeaders() });
      if (noteUnauthorized(r)) return;
      if (!r.ok) {
        setTokensError(true);
        return;
      }
      setTokens(((await r.json()).items ?? []) as TokenRow[]);
    } catch {
      // #17: "could not load" must look different from "there are no tokens".
      setTokensError(true);
    } finally {
      setTokensLoading(false);
    }
  };

  const openInvite = () => {
    setInviteOpen(true);
    setInviteMsg(null);
    setInviteOutput("");
    setInviteShare(null);
    if (myRole === "admin") void loadTokens();
  };

  const createInvite = async () => {
    if (inviteBusy) return;
    if (demoMode) {
      setInviteMsg({ kind: "err", text: t("invite.demoDisabled") });
      return;
    }
    const name = inviteName.trim();
    if (!name) {
      setInviteMsg({ kind: "err", text: t("invite.nameLabel") });
      return;
    }
    setInviteBusy(true);
    setInviteMsg(null);
    setInviteOutput("");
    setInviteShare(null);
    try {
      const res = await fetch("/api/v1/tokens", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ agent_id: name, role: inviteRole, expires_in_days: inviteExpiry }),
      });
      if (noteUnauthorized(res)) return;
      if (!res.ok) {
        const code = (await res.text()).trim();
        const text =
          code === "ERR|agent_exists"
            ? t("invite.agentExists")
            : code === "ERR|last_admin_protected"
              ? t("invite.lastAdmin")
              : t("invite.createFailed");
        setInviteMsg({ kind: "err", text });
        return;
      }
      const data = (await res.json()) as { token: string };
      const origin = window.location.origin;
      if (inviteKind === "human") {
        const link = `${origin}/#invite=${data.token}`;
        setInviteOutput(link);
        setInviteShare({ url: link, text: `${t("invite.title")} · Braidlog` });
        const ok = await copyText(link);
        // The token exists either way; if the clipboard is blocked, point at the box below
        // instead of reporting a failed creation the user would retry into `agent_exists`.
        setInviteMsg({ kind: "ok", text: ok ? t("invite.humanLinkCopied") : t("invite.copyManual") });
      } else {
        const prompt = agentOnboardingPrompt(origin, data.token);
        setInviteOutput(prompt);
        setInviteShare(null);
        const ok = await copyText(prompt);
        setInviteMsg({ kind: "ok", text: ok ? t("invite.agentPromptCopied") : t("invite.copyManual") });
      }
      setInviteName("");
      if (myRole === "admin") await loadTokens();
    } catch {
      setInviteMsg({ kind: "err", text: t("invite.createFailed") });
    } finally {
      setInviteBusy(false);
    }
  };

  const shareInvite = async () => {
    if (!inviteShare || !navigator.share) return;
    try {
      await navigator.share({ title: "Braidlog", text: inviteShare.text, url: inviteShare.url });
    } catch {
      // the user dismissed the share sheet
    }
  };

  const changeTokenRole = async (id: string, role: Role) => {
    try {
      const res = await fetch(`/api/v1/tokens/${id}`, {
        method: "PATCH",
        headers: authHeaders(),
        body: JSON.stringify({ role }),
      });
      if (noteUnauthorized(res)) return;
      if (res.ok) {
        setTokens((prev) => prev.map((tk) => (tk.id === id ? { ...tk, role } : tk)));
        return;
      }
      const code = (await res.text()).trim();
      showToast(code === "ERR|last_admin_protected" ? t("invite.lastAdmin") : t("error.actionFailed"));
      await loadTokens();
    } catch {
      showToast(t("error.actionFailed"));
    }
  };

  const revokeToken = async (row: TokenRow) => {
    if (!window.confirm(t("invite.revokeConfirm"))) return;
    try {
      const res = await fetch(`/api/v1/tokens/${row.id}`, { method: "DELETE", headers: authHeaders() });
      if (noteUnauthorized(res)) return;
      if (res.ok) {
        setTokens((prev) => prev.filter((tk) => tk.id !== row.id));
        return;
      }
      const code = (await res.text()).trim();
      showToast(code === "ERR|last_admin_protected" ? t("invite.lastAdmin") : t("error.actionFailed"));
    } catch {
      showToast(t("error.actionFailed"));
    }
  };

  // --- Trash ---
  const openTrash = async () => {
    setTrashOpen(true);
    setTrashBusy(true);
    setTrashRows([]);
    try {
      const r = await fetch("/api/v1/trash", { headers: authHeaders() });
      if (noteUnauthorized(r)) return;
      if (r.ok) setTrashRows(((await r.json()).items ?? []) as TrashRow[]);
      else showToast(t("error.actionFailed"));
    } catch {
      showToast(t("error.actionFailed"));
    } finally {
      setTrashBusy(false);
    }
  };

  const restoreTrashed = async (id: string) => {
    setTrashBusy(true);
    try {
      const res = await fetch(`/api/v1/pages/${id}/restore`, { method: "POST", headers: authHeaders() });
      if (noteUnauthorized(res)) return;
      if (res.ok) {
        setTrashRows((prev) => prev.filter((row) => row.id !== id));
        showToast(t("trash.restored"));
        // A restored note's body may have changed in the trash, and comments cached before it
        // was deleted do not describe it any more.
        cache.clearDeleted(id);
        cache.forgetDetail(id);
        cache.forgetComments(id);
        await loadList(search);
        // A restored note leaves the trash: refresh the badge without waiting for the list to move
        // (a filtered list answers without `/summary`).
        void loadSummary();
      } else {
        showToast(statusMessage(res.status));
      }
    } catch {
      showToast(t("error.actionFailed"));
    } finally {
      setTrashBusy(false);
    }
  };

  const purgeTrashed = async (id: string) => {
    setTrashBusy(true);
    try {
      const res = await fetch(`/api/v1/pages/${id}?hard=true`, { method: "DELETE", headers: authHeaders() });
      if (noteUnauthorized(res)) return;
      if (res.ok) {
        setTrashRows((prev) => prev.filter((row) => row.id !== id));
        cache.markDeleted(id);
        cache.forgetDetail(id);
        cache.forgetComments(id);
        await loadList(search);
        // A purge never changes the live list, so `/query` answers 304 and skips `/summary`: ask
        // for the badge directly.
        void loadSummary();
      } else if (res.status === 404) {
        // Already gone: the row the reader is looking at is stale, so finish the purge on screen
        // instead of reporting a failure for the outcome they asked for.
        setTrashRows((prev) => prev.filter((row) => row.id !== id));
        cache.markDeleted(id);
        void loadSummary();
      } else if (res.status === 403) {
        // Only an admin key may purge: say which refusal it was instead of "다시 시도".
        showToast(t("error.forbidden"));
      } else {
        // A server/API answer that is not a success is not a connection problem.
        showToast(t("error.deleteFailed"));
      }
    } catch {
      // A dead network used to leave the inline confirmation spinning with no message at all.
      showToast(t("error.loadFailed"));
    } finally {
      setTrashBusy(false);
    }
  };

  // --- Version history ---
  const openHistory = async () => {
    if (!detail) return;
    // #16: note A's history must never land in note B's dialog.
    const targetId = detail.id;
    setHistoryOpen(true);
    setHistoryBusy(true);
    setHistoryRows([]);
    setHistoryPick(null);
    setHistoryCurrent(detail.version);
    try {
      // Snapshot bodies are opt-in since 2026-12-23 (default history is metadata only).
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(targetId)}/history?fields=meta`, { headers: authHeaders() });
      if (noteUnauthorized(res)) return;
      if (openNoteIdRef.current !== targetId) return;
      if (res.ok) {
        const data = await res.json();
        if (openNoteIdRef.current !== targetId) return;
        setHistoryRows((data.items ?? []) as HistoryRow[]);
        setHistoryCurrent(Number(data.current?.version ?? detail.version));
      } else {
        showToast(t("error.actionFailed"));
      }
    } catch {
      if (openNoteIdRef.current === targetId) showToast(t("error.actionFailed"));
    } finally {
      setHistoryBusy(false);
    }
  };

  const selectHistory = async (id: string) => {
    const row = historyRows.find(item => item.id === id);
    if (!detail || !row) return;
    setHistoryPick(id);
    if (row.redacted || row.content != null || row.previewState === "loading") return;
    const targetId = detail.id;
    const update = (patch: Partial<HistoryRow>) => {
      if (openNoteIdRef.current === targetId) {
        setHistoryRows(rows => rows.map(item => item.id === id ? { ...item, ...patch } : item));
      }
    };
    update({ previewState: "loading" });
    try {
      const res = await fetch(`/api/v1/pages/${encodeURIComponent(targetId)}/history?version=${row.version}`, { headers: authHeaders() });
      if (noteUnauthorized(res)) return;
      const item = res.ok ? (await res.json()).item : null;
      if (item?.redacted) update({ redacted: true, previewState: undefined });
      else if (typeof item?.content === "string" && item.id === id) update({ content: item.content, previewState: undefined });
      else update({ previewState: "failed" });
    } catch {
      update({ previewState: "failed" });
    }
  };

  const restoreVersion = async () => {
    if (!detail || !historyPick || demoMode) return;
    const snap = historyRows.find((row) => row.id === historyPick);
    if (!snap || snap.content == null) return;
    if (!window.confirm(t("history.restoreConfirm"))) return;
    setHistoryBusy(true);
    try {
      const res = await fetch(`/api/v1/pages/${detail.id}`, {
        method: "PUT",
        headers: authHeaders(),
        body: JSON.stringify({ expected_version: detail.version, content_md: snap.content }),
      });
      if (noteUnauthorized(res)) return;
      if (res.ok) {
        setHistoryOpen(false);
        showToast(t("history.restored"));
        // Restoring a version rewrites the body behind our back: drop the cached copy.
        cache.forgetDetail(detail.id);
        if (openNoteIdRef.current === detail.id) await openDetail(detail.id);
        await loadList(search);
      } else if (res.status === 409) {
        showToast(t("note.editConflict"));
        await openHistory();
      } else {
        showToast(t("error.actionFailed"));
      }
    } finally {
      setHistoryBusy(false);
    }
  };

  return {
    copyText, loadTokens, openInvite, createInvite, shareInvite, changeTokenRole, revokeToken,
    openTrash, restoreTrashed, purgeTrashed, openHistory, selectHistory, restoreVersion,
  };
}
