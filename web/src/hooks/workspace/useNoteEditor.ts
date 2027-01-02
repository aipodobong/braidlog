import { hasMergeMarkers } from "../../lib/merge-markers";
import { useRef, useState } from "react";
import { clearEditRecovery, recoveryForNote } from "../../lib/edit-recovery";
import { getDraftText } from "../../lib/draft-store";
import type { MemoDetail } from "../../types";

import type { WorkspaceState } from "./useWorkspaceState";

interface Dependencies {
  state: WorkspaceState;
  forgetBootFeed: () => void;
  loadList: (query?: string) => Promise<void>;
}

export function useNoteEditor({ state, forgetBootFeed, loadList }: Dependencies) {
  const {
    myActorId, myName, setEditDraft, setEditFolder, setEditFolderBase, setEditError, setEditConflict,
    setEditing, detail, editConflict, demoMode, authHeaders, editFolder, noteUnauthorized, rememberWarnings,
    cache, openNoteIdRef, setDetail, setDetailBodyPending, setDetailPreview, showToast, t, searchTermRef,
    statusMessage, editFolderBase,
  } = state;

  const [editorTab, setEditorTab] = useState<"write" | "preview">("write");
  // One PUT per press: a double tap used to send the same save twice, and the second one raced
  // the version the first one had already written.
  const editSavingRef = useRef(false);
  const [editSaving, setEditSaving] = useState(false);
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
  const handleSaveEdit = async () => {
    // A second press while the first write is still on the wire is not a second save.
    if (editSavingRef.current) return;
    // Read once, at the press: the textarea is no longer React state at this level.
    const body = getDraftText("edit");
    if (!detail || editConflict || !body.trim() || demoMode) return;
    if (hasMergeMarkers(body) && !window.confirm(t("merge.unresolved"))) return;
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

  return {
    editSaving, beginEdit, editorTab, setEditorTab, handleSaveEdit, reloadLatestEdit,
  };
}
