// Shared guards for agent writes and the mention inbox. Folder boundaries must
// match path segments, and unchanged mentions keep read_at so they are not reset.
import type { AppDeps, AuthIdentity, MemoRow } from "../types.js";

export function isAgentActor(auth: AuthIdentity): boolean {
  return auth.kind !== "human" && auth.role !== "admin";
}

/**
 * A token that carries a scope — `allowed_folders` or `comment_only`.
 *
 * `isAgentActor` exempts `admin` because an admin token is the owner's own key and may unlock
 * notes. That exemption silently also dropped the scope: an `admin` token issued with
 * `allowed_folders: ["work"]` or `comment_only: true` wrote anywhere (QA 88회차). A scope is a
 * promise made to whoever holds that token, so it binds at every role. A person is never bound.
 */
export function carriesScope(auth: AuthIdentity): boolean {
  return auth.kind !== "human" && (auth.allowedFolders != null || auth.commentOnly === true);
}

export type GuardFailure = { status: 403 | 423; body: string; json?: Record<string, unknown> };

export function checkNoteWrite(
  auth: AuthIdentity,
  row: MemoRow,
  opts?: { targetFolder?: string | null },
): GuardFailure | null {
  // A scoped admin token is still bound by its scope, but the human-lock is a freeze the owner
  // set: an admin key may write over it, exactly as `isAgentActor` said before.
  if (!isAgentActor(auth) && !carriesScope(auth)) return null;

  if (isAgentActor(auth) && row.locked) {
    return {
      status: 423,
      body: "ERR|note_locked",
      json: {
        ok: false,
        error: "ERR|note_locked",
        memo_id: row.id,
        locked_by: row.locked_by ?? "human",
        locked_at: row.locked_at ?? null,
        next_action: `This note is locked by a human. Post a change proposal via POST /api/v1/pages/${row.id}/comments instead.`,
      },
    };
  }

  if (auth.commentOnly) {
    return {
      status: 403,
      body: "ERR|comment_only_token",
      json: {
        ok: false,
        error: "ERR|comment_only_token",
        memo_id: row.id,
        next_action: `This token may not edit note bodies. Post to POST /api/v1/pages/${row.id}/comments instead.`,
      },
    };
  }

  const targetFolder = opts?.targetFolder;
  if (
    !folderAllowed(auth.allowedFolders, row.folder ?? "") ||
    (targetFolder != null && !folderAllowed(auth.allowedFolders, targetFolder))
  ) {
    return {
      status: 403,
      body: "ERR|folder_scope_denied",
      json: {
        ok: false,
        error: "ERR|folder_scope_denied",
        memo_id: row.id,
        folder: targetFolder ?? row.folder ?? "",
        allowed_folders: auth.allowedFolders ?? [],
      },
    };
  }

  return null;
}

/**
 * The folder half of the guard, on its own.
 *
 * A comment is a write to a discussion, not to a note body: a comment-only token is supposed to be
 * able to post one, and a locked note is exactly where an agent must ask through a comment. What
 * still binds is the folder promise (`allowed_folders`), so this checks that and nothing else —
 * a scoped token cannot leave marks on a note outside its folders (QA keyring P1).
 */
export function checkNoteScope(
  auth: AuthIdentity,
  folder: string | null | undefined,
): GuardFailure | null {
  if (!carriesScope(auth)) return null;
  const target = folder ?? "";
  if (folderAllowed(auth.allowedFolders, target)) return null;
  return {
    status: 403,
    body: "ERR|folder_scope_denied",
    json: {
      ok: false,
      error: "ERR|folder_scope_denied",
      folder: target,
      allowed_folders: auth.allowedFolders ?? [],
    },
  };
}

export function checkTokenWrite(
  auth: AuthIdentity,
  opts: { targetFolder?: string | null; bodyWrite: boolean },
): GuardFailure | null {
  if (!isAgentActor(auth) && !carriesScope(auth)) return null;

  if (auth.commentOnly && opts.bodyWrite) {
    return {
      status: 403,
      body: "ERR|comment_only_token",
      json: { ok: false, error: "ERR|comment_only_token" },
    };
  }

  const folder = opts.targetFolder ?? "";
  if (!folderAllowed(auth.allowedFolders, folder)) {
    return {
      status: 403,
      body: "ERR|folder_scope_denied",
      json: {
        ok: false,
        error: "ERR|folder_scope_denied",
        folder,
        allowed_folders: auth.allowedFolders ?? [],
      },
    };
  }

  return null;
}

