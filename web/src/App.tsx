/**
 * Braidlog — the workspace shell.
 *
 * This file is layout and routing only: which screen is on (a public share page, the sign-in form,
 * the workspace), and how each screen is drawn. The session — state, effects, handlers — lives in
 * `hooks/useWorkspace`, the screens themselves next door in `components/`, the note cache in
 * `hooks/useNoteCache`, and the pure helpers under `lib/` and `types.ts`.
 */

import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, Home, LayoutGrid, Menu, Palette, Search } from "lucide-react";
import { roleLabel, stripImageMarks } from "./lib/note-utils";
import {
  loadedNoteDetail,
  preloadNoteDetail,
  warmAppChunks,
  warmOnFirstInteraction,
  type NoteDetailModule,
} from "./lib/prefetch-chunks";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Sidebar } from "./components/Sidebar";
import { ActivityFeed, NoteFeed } from "./components/NoteFeed";
import { FabMenu } from "./components/FabMenu";
// The two voice-memo modals are opened only from the FAB — lazy chunks, not the first paint
// (2026-12-25 bundle diet: -32 KB source of eager modal code off the entry).
import { useWorkspace } from "./hooks/useWorkspace";
import { useSidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX } from "./hooks/useSidebarWidth";
import { setDraftText } from "./lib/draft-store";
import { useBackLayer } from "./lib/back-stack";
import { appendToDraft } from "./lib/fab-menu-core";
import { buildSpeechMemoPayload, audioRecordingSupported } from "./lib/speech-memo";
import { THEMES } from "./types";

// The office/Hangul viewer is a large lazy chunk: a reader who never opens a document never
// downloads it (C1). The 390px viewer-test page rides on the same chunk.
const DocViewerDialog = lazy(() => import("./lib/doc-viewer"));
const ViewerTest = lazy(() => import("./lib/viewer-test"));

const SpeechMemoModal = lazy(() =>
  import("./components/SpeechMemoModal").then((m) => ({ default: m.SpeechMemoModal })),
);
const VoiceMemoModal = lazy(() =>
  import("./components/VoiceMemoModal").then((m) => ({ default: m.VoiceMemoModal })),
);

// Secondary screens and modals stay out of the entry chunk; idle/interaction warming loads them.
const Modals = lazy(() => import("./components/Modals").then((m) => ({ default: m.Modals })));
const GraphView = lazy(() => import("./lib/graph-view").then((m) => ({ default: m.GraphView })));
const LoginPanel = lazy(() => import("./components/LoginPanel").then((m) => ({ default: m.LoginPanel })));
// Stats is a screen of its own (a lazy chunk), not a dialog: the sidebar stays live while it is open.
const StatsView = lazy(() => import("./components/StatsView").then((m) => ({ default: m.StatsView })));
// 아바타 설정 is its own chunk: a reader who never changes a face never downloads the crop UI.
const AvatarSettingsModal = lazy(() =>
  import("./components/AvatarSettingsModal").then((m) => ({ default: m.AvatarSettingsModal })),
);
// 알림 설정 (Phase 4): only a person who opens it downloads the Web Push UI.
const NotificationPanel = lazy(() =>
  import("./components/NotificationPanel").then((m) => ({ default: m.NotificationPanel })),
);

/**
 * True from `min-width: 768px` up — the width at which the sidebar is a column of its own.
 *
 * The desktop sidebar used to be rendered on a phone too and hidden by CSS: at 390px the first
 * paint built every folder row, every tag chip and the account menu to draw none of them (the
 * report's 4.0 s cold first card). A phone gets the drawer instead, which is mounted when it opens.
 */
