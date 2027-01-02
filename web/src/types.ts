/**
 * Shared shapes and UI constants.
 *
 * Everything here is a description of what the API answers, plus the one list of themes that
 * both the sidebar's account menu and the header menu render. No logic lives in this module.
 */

export type ShareState = "public" | "private" | "unknown";

export type VisibilityFilter = "public" | "link" | "blog" | "scheduled";

export interface MemoSummary {
  visibility?: {
    link: "live" | "expired" | "none" | "unknown";
    blog: "published" | "scheduled" | "none" | "unknown";
    published_version: number | null;
    current_version: number;
    modified: boolean;
  };
  cover_image_url?: string | null;
  id: string;
  title: string;
  summary_l0: string;
  tags_json: string;
  version: number;
  last_actor: string;
  actor_kind?: "human" | "agent";
  updated_at: string;
  folder: string;
  pinned: number;
  /** True when a public share link exists (public_shares row). */
  shared?: boolean | null;
  share_state?: ShareState;
  expires_at?: string | null;
  status: string;
  /** `LENGTH(content)` hint from the list endpoint: the client skips warming oversized notes. */
  content_chars?: number;
}

export interface MemoDetail extends Pick<MemoSummary, "visibility" | "shared" | "share_state"> {
  expires_at?: string | null;
  id: string;
  title: string;
  content_md: string;
  version: number;
  last_actor: string;
  actor_kind?: "human" | "agent";
  updated_at: string;
  folder: string;
  pinned: boolean;
  status: string;
  /** The stored AI insight for this note, if one was generated (`POST /app/insights`). */
  insight_md?: string | null;
  insight_version?: number | null;
  insight_updated_at?: string | null;
  /** Set by an agent freeze; both change the server's ETag without bumping `version`. */
  locked?: boolean;
  locked_by?: string | null;
  locked_at?: string | null;
  /** Per-note agent work marker (0017): doing/done claim. Null on a note nobody claimed. */
  work?: WorkInfo | null;
}

export interface WorkInfo {
  state: "doing" | "done";
  by: string | null;
  until: string | null;
  at: string | null;
  note: string | null;
  expired: boolean;
}

/**
 * One answer from `GET /api/v1/pages/:id`: the body, or the reason there is none.
 * `unchanged` is the 304 case — the cached copy is still the newest one.
 */
export type DetailFetch = {
  shareState?: ShareState; // From the detail or its revalidated device copy.
  detail: MemoDetail | null;
  status: "ok" | "unchanged" | "notfound" | "trashed" | "error";
};
export type CommentsFetch = { rows: CommentRow[] | null; status: "ok" | "error" };

export interface FolderRow {
  folder: string;
  count: number;
  archived: number;
}

export interface ActivityRow {
  id: string;
  actor: string;
  actor_kind?: "human" | "agent";
  action: string;
  memo_id: string;
  title: string;
  version: number | null;
  created_at: string;
  snippet?: string;
}

export type ViewScope = "all" | "pinned" | "shared" | "archived" | "activity" | "graph";

/**
 * One non-blocking remark the server sent back with a save (batch 9-D).
 * `code` is what the UI translates; `message` is the English text an agent would read.
 */
export type MarkdownWarningCode = "unclosed_code_fence" | "table_column_mismatch" | "missing_wikilink" | "unknown_mention";
export type MarkdownWarning = {
  code: MarkdownWarningCode;
  message: string;
  line: number;
  column?: number;
  detail?: Record<string, string | number>;
};

/**
 * An image pasted or dropped on the read view (not the editor) while it is still compressing or
 * uploading: the local preview URL shown at the end of the note until the save lands.
 */
export interface ReadUploadPreview {
  id: string;
  noteId: string;
  url: string;
  name: string;
}

export type Role = "read" | "write" | "admin";

export interface TokenRow {
  id: string;
  agent_id: string;
  role: Role;
  created_at: string;
  expires_at: string | null;
  expired?: boolean;
}

export interface TrashRow {
  id: string;
  title: string;
  summary_l0: string;
  updated_at: string;
  last_actor: string;
  deleted_at: string | null;
}

export interface HistoryRow {
  edit_reason?: string | null;
  change_summary?: { lines_added: number; lines_removed: number };
  previewState?: "loading" | "failed";
  id: string;
  version: number;
  content?: string | null;
  reason: string;
  actor: string;
  actor_kind?: "human" | "agent";
  created_at: string;
  redacted?: boolean;
}

export interface CommentRow {
  id: string;
  content: string;
  author: string;
  actor_kind?: "human" | "agent";
  created_at: string;
  /** Present once the comment has been edited (or the server answered with the column). */
  updated_at?: string;
  /** NULL/absent = a top-level comment; otherwise the id of the root comment this reply belongs to. */
  parent_id?: string | null;
  /** Author of the root comment (the `↪ @작성자` badge), filled by the server on reads. */
  parent_author?: string | null;
}

/** The theme catalogue: shown in the sidebar account menu and in the header's palette menu. */
export const THEMES = [
  { id: "default", ko: "기본 (Default)", en: "Default" },
  { id: "midnight-indigo", ko: "미드나잇 인디고", en: "Midnight Indigo" },
  { id: "forest-sage", ko: "포레스트 세이지", en: "Forest Sage" },
  { id: "warm-sepia", ko: "웜 세피아", en: "Warm Sepia" },
  { id: "nordic-snow", ko: "노르딕 스노우", en: "Nordic Snow" },
  { id: "rose-quartz", ko: "로즈 쿼츠", en: "Rose Quartz" },
  { id: "aurora-nordic", ko: "오로라 노르딕", en: "Aurora Nordic" },
] as const;
