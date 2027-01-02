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

/**
 * The actors a mention can name, and how a written handle resolves to one.
 *
 * Korean follows a handle with a particle or honorific before the next space — `@hark에게`,
 * `@hark님`, `@rina2에게` — and the mention regex reads the whole Hangul syllable run as one
 * handle, so an exact lookup dropped every such mention. A handle that is not an exact actor is
 * therefore resolved to the longest known actor that is its prefix (`hark`, `rina2`), as long as
 * the prefix does not cut through another ASCII handle (`@hark2`, `@hark-jr` stay unknown).
 */
export interface MentionDirectory {
  /** Canonical actor ids (people, agents, `human`). */
  ids: readonly string[];
  resolve(handle: string): string | null;
}

/**
 * Korean names the agents and the owner go by in a note, mapped to the actor id a token is
 * issued for.
 *
 * The mention regex reads a Hangul run as one handle, so `@레미에게` arrives as `레미에게` and
 * used to be an `unknown_mention` even though `@remy에게` reached `remy`. These aliases close
 * that gap: `@레미가`, `@리나에게`, `@리나2에게` resolve to `remy` / `rina` / `rina2` (longest
 * alias first, so `리나2` never collapses to `리나`). An alias is only used when its target actor
 * is in this workspace's directory — a typo still warns instead of writing to a name that does
 * not exist. ASCII handles (`@hark2`, `@hark-jr`) are untouched: an ASCII letter or digit after
 * the alias refuses the match.
 */
export const MENTION_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  "레미": "remy",
  "리나": "rina",
  "리나2": "rina2",
  "뮤즈": "muse",
  "하크": "hark",
  "키링": "keyring",
  "큐": "manus-q",
});

export function mentionDirectory(ids: Iterable<string>): MentionDirectory {
  const canonical = [...new Set([...ids].filter((id) => typeof id === "string" && id.trim() !== ""))];
  const byLower = new Map<string, string>();
  for (const id of canonical) {
    const key = id.toLowerCase();
    if (!byLower.has(key)) byLower.set(key, id);
  }
  return {
    ids: canonical,
    resolve(raw: string): string | null {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      const lower = trimmed.toLowerCase();
      const exact = byLower.get(lower);
      if (exact) return exact;
      let best = "";
      for (const key of byLower.keys()) {
        if (!key || !lower.startsWith(key) || key.length <= best.length) continue;
        const next = trimmed[key.length] ?? "";
        // A cut inside another handle is not that actor; a Hangul particle after it is.
        if (/[A-Za-z0-9._-]/.test(next)) continue;
        best = key;
      }
      if (best) return byLower.get(best) ?? null;
      // Korean alias with a particle (`레미가`, `리나에게`): longest alias wins and the target
      // must be a known actor of this workspace.
      let aliasBest = "";
      let aliasTarget: string | null = null;
      for (const [alias, target] of Object.entries(MENTION_ALIASES)) {
        if (!trimmed.startsWith(alias) || alias.length <= aliasBest.length) continue;
        const next = trimmed[alias.length] ?? "";
        if (next && /[A-Za-z0-9._@:+\-]/.test(next)) continue;
        const resolved = byLower.get(target.toLowerCase());
        if (!resolved) continue;
        aliasBest = alias;
        aliasTarget = resolved;
      }
      return aliasTarget;
    },
  };
}

export async function knownMentionActors(
  deps: Pick<AppDeps, "storage">,
  humans: Iterable<string>,
  strict = false,
): Promise<MentionDirectory> {
  const ids = new Set<string>(["human"]);
  for (const human of humans) ids.add(human);

  try {
    const rows = await deps.storage.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_tokens WHERE expires_at IS NULL OR expires_at > ?",
      [new Date().toISOString()],
    );
    for (const row of rows) ids.add(row.agent_id);
  } catch (error) {
    if (strict) throw error;
    return mentionDirectory(ids);
  }
  return mentionDirectory(ids);
}

/**
 * Which known actors a body mentions, and which written handles matched nobody.
 *
 * `unknown` is what the lint side reports as an `unknown_mention` warning: the writer typed an
 * @handle that reaches no inbox, and nothing else would tell them.
 */
export function analyzeMentions(
  markdown: string,
  directory: MentionDirectory,
): { targets: string[]; unknown: string[]; rawByTarget: Record<string, string> } {
  const targets: string[] = [];
  const unknown: string[] = [];
  const rawByTarget: Record<string, string> = {};
  for (const raw of extractMentionHandles(markdown)) {
    const resolved = directory.resolve(raw);
    if (resolved) {
      if (!targets.includes(resolved)) {
        targets.push(resolved);
        rawByTarget[resolved] = raw;
      }
    } else if (!unknown.includes(raw)) {
      unknown.push(raw);
    }
  }
  return { targets: targets.slice(0, 20), unknown: unknown.slice(0, 20), rawByTarget };
}

/** The first line (1-based) where `@handle` appears in a body. */
export function mentionLine(markdown: string, handle: string): number {
  const index = markdown.indexOf(`@${handle}`);
  if (index < 0) return 1;
  let line = 1;
  for (let i = 0; i < index; i += 1) if (markdown[i] === "\n") line += 1;
  return line;
}

/** Non-blocking `warnings` entries for handles that match no known actor. */
export function unknownMentionWarnings(
  markdown: string,
  directory: MentionDirectory,
): Array<{ code: "unknown_mention"; message: string; line: number; detail: { handle: string } }> {
  return analyzeMentions(markdown, directory).unknown.slice(0, 5).map((handle) => ({
    code: "unknown_mention" as const,
    message: `@${handle} matches no known actor — this mention reaches no inbox. Check the spelling or the agent id.`,
    line: mentionLine(markdown, handle),
    detail: { handle },
  }));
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
    knownActors: MentionDirectory;
  },
  strict = false,
): Promise<{ added: number; removed: number }> {
  try {
    const analysis = analyzeMentions(input.content, input.knownActors);
    const desired = analysis.targets;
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
          mentionSnippet(input.content, analysis.rawByTarget[handle] ?? handle),
          createdAt,
        ],
      );
      added += 1;
    }

    return { added, removed };
  } catch (error) {
    if (strict) throw error;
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