function useIsWide(query = "(min-width: 768px)"): boolean {
  const subscribe = (onChange: () => void) => {
    const mql = window.matchMedia(query);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  };
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

function PaneSkeleton({ label }: { label: string }) {
  return (
    <div
      className="mx-auto max-w-3xl rounded-2xl border p-4 sm:p-6"
      style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
      aria-busy="true"
    >
      <div className="flex items-center justify-between gap-2 border-b pb-3" style={{ borderColor: "var(--border)" }}>
        <div className="sn2-skeleton h-3 w-36 rounded-full" />
        <div className="sn2-skeleton h-3 w-20 rounded-full" />
      </div>
      <div className="sn2-skeleton mt-4 h-6 w-2/3 rounded-lg" />
      <div className="mt-4 flex flex-col gap-2.5">
        {[94, 78, 88, 64, 36].map((width, i) => (
          <div key={i} className="sn2-skeleton h-3 rounded-full" style={{ width: `${width}%` }} />
        ))}
      </div>
      <span className="sr-only">{label}</span>
    </div>
  );
}

function GraphSkeleton({ label }: { label: string }) {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3" aria-busy="true">
      <div className="sn2-skeleton h-[3px] w-full rounded-full" />
      <div
        className="sn2-skeleton h-[320px] w-full rounded-2xl border"
        style={{ borderColor: "var(--border)" }}
      />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function DetailTitle({ title, photoMemo }: { title: string; photoMemo: string }) {
  const displayTitle = stripImageMarks(title) || photoMemo;
  useEffect(() => {
    document.title = displayTitle;
    return () => {
      document.title = "Braidlog — Shared Living Memory for Humans & AI Agents";
    };
  }, [displayTitle]);

  return (
    <span data-detail-title="" className="min-w-0 truncate py-1 text-[14px] font-semibold leading-[1.45]">{displayTitle}</span>
  );
}

export function App() {
  const sidebar = useSidebarWidth();
  const wide = useIsWide();
  // The note pane's chunk, fetched eagerly at start (`preloadNoteDetail`) and rendered directly
  // once here — never through `React.lazy`/Suspense, whose first-render retry throttle cost the
  // first note opened after boot ~300ms.
  const [noteDetailApi, setNoteDetailApi] = useState<NoteDetailModule | null>(() => loadedNoteDetail());
  useEffect(() => {
    if (noteDetailApi) return;
    let alive = true;
    void preloadNoteDetail()
      .then((m) => {
        if (alive) setNoteDetailApi(m);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [noteDetailApi]);
  const NoteDetail = noteDetailApi?.NoteDetail;
  const PublicNotePage = noteDetailApi?.PublicNotePage;
  // Which overlay is open. The notification panel is the shell's own (it owns no workspace data
  // beyond the token), so its flag lives here rather than in `useWorkspace`.
  const [pushOpen, setPushOpen] = useState(false);
  // The voice memo sheet (FAB → 0-cost Web Speech ko-KR → note, or the MediaRecorder audio
  // memo as the fallback for browsers without speech recognition) is the shell's own too.
  const [voiceMode, setVoiceMode] = useState<"speech" | "audio" | null>(null);
  const { locale, setLocale, t, theme, setTheme, motion, setMotion, themeMenuOpen, setThemeMenuOpen, accountMenuOpen,
    setAccountMenuOpen, accountSub, setAccountSub, token, pwOpen, setPwOpen, pwCurrent, setPwCurrent, pwNext,
    setPwNext, pwConfirm, setPwConfirm, pwBusy, pwMsg, setPwMsg, dragMemoId, setDragMemoId, dropFolder,
    setDropFolder, dropTrash, setDropTrash, shareOpen, setShareOpen, shareBusy, shareInfo, detailShareState, patchVisibility, commentAttachBusy,
    commentDropHot, setCommentDropHot, shareCopied, setShareCopied, shareState, sharePanelRef, toastAction, dismissToast, sessionKey, readOnly, statsError, pwPanelRef, detailPaneRef,
    drawerOverlayRef, toastRef, viewMode, setViewMode, items, workspaceTotal, listLoading, listError, totalNotes,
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
    selectHistory, historyBusy, comments, commentsLoading, commentsError, commentDraft, setCommentDraft,
    commentReplyTo, setCommentReplyTo,
    updateReady, reloadForUpdate,
    commentBusy, commentFileRef, toast, draftRef, editRef, toolbarFileRef, composerFull, setComposerFull,
    editorFull, setEditorFull, showToast, loadList, loadActivity, loadMore, signIn, signOut, changePassword,
    dropTargetProps, trashDropProps, folderActions, hideEmptyUncategorized, toggleHideEmptyUncategorized, moveMemoToFolder, trashMemoById, openShare, setShareEnabled, setShareExpiry, shareUrl, attachCommentFiles, detailId,
    loadComments, drawerPanelRef, editAfterLoadRef, openDetailForEdit, openDetail, goHome, closeDetail,
    handleSaveEdit, reloadLatestEdit, applySearch, clearSearch, toggleSearch, toggleTag, applyScope, selectFolder,
    sortOrder, changeSort,
    selectActor, toggleFolderCollapse, setMemoFlag, toggleTaskAt, handleEditorPaste, handleEditorDrop,
    handleCreate, handleDelete, handleInsight, handleDeleteInsight, handleWikiClick, handleImportFiles, exportObsidian, openStats,
    copyText, loadTokens, openInvite, createInvite, shareInvite, changeTokenRole, revokeToken, openTrash,
    restoreTrashed, purgeTrashed, openHistory, restoreVersion, postComment, updateComment, deleteComment, runToolbarAction, pickEditorFile, uploadEditorImageFile,
    handleEditorFile, historyPreview, headings, allTags, tagCounts, agentCount, humanCount, visibleItems, actorOptions,
    summary, summaryLoaded, tagsLoaded, listPending,
    commentImages, setCommentImages } = useWorkspace();

  // --- Back-button layers ---------------------------------------------------------------------
  // Every overlay registers here (and in FabMenu / NoteComposer for their own state) so the
  // phone's Back button closes the top-most thing on screen instead of leaving the app.
  // lib/back-stack keeps one shared history sentinel for however many layers are open, closes
  // them LIFO, and lets useWorkspace's popstate handler know when a Back press was consumed.
  useBackLayer("scope-graph", scope === "graph", () => applyScope("all"));
  useBackLayer("scope-activity", scope === "activity", () => applyScope("all"));
  useBackLayer("stats", statsOpen, () => setStatsOpen(false));
  useBackLayer("drawer", drawerOpen, () => setDrawerOpen(false));
  useBackLayer("search", searchOpen, () => {
    setSearchOpen(false);
    if (searchText || search) clearSearch();
  });
  useBackLayer("composer-full", composerFull, () => setComposerFull(false));
  useBackLayer("editor-full", editorFull, () => setEditorFull(false));
  useBackLayer("theme-menu", themeMenuOpen, () => setThemeMenuOpen(false));
  useBackLayer("account-menu", accountMenuOpen || accountSub !== "none", () => {
    setAccountMenuOpen(false);
    setAccountSub("none");
  });
  useBackLayer("avatars", avatarsOpen, () => setAvatarsOpen(false));
  useBackLayer("push-panel", pushOpen, () => setPushOpen(false));
  useBackLayer("wiki-preview", wikiPreview !== null, () => setWikiPreview(null));
  useBackLayer("delete-confirm", deleteOpen, () => setDeleteOpen(false));
  useBackLayer("share", shareOpen, () => setShareOpen(false));
  useBackLayer("password", pwOpen, () => setPwOpen(false));
  useBackLayer("invite", inviteOpen, () => setInviteOpen(false));
  useBackLayer("trash", trashOpen, () => setTrashOpen(false));
  useBackLayer("history", historyOpen, () => setHistoryOpen(false));
  useBackLayer("import", importOpen, () => setImportOpen(false));
  useBackLayer("lightbox", lightbox !== null, () => setLightbox(null));
  useBackLayer("doc-preview", docPreview !== null, () => setDocPreview(null));
  useBackLayer("voice-memo", voiceMode !== null, () => setVoiceMode(null));

  useEffect(() => {
    warmAppChunks();
    const stop = warmOnFirstInteraction();
    return stop;
  }, []);

  // Which screen owns the column, and whether the list has ever been one of them.
  const feedVisible =
    !viewerTestRoute && !statsOpen && !selectedId && scope !== "graph" && scope !== "activity";
  // The bottom-right RPG speed-dial FAB belongs to the list/home screen only: any open note,
  // graph/activity/stats screen, modal, drawer or dropdown hides it (FabMenu also hides itself
  // while an input has focus or the phone keyboard is up).
  const fabHidden =
    !feedVisible ||
    readOnly ||
    composerFull ||
    drawerOpen ||
    voiceMode !== null ||
    shareOpen ||
    pwOpen ||
    inviteOpen ||
    trashOpen ||
    historyOpen ||
    importOpen ||
    deleteOpen ||
    wikiPreview !== null ||
    lightbox !== null ||
    docPreview !== null ||
    pushOpen ||
    avatarsOpen ||
    themeMenuOpen ||
    accountMenuOpen;
  // A ref, not state: the render that first shows the feed draws it anyway, and a note opening
  // must not pay for a second render just to learn that the feed stays mounted.
  const feedMountedRef = useRef(false);
  if (feedVisible) feedMountedRef.current = true;
  const feedMounted = feedMountedRef.current;

  // Closing the mobile drawer also folds the account menu inside it: reopening the drawer used to
  // show the menu still expanded over the note the reader had just picked.
  useEffect(() => {
    if (!drawerOpen) {
      setAccountMenuOpen(false);
      setAccountSub("none");
    }
  }, [drawerOpen, setAccountMenuOpen, setAccountSub]);

  // A public share link (`/p/<token>`) is its own page: no workspace, no sign-in.
  const publicShareToken =
    typeof window !== "undefined"
      ? (window.location.pathname.match(/^\/p\/(shr_[A-Za-z0-9]+)\/?$/) ?? [])[1] ?? null
      : null;
  if (publicShareToken) {
    return (
      <ErrorBoundary t={t}>
        {PublicNotePage ? <PublicNotePage token={publicShareToken} t={t} /> : <PaneSkeleton label={t("note.loading")} />}
      </ErrorBoundary>
    );
  }

  // No credential (or one the server rejected): the person sees the sign-in form, never a
  // token box and never an empty workspace that looks like lost notes.
  if (!demoMode && (!token || listError === "auth")) {
    return (
      <ErrorBoundary t={t}>
        <Suspense fallback={<div className="h-dvh w-full" style={{ backgroundColor: "var(--bg)" }} />}>
          <LoginPanel t={t} onSignedIn={signIn} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  // A finger that long-pressed a card's grip and let go over a folder or the trash.
  const dropNote = (id: string, target: { folder: string } | { trash: true } | null) => {
    setDragMemoId(null);
    setDropFolder(null);
    setDropTrash(false);
    if (!target) return;
    if ("trash" in target) void trashMemoById(id);
    else void moveMemoToFolder(id, target.folder);
  };

  // --- FAB actions -------------------------------------------------------------------------
  // 1. 새 글: the composer is the first card of the list — scroll to it and focus its textarea.
  const fabNewNote = () => {
    mainRef.current?.scrollTo({ top: 0 });
    setComposerTab("write");
    window.setTimeout(() => draftRef.current?.focus(), 60);
  };
  // 3. 사진·파일: the existing attachment flow (pickEditorFile → handleEditorFile uploads and
  //    inserts Markdown at the composer caret). Called synchronously in the click so mobile
  //    browsers keep the file picker's user activation.
  const fabAttach = () => {
    mainRef.current?.scrollTo({ top: 0 });
    setComposerTab("write");
    pickEditorFile("draft");
  };
  // 4. 빠른 검색: the existing search input at the head of the list.
  const fabQuickSearch = () => {
    mainRef.current?.scrollTo({ top: 0 });
    if (searchOpen) searchRef.current?.focus();
    else toggleSearch();
  };
  // 2. 음성 메모 (0원 Web Speech ko-KR): the recognised text is saved as a new note through
  //    POST /api/v1/ingest (first line = auto title, body = transcript, tag 음성메모).
  const handleSpeechSave = async (transcript: string): Promise<boolean> => {
    const payload = buildSpeechMemoPayload(transcript, new Date(), {
      titleLabel: t("voice.memoTitle"),
      folder: composerFolder.trim() || folderFilter || "음성메모",
    });
    try {
      const res = await fetch("/api/v1/ingest", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return false;
      const created = (await res.json().catch(() => ({}))) as { id?: string };
      setVoiceMode(null);
      showToast(t("voice.savedSpeech"));
      if (created.id) {
        void loadList(search);
        void openDetail(created.id);
      }
      return true;
    } catch {
      return false;
    }
  };
  // Audio fallback (MediaRecorder): the recorded file is uploaded by the modal; its Markdown
  // lands in the draft (kept if the reader had already typed something) and the composer opens.
  const handleVoiceSave = (markdown: string) => {
    setDraftText("draft", (prev) => appendToDraft(prev, markdown));
    setComposerTab("write");
    setVoiceMode(null);
    mainRef.current?.scrollTo({ top: 0 });
    window.setTimeout(() => draftRef.current?.focus(), 80);
    showToast(t("voice.saved"));
  };
  const handleVoiceTextFallback = () => {
    setVoiceMode(null);
    mainRef.current?.scrollTo({ top: 0 });
    setComposerTab("write");
    window.setTimeout(() => draftRef.current?.focus(), 60);
  };

  return (
    <div key={sessionKey} className="flex h-dvh w-full overflow-hidden">
      <input
        ref={toolbarFileRef}
        type="file"
        className="hidden"
        onChange={(e) => void handleEditorFile(e.target.files)}
      />
      {/* Desktop Sidebar — its right edge is a drag handle, and the width is remembered. It is
          not mounted on a phone at all: hidden markup is still markup the first paint pays for. */}
      {wide && (
        <aside
          id="sn2-sidebar"
          className="relative hidden shrink-0 flex-col border-r p-3 md:flex"
          style={{ backgroundColor: "var(--sidebar)", borderColor: "var(--border)", width: sidebar.width }}
        >
          <Sidebar
            t={t}
            locale={locale}
            setLocale={setLocale}
            theme={theme}
            setTheme={setTheme}
            motion={motion}
            setMotion={setMotion}
            accountMenuOpen={accountMenuOpen}
            setAccountMenuOpen={setAccountMenuOpen}
            accountSub={accountSub}
            setAccountSub={setAccountSub}
            myName={myName}
            myActorId={myActorId}
            myRole={myRole}
            signOut={signOut}
            setPwOpen={setPwOpen}
            setPwMsg={setPwMsg}
            setPwCurrent={setPwCurrent}
            setPwNext={setPwNext}
            setPwConfirm={setPwConfirm}
            openAvatars={() => setAvatarsOpen(true)}
            openNotifications={() => setPushOpen(true)}
            writeBudget={summary?.write_budget ?? null}
            openInvite={openInvite}
            openTrash={openTrash}
            exportObsidian={exportObsidian}
            setImportOpen={setImportOpen}
            workspaceTotal={workspaceTotal}
            totalNotes={totalNotes}
            summaryNotes={summaryLoaded ? (summary?.notes ?? null) : null}
            trashCount={summaryLoaded ? (summary?.trashed ?? null) : null}
            agentCount={agentCount}
            humanCount={humanCount}
            tagsKnown={summaryLoaded || tagsLoaded}
            allTags={allTags}
            tagCounts={tagCounts}
            scope={scope}
            selectedId={selectedId}
            closeDetail={closeDetail}
            setSearch={setSearch}
            setSearchText={setSearchText}
            setTagFilter={setTagFilter}
            setFolderFilter={setFolderFilter}
            setActorFilter={setActorFilter}
            setScope={setScope}
            loadList={loadList}
            applyScope={applyScope}
            openStats={openStats}
            goHome={goHome}
            openViewerTest={openViewerTest}
            setStatsOpen={setStatsOpen}
            statsOpen={statsOpen}
            folders={folders}
            foldersLoaded={foldersLoaded}
            folderPaths={folderPaths}
            folderFilter={folderFilter}
            selectFolder={selectFolder}
            collapsedFolders={collapsedFolders}
            toggleFolderCollapse={toggleFolderCollapse}
            dropTargetProps={dropTargetProps}
            dropFolder={dropFolder}
            dragMemoId={dragMemoId}
            readOnly={readOnly}
            folderActions={readOnly ? undefined : folderActions}
            hideEmptyUncategorized={hideEmptyUncategorized}
            onToggleHideEmptyUncategorized={toggleHideEmptyUncategorized}
            actorOptions={actorOptions}
            actorFilter={actorFilter}
            selectActor={selectActor}
            tagFilter={tagFilter}
            toggleTag={toggleTag}
            trashDropProps={trashDropProps}
            dropTrash={dropTrash}
          />
          {/* Drag handle: 12px of grab area on the border, invisible until you reach for it. */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t("sidebar.resize")}
            aria-valuemin={SIDEBAR_MIN}
            aria-valuemax={SIDEBAR_MAX}
            aria-valuenow={sidebar.width}
            tabIndex={0}
            title={t("sidebar.resize")}
            onPointerDown={sidebar.startResize}
            onDoubleClick={sidebar.reset}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              sidebar.nudge(e.key === "ArrowLeft" ? -8 : 8);
            }}
            className="group absolute -right-1.5 top-0 z-20 hidden h-full w-3 cursor-col-resize touch-none md:block"
          >
            <span
              aria-hidden="true"
              className={`absolute left-1/2 top-1/2 h-8 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors ${
                sidebar.resizing ? "bg-[var(--accent)]" : "bg-transparent group-hover:bg-[var(--border)] group-focus-visible:bg-[var(--accent)]"
              }`}
            />
          </div>
        </aside>
      )}

      {/* Mobile Drawer (left swipe + outside tap, zero flash) */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div ref={drawerOverlayRef} className="fixed inset-0 bg-black/45" onClick={() => setDrawerOpen(false)} />
          <div
            ref={drawerPanelRef}
            className="stitch-sidebar relative z-10 flex h-full w-[84%] max-w-[320px] flex-col border-r p-4 pt-[calc(1rem+env(safe-area-inset-top,0px))] pb-[calc(1rem+env(safe-area-inset-bottom,0px))] shadow-xl"
            style={{
              transform: dragX !== 0 ? `translateX(${dragX}px)` : undefined,
              transition: dragging ? "none" : "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
            onTouchStart={(e) => {
              const tc = e.touches[0];
              if (!tc) return;
              swipeRef.current = { x: tc.clientX, y: tc.clientY, active: null };
              setDragging(false);
            }}
            onTouchMove={(e) => {
              const tc = e.touches[0];
              if (!tc) return;
              const dx = tc.clientX - swipeRef.current.x;
              const dy = tc.clientY - swipeRef.current.y;
              if (swipeRef.current.active === null) {
                if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
                swipeRef.current.active = Math.abs(dx) > Math.abs(dy) && dx < 0;
              }
              if (!swipeRef.current.active) return;
              setDragging(true);
              setDragX(Math.min(0, dx));
            }}
            onTouchEnd={() => {
              const close = swipeRef.current.active === true && dragX < -48;
              swipeRef.current.active = null;
              setDragging(false);
              if (close) {
                setDragX(-320);
                setDrawerOpen(false);
                window.setTimeout(() => setDragX(0), 250);
                return;
              }
              setDragX(0);
            }}
          >
            <Sidebar
              t={t}
              locale={locale}
              setLocale={setLocale}
              theme={theme}
              setTheme={setTheme}
              motion={motion}
              setMotion={setMotion}
              accountMenuOpen={accountMenuOpen}
              setAccountMenuOpen={setAccountMenuOpen}
              accountSub={accountSub}
              setAccountSub={setAccountSub}
              myName={myName}
              myActorId={myActorId}
              myRole={myRole}
              signOut={signOut}
              setPwOpen={setPwOpen}
              setPwMsg={setPwMsg}
              setPwCurrent={setPwCurrent}
              setPwNext={setPwNext}
              setPwConfirm={setPwConfirm}
              openAvatars={() => setAvatarsOpen(true)}
            openNotifications={() => setPushOpen(true)}
            writeBudget={summary?.write_budget ?? null}
              openInvite={openInvite}
              openTrash={openTrash}
              exportObsidian={exportObsidian}
              setImportOpen={setImportOpen}
              workspaceTotal={workspaceTotal}
              totalNotes={totalNotes}
              agentCount={agentCount}
              humanCount={humanCount}
              trashCount={summaryLoaded ? (summary?.trashed ?? null) : null}
              allTags={allTags}
              tagCounts={tagCounts}
              scope={scope}
              selectedId={selectedId}
              closeDetail={closeDetail}
              setSearch={setSearch}
              setSearchText={setSearchText}
              setTagFilter={setTagFilter}
              setFolderFilter={setFolderFilter}
              setActorFilter={setActorFilter}
              setScope={setScope}
              loadList={loadList}
              applyScope={applyScope}
              openStats={openStats}
              goHome={goHome}
              openViewerTest={openViewerTest}
          setStatsOpen={setStatsOpen}
              statsOpen={statsOpen}
              folders={folders}
          foldersLoaded={foldersLoaded}
              folderPaths={folderPaths}
              folderFilter={folderFilter}
              selectFolder={selectFolder}
              collapsedFolders={collapsedFolders}
              toggleFolderCollapse={toggleFolderCollapse}
              dropTargetProps={dropTargetProps}
              dropFolder={dropFolder}
              dragMemoId={dragMemoId}
              readOnly={readOnly}
              folderActions={readOnly ? undefined : folderActions}
              hideEmptyUncategorized={hideEmptyUncategorized}
              onToggleHideEmptyUncategorized={toggleHideEmptyUncategorized}
              actorOptions={actorOptions}
              actorFilter={actorFilter}
              selectActor={selectActor}
              tagFilter={tagFilter}
              toggleTag={toggleTag}
              trashDropProps={trashDropProps}
              dropTrash={dropTrash}
              onClose={() => setDrawerOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header
          className="flex h-14 shrink-0 items-center justify-between gap-2 border-b px-3 pt-[env(safe-area-inset-top,0px)] pl-[calc(0.75rem+env(safe-area-inset-left,0px))] pr-[calc(0.75rem+env(safe-area-inset-right,0px))] sm:px-4"
          style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}
        >
          <div className="flex min-w-0 items-center gap-1">
            {!selectedId && (
              <div className="md:hidden">
                <button
                  type="button"
                  aria-label={t("menu.open")}
                  onClick={() => setDrawerOpen(true)}
                  className="stitch-btn h-11 w-11 hover:opacity-80"
                >
                  <Menu className="size-5" />
                </button>
              </div>
            )}
            {selectedId && detail ? (
              <>
                <button
                  type="button"
                  aria-label={t("note.back")}
                  onClick={closeDetail}
                  className="stitch-btn h-11 w-11 hover:opacity-80"
                >
                  <ArrowLeft className="size-5" />
                </button>
                <button
                  type="button"
                  aria-label={t("nav.home")}
                  title={t("nav.home")}
                  onClick={goHome}
                  className="stitch-btn h-11 w-11 hover:opacity-80"
                >
                  <Home className="size-[18px]" />
                </button>
                <DetailTitle title={detail.title} photoMemo={t("note.photoMemo")} />
              </>
            ) : (
              <>
                <a
                  href="/"
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    goHome();
                  }}
                  aria-label={t("nav.home")}
                  title={t("nav.home")}
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:opacity-80"
                >
                  <img src="/logo.png" alt="" width={22} height={22} className="size-[22px] object-contain" />
                </a>
                {/* The header names the screen that is actually open — a graph or activity view
                    titled "Notes" left the reader without a position indicator. */}
                <span className="truncate text-[15px] font-semibold">
                  {viewerTestRoute
                    ? t("viewer.testTitle")
                    : statsOpen
                    ? t("stats.title")
                    : scope === "graph"
                    ? t("graph.title")
                    : scope === "activity"
                      ? t("nav.activity")
                      : scope === "archived"
                        ? t("nav.archived")
                        : scope === "pinned"
                          ? t("nav.pinned")
                          : scope === "shared"
                            ? t("nav.shared")
                            : t("title.notes")}
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-1">
            {!selectedId && (
              <button
                type="button"
                aria-label={searchOpen ? t("search.close") : t("search.open")}
                aria-pressed={searchOpen}
                onClick={toggleSearch}
                className={`stitch-btn h-11 w-11 ${searchOpen ? "stitch-accent-soft" : "hover:opacity-80"}`}
              >
                <span className="relative inline-flex">
                  <Search className="size-[19px]" />
                  {search && (
                    <span
                      className="absolute -right-1 -top-0.5 h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: "var(--accent)" }}
                    />
                  )}
                </span>
              </button>
            )}
            <div className="relative">
              <button
                type="button"
                aria-label={t("theme.label")}
                aria-expanded={themeMenuOpen}
                onClick={() => setThemeMenuOpen((v) => !v)}
                className="stitch-btn h-11 w-11 hover:opacity-80"
              >
                <Palette className="size-[19px]" />
              </button>
              {themeMenuOpen && (
                <div className="stitch-card absolute right-0 top-full z-40 mt-1.5 w-48 p-1.5 shadow-lg">
                  {THEMES.map((th) => (
                    <button
                      key={th.id}
                      type="button"
                      onClick={() => {
                        setTheme(th.id);
                        setThemeMenuOpen(false);
                      }}
                      className={`stitch-btn w-full min-h-11 justify-start px-2.5 py-1.5 text-left ${
                        theme === th.id ? "stitch-accent-soft" : "hover:opacity-80"
                      }`}
                    >
                      {locale === "ko" ? th.ko : th.en}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Edge to edge on a phone (the memo fills the screen), a comfortable gutter from `sm` up. */}
        <main ref={mainRef} className="min-h-0 flex-1 overflow-y-auto px-0 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:px-6 sm:py-5 sm:pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))]">
          {/* The list is kept mounted while a note is open (and behind the graph, the stats and
              the activity screen once it has been shown). Coming back to it used to rebuild the
              whole feed — cards, composer, window measurement — before the reader saw their list
              again (Batch 8-C: 뒤로 2.7–3.6 s at CPU 4x). Its own paint is skipped while it is
              hidden, and its window stays where it was. */}
          {feedMounted ? (
            <div style={{ display: feedVisible ? undefined : "none" }}>
              <NoteFeed
                t={t}
                locale={locale}
                searchOpen={searchOpen}
                setSearchOpen={setSearchOpen}
                searchText={searchText}
                setSearchText={setSearchText}
                search={search}
                typingSearch={searchOpen && searchText.trim() !== search}
                listPending={listPending}
                scrollRef={mainRef}
                applySearch={applySearch}
                clearSearch={clearSearch}
                searchRef={searchRef}
                tagFilter={tagFilter}
                setTagFilter={setTagFilter}
                folderFilter={folderFilter}
                selectFolder={selectFolder}
                actorFilter={actorFilter}
                selectActor={selectActor}
                scope={scope}
                visibilityFilter={visibilityFilter}
                setVisibilityFilter={setVisibilityFilter}
                applyScope={applyScope}
                visibleItems={visibleItems}
                totalNotes={totalNotes}
                viewMode={viewMode}
                setViewMode={setViewMode}
                sortOrder={sortOrder}
                changeSort={changeSort}
                listError={listError}
                listLoading={listLoading}
                items={items}
                loadList={loadList}
                nextCursor={nextCursor}
                loadingMore={loadingMore}
                loadMore={loadMore}
                draftRef={draftRef}
                composerFolder={composerFolder}
                setComposerFolder={setComposerFolder}
                folderPaths={folderPaths}
                composerTab={composerTab}
                setComposerTab={setComposerTab}
                composerFull={composerFull}
                setComposerFull={setComposerFull}
                keepOriginal={keepOriginal}
                setKeepOriginal={setKeepOriginal}
                uploading={uploading}
                replaceImage={uploadEditorImageFile}
                demoMode={demoMode}
                readOnly={readOnly}
                blobEnabled={blobEnabled}
                submitting={submitting}
                handleCreate={handleCreate}
                handleEditorPaste={handleEditorPaste}
                handleEditorDrop={handleEditorDrop}
                runToolbarAction={runToolbarAction}
                pickEditorFile={pickEditorFile}
                dragMemoId={dragMemoId}
                setDragMemoId={setDragMemoId}
                setDropFolder={setDropFolder}
                setDropTrash={setDropTrash}
                dropNote={dropNote}
                openDetail={openDetail}
                openDetailForEdit={openDetailForEdit}
                prefetchDetail={prefetchDetail}
                handleWikiClick={handleWikiClick}
                setLightbox={setLightbox}
              />
            </div>
          ) : null}

          {viewerTestRoute ? (
            <ErrorBoundary t={t}>
            <Suspense fallback={<p className="text-xs" style={{ color: "var(--muted)" }}>{t("common.loadingMore")}</p>}>
              <ViewerTest
                locale={locale}
                labels={{
                  title: t("viewer.testTitle"),
                  hint: t("viewer.testHint"),
                  pick: t("viewer.pickFile"),
                  open: t("viewer.open"),
                  loading: t("viewer.loading"),
                  failed: t("viewer.failed"),
                  download: t("viewer.download"),
                  close: t("viewer.close"),
                  retry: t("common.retry"),
                }}
              />
            </Suspense>
            </ErrorBoundary>
          ) : !selectedId && statsOpen ? (
            <ErrorBoundary t={t}>
            <Suspense fallback={<PaneSkeleton label={t("stats.title")} />}>
              <StatsView
                t={t}
                locale={locale}
                token={token}
                rows={statsRows}
                error={statsError}
                loading={statsLoading}
                onRefresh={() => void openStats()}
                onBack={goHome}
              />
            </Suspense>
            </ErrorBoundary>
          ) : !selectedId && scope === "graph" ? (
            <ErrorBoundary t={t}>
            <Suspense fallback={<GraphSkeleton label={t("graph.loading")} />}>
              <GraphView
                token={token}
                locale={locale}
                labels={{
                  title: t("graph.title"),
                  subtitle: t("graph.subtitle"),
                  all: t("graph.all"),
                  wikilink: t("graph.wikilink"),
                  temporal: t("graph.temporal"),
                  empty: t("graph.empty"),
                  hint: t("graph.hint"),
                  refresh: t("graph.refresh"),
                  truncated: t("graph.truncated"),
                  history: t("graph.history"),
                  loading: t("graph.loading"),
                  error: t("graph.error"),
                  zoomIn: t("graph.zoomIn"),
                  zoomOut: t("graph.zoomOut"),
                  reset: t("graph.reset"),
                  nodesList: t("graph.nodesList"),
                  noEdgesTitle: t("graph.noEdgesTitle"),
                  noEdgesBody: t("graph.noEdgesBody"),
                  groupFolder: t("graph.groupFolder"),
                  groupTag: t("graph.groupTag"),
                  ungrouped: t("graph.ungrouped"),
                  backToList: t("graph.backToList"),
                  theme: t("graph.theme"),
                  themeText: t("graph.themeText"),
                  themeNeon: t("graph.themeNeon"),
                  themeFocus: t("graph.themeFocus"),
                  themeFlat: t("graph.themeFlat"),
                  fit: t("graph.fit"),
                  hint3d: t("graph.hint3d"),
                  loading3d: t("graph.loading3d"),
                  webglFailed: t("graph.webglFailed"),
                }}
                onOpenNote={(id) => void openDetail(id)}
                onBack={goHome}
                themeId={theme}
              />
            </Suspense>
            </ErrorBoundary>
          ) : !selectedId && scope === "activity" ? (
            <ActivityFeed
              t={t}
              locale={locale}
              activityRows={activityRows}
              activityLoading={activityLoading}
              activityError={activityError}
              loadActivity={loadActivity}
              openDetail={openDetail}
            />
          ) : !selectedId ? null : detail ? (
            <ErrorBoundary t={t}>
              {!NoteDetail ? (
                <PaneSkeleton label={t("note.loading")} />
              ) : (
              <NoteDetail
                t={t}
                locale={locale}
                detail={detail}
                demoMode={demoMode}
                readOnly={readOnly}
                blobEnabled={blobEnabled}
                detailBodyPending={detailBodyPending}
                detailPreview={detailPreview}
                detailError={detailError}
                detailWarnings={noteWarnings[detail.id] ?? []}
                dismissDetailWarnings={() => dismissWarnings(detail.id)}
                copied={copied}
                setCopied={setCopied}
                copyText={copyText}
                setMemoFlag={setMemoFlag}
                openDetail={openDetail}
                openShare={openShare}
                detailShareState={detailShareState}
                openHistory={openHistory}
                handleInsight={handleInsight}
                onDeleteInsight={handleDeleteInsight}
                insightLoading={insightLoading}
                insightMd={insightMd}
                insightVersion={insightVersion}
                insightUpdatedAt={insightUpdatedAt}
                setDeleteOpen={setDeleteOpen}
                editing={editing}
                setEditing={setEditing}
                identityId={myActorId ?? myName ?? "local"}
                editFolderBase={editFolderBase}
                editFolder={editFolder}
                setEditFolder={setEditFolder}
                setEditFolderBase={setEditFolderBase}
                editSaving={editSaving}
                editError={editError}
                setEditError={setEditError}
                mergeToken={token}
                editConflict={editConflict}
                setEditConflict={setEditConflict}
                editorTab={editorTab}
                setEditorTab={setEditorTab}
                editorFull={editorFull}
                setEditorFull={setEditorFull}
                keepOriginal={keepOriginal}
                setKeepOriginal={setKeepOriginal}
                editAfterLoadRef={editAfterLoadRef}
                handleSaveEdit={handleSaveEdit}
                reloadLatestEdit={reloadLatestEdit}
                handleEditorPaste={handleEditorPaste}
                handleEditorDrop={handleEditorDrop}
                readUploadPreviews={readUploadPreviews}
                onReadImageInput={(input) => void handleReadImageInput(input, detail.id)}
                runToolbarAction={runToolbarAction}
                pickEditorFile={pickEditorFile}
                replaceImage={uploadEditorImageFile}
                showToast={showToast}
                detailPaneRef={detailPaneRef}
                detailContentRef={detailContentRef}
                headings={headings}
                outlineWidth={outlineWidth}
                setOutlineWidth={setOutlineWidth}
                mainRef={mainRef}
                handleWikiClick={handleWikiClick}
                toggleTaskAt={toggleTaskAt}
                setLightbox={setLightbox}
                setDocPreview={setDocPreview}
                setFolderFilter={setFolderFilter}
                setScope={setScope}
                closeDetail={closeDetail}
                loadList={loadList}
                search={search}
                detailId={detailId}
                loadComments={loadComments}
                comments={comments}
                commentsLoading={commentsLoading}
                commentsError={commentsError}
                commentsFadeRef={commentsFadeRef}
                commentDraft={commentDraft}
                setCommentDraft={setCommentDraft}
                commentReplyTo={commentReplyTo}
                setCommentReplyTo={setCommentReplyTo}
                commentBusy={commentBusy}
                postComment={postComment}
                attachCommentFiles={attachCommentFiles}
                commentAttachBusy={commentAttachBusy}
                commentDropHot={commentDropHot}
                setCommentDropHot={setCommentDropHot}
                commentFileRef={commentFileRef}
                commentImages={commentImages}
                setCommentImages={setCommentImages}
                editRef={editRef}
                myActor={myName}
                isAdmin={myRole === "admin"}
                updateComment={updateComment}
                deleteComment={deleteComment}
                />
              )}
            </ErrorBoundary>
          ) : selectedId ? (
            detailLoading ? (
              // Cold entry (a deep link into a note the list has not loaded yet): the pane's shape,
              // not a centered "loading…" sentence, so the screen never looks like it went away.
              <PaneSkeleton label={t("note.loading")} />
            ) : (
            <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-16 text-center">
              <span className="text-[13px]" style={{ color: "var(--muted)" }}>
                {detailError === "notfound" ? t("error.noteNotFound") : t("error.loadFailed")}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={closeDetail}
                  className="stitch-btn h-9 px-3 text-xs"
                  style={{ backgroundColor: "var(--surface-2)" }}
                >
                  {t("note.back")}
                </button>
                <button
                  type="button"
                  onClick={() => void openDetail(selectedId)}
                  className="stitch-btn h-9 px-3 text-xs text-white"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  {t("common.retry")}
                </button>
              </div>
            </div>
            )
          ) : null}
        </main>
      </div>

      {/* C1: in-browser office/PDF/Hangul preview for a note attachment. */}
      {docPreview && (
        <Suspense fallback={null}>
          <DocViewerDialog
            open
            url={docPreview.url}
            name={docPreview.name}
            locale={locale}
            labels={{
              loading: t("viewer.loading"),
              failed: t("viewer.failed"),
              download: t("viewer.download"),
              close: t("viewer.close"),
              retry: t("common.retry"),
            }}
            onClose={() => setDocPreview(null)}
          />
        </Suspense>
      )}

      {pushOpen && (
        <Suspense fallback={null}>
          <NotificationPanel
            open
            onClose={() => setPushOpen(false)}
            t={t}
            token={token}
            readOnly={readOnly}
          />
        </Suspense>
      )}

      {avatarsOpen && (
        <Suspense fallback={null}>
          <AvatarSettingsModal
            open={avatarsOpen}
            onClose={() => setAvatarsOpen(false)}
            t={t}
            locale={locale}
            token={token}
            actors={avatarActors}
          />
        </Suspense>
      )}

      <Suspense fallback={null}>
        <Modals
          t={t}
          locale={locale}
          token={token}
          myName={myName}
          roleOf={(role) => roleLabel(role, t)}
          lightbox={lightbox}
          setLightbox={setLightbox}
          deleteOpen={deleteOpen}
          setDeleteOpen={setDeleteOpen}
          handleDelete={handleDelete}
          wikiPreview={wikiPreview}
          setWikiPreview={setWikiPreview}
          shareOpen={shareOpen}
          setShareOpen={setShareOpen}
          shareBusy={shareBusy}
          onBlogChange={(id, published) => patchVisibility(id, undefined, published)}
          shareInfo={shareInfo}
          shareState={shareState}
          retryShare={openShare}
          shareUrl={shareUrl}
          setShareEnabled={setShareEnabled}
          setShareExpiry={setShareExpiry}
          copyText={copyText}
          shareCopied={shareCopied}
          setShareCopied={setShareCopied}
          sharePanelRef={sharePanelRef}
          pwOpen={pwOpen}
          setPwOpen={setPwOpen}
          pwCurrent={pwCurrent}
          setPwCurrent={setPwCurrent}
          pwNext={pwNext}
          setPwNext={setPwNext}
          pwConfirm={pwConfirm}
          setPwConfirm={setPwConfirm}
          pwMsg={pwMsg}
          pwBusy={pwBusy}
          changePassword={changePassword}
          pwPanelRef={pwPanelRef}
          inviteOpen={inviteOpen}
          setInviteOpen={setInviteOpen}
          demoMode={demoMode}
          inviteName={inviteName}
          setInviteName={setInviteName}
          inviteRole={inviteRole}
          setInviteRole={setInviteRole}
          inviteExpiry={inviteExpiry}
          setInviteExpiry={setInviteExpiry}
          inviteBusy={inviteBusy}
          createInvite={createInvite}
          inviteMsg={inviteMsg}
          setInviteMsg={setInviteMsg}
          inviteOutput={inviteOutput}
          inviteKind={inviteKind}
          setInviteKind={setInviteKind}
          setInviteOutput={setInviteOutput}
          setInviteShare={setInviteShare}
          inviteShare={inviteShare}
          shareInvite={shareInvite}
          myRole={myRole}
          tokens={tokens}
          tokensLoading={tokensLoading}
          tokensError={tokensError}
          loadTokens={loadTokens}
          changeTokenRole={changeTokenRole}
          revokeToken={revokeToken}
          trashOpen={trashOpen}
          setTrashOpen={setTrashOpen}
          trashBusy={trashBusy}
          trashRows={trashRows}
          restoreTrashed={restoreTrashed}
          purgeTrashed={purgeTrashed}
          historyOpen={historyOpen}
          setHistoryOpen={setHistoryOpen}
          historyBusy={historyBusy}
          historyRows={historyRows}
          historyCurrent={historyCurrent}
          historyPick={historyPick}
          setHistoryPick={selectHistory}
          historyDiff={historyDiff}
          setHistoryDiff={setHistoryDiff}
          historyPreview={historyPreview}
          restoreVersion={restoreVersion}
          detail={detail}
          handleWikiClick={handleWikiClick}
          importOpen={importOpen}
          setImportOpen={setImportOpen}
          handleImportFiles={handleImportFiles}
          toast={toast}
          toastRef={toastRef}
          toastAction={toastAction}
          dismissToast={dismissToast}
        />
      </Suspense>

      {updateReady && (
        <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 top-[calc(3.5rem+env(safe-area-inset-top,0px)+0.5rem)] z-[70] flex justify-center px-3">
          <button
            type="button"
            onClick={reloadForUpdate}
            className="pointer-events-auto inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium shadow-lg"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)", color: "var(--text)" }}
          >
            {t("update.available")} · {t("update.action")}
          </button>
        </div>
      )}

      <FabMenu
        t={t}
        hidden={fabHidden}
        onNewNote={fabNewNote}
        onVoiceMemo={() => setVoiceMode("speech")}
        onAttach={fabAttach}
        onQuickSearch={fabQuickSearch}
      />

      <Suspense fallback={null}>
        {voiceMode === "speech" && (
          <SpeechMemoModal
            t={t}
            onClose={() => setVoiceMode(null)}
            onSave={handleSpeechSave}
            onTextFallback={handleVoiceTextFallback}
            onSwitchAudio={audioRecordingSupported() ? () => setVoiceMode("audio") : undefined}
          />
        )}
        {voiceMode === "audio" && (
          <VoiceMemoModal t={t} token={token} onClose={() => setVoiceMode(null)} onSave={handleVoiceSave} />
        )}
      </Suspense>
    </div>
  );
}