export function folderAllowed(
  allowed: string[] | null | undefined,
  folder: string,
): boolean {
  if (allowed == null) return true;
  const normalizedFolder = folder.replace(/^\/+|\/+$/g, "");
  return allowed.some((entry) => {
    const normalizedEntry = entry.replace(/^\/+|\/+$/g, "");
    return normalizedFolder === normalizedEntry ||
      (normalizedEntry !== "" && normalizedFolder.startsWith(`${normalizedEntry}/`));
  });
}

export function extractMentionHandles(markdown: string): string[] {
  const masked = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/!?\[[^\]\n]*\]\([^)\n]*\)/g, " ")
    .replace(/https?:\/\/\S+/g, " ");
  const handles: string[] = [];
  const seen = new Set<string>();
  const pattern = /(?<![\p{L}\p{N}._%+-])@([\p{L}\p{N}][\p{L}\p{N}._-]{0,63})/gu;
  for (const match of masked.matchAll(pattern)) {
    const handle = match[1];
    if (handle === undefined || masked[match.index + match[0].length] === "/") continue;
    if (!seen.has(handle)) {
      seen.add(handle);
      handles.push(handle);
      if (handles.length >= 20) break;
    }
  }
  return handles;
}

export async function knownMentionActors(
  deps: Pick<AppDeps, "storage">,
  humans: Iterable<string>,
): Promise<Set<string>> {
  const known = new Set<string>(["human"]);
  for (const human of humans) {
    known.add(human);
    known.add(human.toLowerCase());
  }

  try {
    const rows = await deps.storage.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_tokens WHERE expires_at IS NULL OR expires_at > ?",
      [new Date().toISOString()],
    );
    for (const row of rows) {
      known.add(row.agent_id);
      known.add(row.agent_id.toLowerCase());
    }
  } catch {
    return known;
  }
  return known;
}

export function mentionSnippet(markdown: string, handle: string, max = 140): string {
  const index = markdown.indexOf(`@${handle}`);
  if (index === -1) return markdown.trim().slice(0, max);

  const start = Math.max(0, index - 30);
  const snippet = markdown
    .slice(start, start + max)
    .replace(/\s+/g, " ")
    .trim();
  return start > 0 ? `…${snippet}` : snippet;
}

export async function syncMentions(
  deps: Pick<AppDeps, "storage">,
  input: {
    memoId: string;
    sourceType: "note" | "comment";
    sourceId: string;
    content: string;
    mentionedBy: string;
    knownActors: ReadonlySet<string>;
  },
): Promise<{ added: number; removed: number }> {
  try {
    const desired = extractMentionHandles(input.content)
      .filter((handle) => input.knownActors.has(handle))
      .slice(0, 20);
    const rows = await deps.storage.query<{ target_actor: string }>(
      "SELECT target_actor FROM mentions WHERE source_type = ? AND source_id = ?",
      [input.sourceType, input.sourceId],
    );
    const existing = new Set(rows.map((row) => row.target_actor));
    let added = 0;
    let removed = 0;

    for (const target of existing) {
      if (!desired.includes(target)) {
        await deps.storage.execute(
          "DELETE FROM mentions WHERE source_type = ? AND source_id = ? AND target_actor = ?",
          [input.sourceType, input.sourceId, target],
        );
        removed += 1;
      }
    }

    const createdAt = new Date().toISOString();
    for (const handle of desired) {
      if (existing.has(handle)) continue;
      await deps.storage.execute(
        "INSERT OR IGNORE INTO mentions (id, memo_id, source_type, source_id, target_actor, mentioned_by, snippet, read_at, created_at) VALUES (?,?,?,?,?,?,?,NULL,?)",
        [
          crypto.randomUUID(),
          input.memoId,
          input.sourceType,
          input.sourceId,
          handle,
          input.mentionedBy,
          mentionSnippet(input.content, handle),
          createdAt,
        ],
      );
      added += 1;
    }

    return { added, removed };
  } catch {
    return { added: 0, removed: 0 };
  }
}

export async function clearMentions(
  deps: Pick<AppDeps, "storage">,
  sourceType: "note" | "comment",
  sourceId: string,
): Promise<void> {
  try {
    await deps.storage.execute(
      "DELETE FROM mentions WHERE source_type = ? AND source_id = ?",
      [sourceType, sourceId],
    );
  } catch {
    // Mentions are optional until migration 0008 has been applied.
  }
}
