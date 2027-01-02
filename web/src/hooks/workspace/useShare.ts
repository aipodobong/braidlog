import { useEffect, useRef, useState } from "react";
import type { MemoDetail, MemoSummary, ShareState } from "../../types";
import type { ShareInfo, ShareExpiry } from "./share-types";
import { sameDetail, atExpiry } from "./detail-utils";

import type { WorkspaceState } from "./useWorkspaceState";

export type { ShareInfo, ShareExpiry } from "./share-types";

async function readShareInfo(res: Response): Promise<ShareInfo | null> {
  if (!res.ok) return null;
  const data = (await res.json()) as Partial<ShareInfo> & { share_state?: ShareState; ok?: boolean };
  if (!data || data.ok === false) return null;
  const shared = data.share_state === undefined ? data.shared
    : data.share_state === "public" ? true : data.share_state === "private" ? false : null;
  return typeof shared === "boolean" ? { shared, visibility: data.visibility, token: data.token, path: data.path, expires_at: data.expires_at, expired: data.expired,
    suspended: data.suspended, needs_reapproval: data.needs_reapproval, withheld: data.withheld } : null;
}

export function shareStateOf(shared?: boolean | null): ShareState {
  return typeof shared === "boolean" ? (shared ? "public" : "private") : "unknown";
}

interface Dependencies {
  state: WorkspaceState;
}

export function useShare({ state }: Dependencies) {
  const {
    authHeaders, noteUnauthorized, openNoteIdRef, detail, setItems, setAllItems, setDetail, cache, items,
    allItems, listCache, setShareInfo, setDetailShareState, shareInfo, detailShareState, shareReqRef,
    setShareOpen, setShareBusy, shareBusy, showToast, t, statusMessage,
  } = state;

  // A failed share-status read is its own state: treating it as `shared: false` told the reader
  // their note was private when the server had simply not answered.
  const [shareState, setShareState] = useState<"loading" | "ready" | "error">("loading");
  // Motion targets and the share link's "copied" flag.
  const [shareCopied, setShareCopied] = useState(false);
  const sharePanelRef = useRef<HTMLDivElement | null>(null);
  const resetSharePanel = () => {
    setShareState("loading");
    setShareCopied(false);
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
    if (!info?.expired && openNoteIdRef.current !== id) return;
    const patch = (row: MemoSummary | MemoDetail) => {
      const previous = info?.visibility ?? row.visibility ?? (detail?.id === id ? detail.visibility : undefined);
      const visibility: NonNullable<MemoSummary["visibility"]> = previous ? { ...previous } : {
        link: row.shared ? "live" : row.shared === false ? "none" : "unknown",
        blog: "unknown", current_version: row.version, published_version: null, modified: false,
      };
      if (published !== undefined) visibility.blog = published ? "published" : "none";
      if (!info) return { visibility };
      visibility.link = info.shared ? "live" : info.expired ? "expired" : "none";
      return { visibility, expires_at: info.expires_at ?? null, shared: info.shared, share_state: shareStateOf(info.shared) };
    };
    const rows = (list: MemoSummary[]) => list.map(row => row.id === id ? { ...row, ...patch(row) } : row);
    setItems(rows);
    setAllItems(rows);
    const update = (row: MemoDetail) => ({ ...row, ...patch(row) });
    setDetail(row => row?.id === id ? update(row) : row);
    const cached = cache.detailOf(id);
    // Opening the panel with unchanged metadata must preserve the server ETag.
    if (cached && !sameDetail(cached, update(cached))) cache.patchDetail(id, update);
    if (info?.expired) {
      listCache.patchQueryRows(id, row => ({ ...row, ...patch(row) }));
      return;
    }
    const current = items.find(row => row.id === id) ?? allItems.find(row => row.id === id);
    const nextVisibility = current && patch(current).visibility;
    if (published !== undefined || !current || current.shared !== info?.shared || current.expires_at !== info?.expires_at ||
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
    const deadlines = new Map<string, string>();
    for (const row of [...allItems, ...items]) {
      if (row.shared && row.expires_at && Number.isFinite(Date.parse(row.expires_at))) deadlines.set(row.id, row.expires_at);
      else deadlines.delete(row.id);
    }
    if (detail && detailShareState !== "unknown") {
      if (detailShareState === "public" && expiresAt && Number.isFinite(Date.parse(expiresAt))) deadlines.set(detail.id, expiresAt);
      else deadlines.delete(detail.id);
    }
    if (!deadlines.size) return;
    const check = () => {
      for (const [id, expires_at] of deadlines) {
        if (Date.parse(expires_at) > Date.now()) continue;
        const info = { shared: false, expired: true, expires_at };
        if (openNoteIdRef.current === id) {
          applyShare(id, info);
          setShareCopied(false);
        } else patchVisibility(id, info);
      }
    };
    const nearest = Math.min(...Array.from(deadlines.values(), Date.parse));
    const cancel = atExpiry(new Date(nearest).toISOString(), check);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    window.addEventListener("online", check);
    return () => {
      cancel?.();
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("online", check);
    };
  }, [items, allItems, detail?.id, detailShareState, expiresAt]);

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

  return {
    setShareCopied, readShareState, applyShare, patchVisibility, shareCopied, shareState,
    sharePanelRef, openShare, setShareEnabled, setShareExpiry, shareUrl, resetSharePanel,
  };
}
