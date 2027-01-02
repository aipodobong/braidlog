// The read-side indexes: trash, folders, tags, activity and one note's history.
import { errText } from "../errors.js";
import { escapeLike, parseCursor } from "../http/keys.js";
import { respondJsonWithEtag, shapePage } from "../http/respond.js";
import { classifyActor, diffBlocks, extractTitle, snapshotMeta, normalizeFolder, publicBlocks } from "../../lib/note-utils.js";
import { resolveMemoId } from "./notes.js";
import { carriesScope } from "../notes/guardrails.js";
import { intParam, intParamClamped } from "../../lib/params.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, MemoRow } from "../types.js";

export function registerLibraryRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, authenticate, demoPrivateReadDenied } = ctx;

    app.get(`${prefix}/trash`, async (c) => {
      const authErr = await authenticate(c, false);
      // R2: in a read-only demo this surface answers 403 (not 401) for an unauthenticated
      // caller as well, so a visitor learns the door is closed instead of looking for a token.
      if (authErr) {
        if (deps.readOnlyDemo) return c.text(errText("forbidden", 403).body, 403);
        return authErr;
      }
      const denied = demoPrivateReadDenied(c, c.get("auth"));
      if (denied) return denied;
      // The trash used to return every trashed note in one answer (50 KB / 118 rows on staging).
      // It is paged like the list surfaces: `limit` (default 20, clamp 1..200), an `off|<n>`
      // cursor in `next_cursor`, and the same `fields` / `max_tokens` projection as /query.
      const limitInfo = intParamClamped(c.req.query("limit"), 20, 1, 200);
      const limit = limitInfo.value;
      const limitClamped = limitInfo.clamped ? { limit_clamped: true } : {};
      const rawCursor = (c.req.query("cursor") ?? "").trim();
      const cursor = rawCursor ? parseCursor(rawCursor) : null;
      if (rawCursor && (!cursor || cursor.kind !== "offset")) {
        return c.text(errText("invalid_cursor", 400).body, 400);
      }
      const offset = cursor && cursor.kind === "offset" ? cursor.offset : intParam(c.req.query("offset"), 0, 0, 1_000_000);
      const [countRows, fetched] = (await deps.storage.batch([
        { sql: "SELECT COUNT(*) AS cnt FROM memos WHERE status = 'trashed'", params: [] },
        {
          sql: "SELECT id, title, summary_l0, updated_at, last_actor, deleted_at FROM memos WHERE status = 'trashed' ORDER BY deleted_at DESC, updated_at DESC, id ASC LIMIT ? OFFSET ?",
          params: [limit + 1, offset],
        },
      ])) as [Array<{ cnt: number }>, Array<Record<string, unknown>>];
      const total = Number(countRows[0]?.cnt ?? 0);
      const page = fetched.length > limit ? fetched.slice(0, limit) : fetched;
      const shaped = shapePage(c, page);
      // B-03: page the rows actually returned, not the untruncated slice (max_tokens cut).
      const returned = shaped.items.length;
      const hasMore = fetched.length > returned;
      return respondJsonWithEtag(c, {
        ok: true,
        total,
        limit,
        offset,
        has_more: hasMore,
        next_cursor: hasMore ? `off|${offset + returned}` : null,
        items: shaped.items,
        estimated_tokens: shaped.estimated_tokens,
        ...limitClamped,
        ...(shaped.truncated ? { truncated: true } : {}),
      });
    });

    // 2c.2 Folders — folder paths with the counts of the list each one opens (read+; public in the demo).
    app.get(`${prefix}/folders`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const rows = await deps.storage.query<{ folder: string; count: number; archived: number; updated_at: string }>(
        `SELECT folder,
                SUM(CASE WHEN status = 'normal' THEN 1 ELSE 0 END) AS count,
                SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived,
                MAX(updated_at) AS updated_at
           FROM memos
          WHERE status IN ('normal', 'archived')
          GROUP BY folder
          ORDER BY folder ASC`,
      );
      // What each folder holds directly.
      const direct = new Map<string, { count: number; archived: number; updated_at: string | null }>();
      for (const row of rows) {
        direct.set(row.folder ?? "", {
          count: Number(row.count ?? 0),
          archived: Number(row.archived ?? 0),
          updated_at: row.updated_at ?? null,
        });
      }
      // The flattened tree the sidebar walks: every ancestor of a used folder appears once, so
      // `work/auction` also creates `work` even when no note sits there.
      const paths = new Set<string>([""]);
      for (const folder of direct.keys()) {
        if (!folder) continue;
        const segments = folder.split("/");
        for (let i = 1; i <= segments.length; i++) paths.add(segments.slice(0, i).join("/"));
      }
      // A folder's number is the list a press of it opens: `GET /query?folder=X` matches X and
      // every descendant (`work` also lists `work/auction`), so the count here is the whole
      // subtree — direct-only counts made `demo 1` open three notes. The root row is the exact
      // "미분류" list (`folder = ''`), so it stays direct.
      // Folders that exist before they hold a note (the sidebar's `+`). A path stays real until
      // it is deleted, so an empty folder survives a reload and can receive the first drop.
      const defs = await deps.storage
        .query<{ path: string }>("SELECT path FROM folder_defs ORDER BY path ASC")
        .catch(() => [] as Array<{ path: string }>);
      for (const def of defs) {
        const path = def.path ?? "";
        if (!path) continue;
        const segments = path.split("/");
        for (let i = 1; i <= segments.length; i++) paths.add(segments.slice(0, i).join("/"));
      }
      const items = [...paths].sort().map((folder) => {
        if (folder === "") {
          const own = direct.get("");
          return { folder, count: own?.count ?? 0, archived: own?.archived ?? 0, updated_at: own?.updated_at ?? null };
        }
        const subtree = `${folder}/`;
        let count = 0;
        let archived = 0;
        let updatedAt: string | null = null;
        for (const [path, entry] of direct) {
          if (path !== folder && !path.startsWith(subtree)) continue;
          count += entry.count;
          archived += entry.archived;
          if (entry.updated_at && (!updatedAt || entry.updated_at > updatedAt)) updatedAt = entry.updated_at;
        }
        return { folder, count, archived, updated_at: updatedAt };
      });
      return respondJsonWithEtag(c, { ok: true, total: items.length, paths: [...paths].sort(), items });
    });

    // 2c.2b Create a folder that no note has to live in yet (write+).
    //
    // The path is normalised exactly like `memos.folder` (no `..`, no Windows-forbidden
    // characters), so a folder created here is the same folder a note is moved into. Creating
    // an existing folder is not an error: the caller wanted the folder to exist, and it does.
    app.post(`${prefix}/folders`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      // A scoped or comment-only token is a key to some notes, not to the workspace's shape:
      // folder creation/renames were a side door around `allowed_folders` (QA 35회차).
      const authGate = c.get("auth");
      if (carriesScope(authGate)) {
        return c.json({ ok: false, error: "ERR|folder_scope_denied", allowed_folders: authGate.allowedFolders ?? [] }, 403);
      }
      const body = (await c.req.json().catch(() => null)) as { folder?: unknown } | null;
      const folder = normalizeFolder(typeof body?.folder === "string" ? body.folder : "");
      if (folder === null || folder === "") return c.text(errText("invalid_folder", 400).body, 400);
      const inMemos = await deps.storage.first<{ folder: string }>("SELECT folder FROM memos WHERE folder = ? LIMIT 1", [folder]);
      const inDefs = await deps.storage.first<{ path: string }>("SELECT path FROM folder_defs WHERE path = ?", [folder]);
      if (inMemos || inDefs) return c.json({ ok: true, folder, created: false });
      const now = new Date().toISOString();
      await deps.storage.execute(
        "INSERT OR IGNORE INTO folder_defs (path, created_at, updated_at) VALUES (?, ?, ?)",
        [folder, now, now],
      );
      return c.json({ ok: true, folder, created: true }, 201);
    });

    // 2c.2c Rename (or move) a folder and everything under it (write+).
    //
    // The notes move first and keep their relative place: renaming `work` to `job` turns
    // `work/auction` into `job/auction` in one UPDATE. Renaming onto an existing folder merges
    // the two (`merged: true`) instead of refusing — the caller asked for one folder, and one
    // folder is what they get. A note's `version` does not move: a rename is not an edit of the
    // note, and bumping 40 versions would make every open editor see a false conflict.
    app.patch(`${prefix}/folders`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      // A scoped or comment-only token is a key to some notes, not to the workspace's shape:
      // folder creation/renames were a side door around `allowed_folders` (QA 35회차).
      const authGate = c.get("auth");
      if (carriesScope(authGate)) {
        return c.json({ ok: false, error: "ERR|folder_scope_denied", allowed_folders: authGate.allowedFolders ?? [] }, 403);
      }
      const body = (await c.req.json().catch(() => null)) as { from?: unknown; to?: unknown } | null;
      const from = normalizeFolder(typeof body?.from === "string" ? body.from : "");
      const to = normalizeFolder(typeof body?.to === "string" ? body.to : "");
      if (from === null || to === null) return c.text(errText("invalid_folder", 400).body, 400);
      if (to === "") return c.text(errText("invalid_folder", 400).body, 400);
      // Bulk-moving uncategorized (`""`) notes into a target folder.
      if (from === "") {
        const auth = c.get("auth");
        if (auth.allowedFolders && !auth.allowedFolders.some((f) => to === f || to.startsWith(`${f}/`))) {
          return c.text(errText("folder_forbidden", 403).body, 403);
        }
        const target = await deps.storage.first<{ count: number }>(
          "SELECT (SELECT COUNT(*) FROM memos WHERE folder = ?) + (SELECT COUNT(*) FROM folder_defs WHERE path = ?) AS count",
          [to, to],
        );
        const merged = Number(target?.count ?? 0) > 0;
        const now = new Date().toISOString();
        const moved = await deps.storage.execute(
          "UPDATE memos SET folder = ?, updated_at = ? WHERE folder = '' AND status != 'trashed'",
          [to, now],
        );
        await deps.storage.execute(
          "INSERT OR IGNORE INTO folder_defs (path, created_at, updated_at) VALUES (?, ?, ?)",
          [to, now, now],
        );
        return c.json({ ok: true, from: "", to, moved: moved.changes ?? 0, merged });
      }
      // A folder cannot be moved inside itself: `a` → `a/b` would leave `a/b/b` behind forever.
      if (to === from || to.startsWith(`${from}/`)) {
        return c.json({ ok: true, from, to: from, moved: 0, merged: false, unchanged: true });
      }
      const prefix = `${escapeLike(from)}/%`;
      const inMemos = await deps.storage.first<{ count: number }>(
        "SELECT COUNT(*) AS count FROM memos WHERE folder = ? OR folder LIKE ? ESCAPE '\\'",
        [from, prefix],
      );
      const inDefs = await deps.storage.first<{ count: number }>(
        "SELECT COUNT(*) AS count FROM folder_defs WHERE path = ? OR path LIKE ? ESCAPE '\\'",
        [from, prefix],
      );
      const total = Number(inMemos?.count ?? 0) + Number(inDefs?.count ?? 0);
      if (total === 0) return c.text(errText("folder_not_found", 404).body, 404);
      const target = await deps.storage.first<{ count: number }>(
        "SELECT (SELECT COUNT(*) FROM memos WHERE folder = ?) + (SELECT COUNT(*) FROM folder_defs WHERE path = ?) AS count",
        [to, to],
      );
      const merged = Number(target?.count ?? 0) > 0;
      const now = new Date().toISOString();
      // `substr(folder, len+1)` is "" for the folder itself (so it becomes exactly `to`) and
      // "/child" for anything below it (so the subtree keeps its shape).
      const moved = await deps.storage.execute(
        "UPDATE memos SET folder = ? || substr(folder, ?) WHERE folder = ? OR folder LIKE ? ESCAPE '\\'",
        [to, from.length + 1, from, prefix],
      );
      if (merged) {
        // The target already exists: the source rows have nowhere to go, so they are dropped
        // after their notes have joined the target folder.
        await deps.storage.execute(
          "DELETE FROM folder_defs WHERE path = ? OR path LIKE ? ESCAPE '\\'",
          [from, prefix],
        );
      } else {
        await deps.storage.execute(
          "UPDATE folder_defs SET path = ? || substr(path, ?), updated_at = ? WHERE path = ? OR path LIKE ? ESCAPE '\\'",
          [to, from.length + 1, now, from, prefix],
        );
      }
      await deps.storage.execute(
        "INSERT OR IGNORE INTO folder_defs (path, created_at, updated_at) VALUES (?, ?, ?)",
        [to, now, now],
      );
      return c.json({ ok: true, from, to, moved: moved.changes ?? 0, merged });
    });

    // 2c.2d Delete a folder without losing the notes in it (write+).
    //
    // `mode=parent` (the default) keeps every note and hands it to the parent folder, with the
    // subtree intact (`work/auction` → `auction` when `work` goes). `mode=root` unsorts the
    // whole subtree into 미분류. Notes are never deleted here: a folder is a label, and a label
    // that goes away must not take writing with it.
    app.delete(`${prefix}/folders`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      // A scoped or comment-only token is a key to some notes, not to the workspace's shape:
      // folder creation/renames were a side door around `allowed_folders` (QA 35회차).
      const authGate = c.get("auth");
      if (carriesScope(authGate)) {
        return c.json({ ok: false, error: "ERR|folder_scope_denied", allowed_folders: authGate.allowedFolders ?? [] }, 403);
      }
      const path = normalizeFolder(c.req.query("path") ?? "");
      if (path === null || path === "") return c.text(errText("invalid_folder", 400).body, 400);
      const mode = (c.req.query("mode") ?? "parent").trim().toLowerCase();
      if (mode !== "parent" && mode !== "root") return c.text(errText("invalid_mode", 400).body, 400);
      const prefix = `${escapeLike(path)}/%`;
      const inMemos = await deps.storage.first<{ count: number }>(
        "SELECT COUNT(*) AS count FROM memos WHERE folder = ? OR folder LIKE ? ESCAPE '\\'",
        [path, prefix],
      );
      const inDefs = await deps.storage.first<{ count: number }>(
        "SELECT COUNT(*) AS count FROM folder_defs WHERE path = ? OR path LIKE ? ESCAPE '\\'",
        [path, prefix],
      );
      if (Number(inMemos?.count ?? 0) + Number(inDefs?.count ?? 0) === 0) {
        return c.text(errText("folder_not_found", 404).body, 404);
      }
      const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      const now = new Date().toISOString();
      let moved: number;
      if (mode === "root") {
        const res = await deps.storage.execute(
          "UPDATE memos SET folder = '' WHERE folder = ? OR folder LIKE ? ESCAPE '\\'",
          [path, prefix],
        );
        moved = res.changes ?? 0;
        await deps.storage.execute("DELETE FROM folder_defs WHERE path = ? OR path LIKE ? ESCAPE '\\'", [path, prefix]);
      } else {
        const exact = await deps.storage.execute("UPDATE memos SET folder = ? WHERE folder = ?", [parent, path]);
        // A top-level folder's children become top-level folders; nothing takes a leading slash.
        const below = parent
          ? await deps.storage.execute(
              "UPDATE memos SET folder = ? || substr(folder, ?) WHERE folder LIKE ? ESCAPE '\\'",
              [parent, path.length + 1, prefix],
            )
          : await deps.storage.execute(
              // `/x` → `x` (substr drops the leading slash of the remainder).
              "UPDATE memos SET folder = substr(folder, ?) WHERE folder LIKE ? ESCAPE '\\'",
              [path.length + 2, prefix],
            );
        moved = (exact.changes ?? 0) + (below.changes ?? 0);
        await deps.storage.execute("DELETE FROM folder_defs WHERE path = ?", [path]);
        if (parent) {
          await deps.storage.execute(
            "UPDATE folder_defs SET path = ? || substr(path, ?), updated_at = ? WHERE path LIKE ? ESCAPE '\\'",
            [parent, path.length + 1, now, prefix],
          );
          await deps.storage.execute(
            "INSERT OR IGNORE INTO folder_defs (path, created_at, updated_at) VALUES (?, ?, ?)",
            [parent, now, now],
          );
        } else {
          await deps.storage.execute(
            "UPDATE folder_defs SET path = substr(path, ?), updated_at = ? WHERE path LIKE ? ESCAPE '\\'",
            [path.length + 2, now, prefix],
          );
        }
      }
      return c.json({ ok: true, path, mode, moved, parent: mode === "parent" ? parent : "" });
    });

    // 2c.3 Tags — every tag with its note count (read+; demo-public).
    // #12: the sidebar used to build this list from the 40 notes it happened to have loaded, so
    // a tag that only existed on note 41 was invisible and its filter could not be used.
    //
    // The counts take the same scope as `GET /query` (`status`, `folder`, `actor`, `pinned`), so a
    // number in the sidebar is exactly the number of notes that pressing that tag lists. Counting
    // the whole workspace regardless of scope is what made a tag advertise notes its own filter
    // could not show (live report: "태그에 숫자는 써있는데 누르면 해당 메모 없슴" — an archived, folder
    // or actor-scoped list answered empty under a count of 23).
    app.get(`${prefix}/tags`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const statusRaw = (c.req.query("status") ?? "all").trim().toLowerCase();
      if (statusRaw !== "normal" && statusRaw !== "archived" && statusRaw !== "all") {
        return c.text(errText("invalid_status", 400).body, 400);
      }
      const countFilters: string[] = [];
      const countParams: Array<string | number> = [];
      if (statusRaw === "all") countFilters.push("status IN ('normal', 'archived')");
      else {
        countFilters.push("status = ?");
        countParams.push(statusRaw);
      }
      const countFolderRaw = c.req.query("folder");
      if (countFolderRaw !== undefined) {
        const folder = normalizeFolder(countFolderRaw);
        if (folder === null) return c.text(errText("invalid_folder", 400).body, 400);
        if (folder === "") countFilters.push("folder = ''");
        else {
          countFilters.push("(folder = ? OR folder LIKE ? ESCAPE '\\')");
          countParams.push(folder, `${escapeLike(folder)}/%`);
        }
      }
      const countActor = (c.req.query("actor") ?? "").trim();
      if (countActor) {
        if (countActor.length > 64) return c.text(errText("invalid_actor", 400).body, 400);
        countFilters.push("last_actor = ?");
        countParams.push(countActor);
      }
      const countPinned = (c.req.query("pinned") ?? "").trim().toLowerCase();
      if (countPinned === "1" || countPinned === "true") countFilters.push("pinned = 1");
      const rows = await deps.storage.query<{ tags_json: string }>(
        `SELECT tags_json FROM memos WHERE ${countFilters.join(" AND ")}`,
        countParams,
      );
      const counts = new Map<string, number>();
      for (const row of rows) {
        let parsed: unknown = [];
        try {
          parsed = JSON.parse(row.tags_json || "[]");
        } catch {
          parsed = [];
        }
        if (!Array.isArray(parsed)) continue;
        for (const tag of parsed) {
          if (typeof tag !== "string" || !tag) continue;
          counts.set(tag, (counts.get(tag) ?? 0) + 1);
        }
      }
      const items = [...counts.entries()]
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
      return respondJsonWithEtag(c, { ok: true, total: items.length, items });
    });

    // 2c.4 Activity — the recent edit/comment timeline across live notes (read+; demo-public).
    app.get(`${prefix}/activity`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const limitInfo = intParamClamped(c.req.query("limit"), 50, 1, 200);
      const limit = limitInfo.value;
      const limitClamped = limitInfo.clamped ? { limit_clamped: true } : {};
      const memoFilter = (c.req.query("memo_id") ?? "").trim();
      const actorFilter = (c.req.query("actor") ?? "").trim();
      const memoClause = memoFilter ? " AND s.memo_id = ?" : "";
      const actorClause = actorFilter ? " AND s.actor = ?" : "";
      const params = [...(memoFilter ? [memoFilter] : []), ...(actorFilter ? [actorFilter] : [])];
      const snapshots = await deps.storage.query<{
        id: string;
        memo_id: string;
        version: number;
        reason: string;
        actor: string;
        created_at: string;
        title: string;
      }>(
        `SELECT s.id, s.memo_id, s.version, s.reason, s.actor, s.created_at, m.title
           FROM memo_snapshots s JOIN memos m ON m.id = s.memo_id
          WHERE m.status != 'trashed'${memoClause}${actorClause}
          ORDER BY s.created_at DESC, s.id DESC LIMIT ?`,
        [...params, limit],
      );
      const commentClause = memoFilter ? " AND c.memo_id = ?" : "";
      const commentActorClause = actorFilter ? " AND c.author = ?" : "";
      const comments = await deps.storage.query<{
        id: string;
        memo_id: string;
        actor: string;
        created_at: string;
        title: string;
        snippet: string;
      }>(
        `SELECT c.id, c.memo_id, c.author AS actor, c.created_at, m.title, substr(c.content, 1, 140) AS snippet
           FROM comments c JOIN memos m ON m.id = c.memo_id
          WHERE m.status != 'trashed'${commentClause}${commentActorClause}
          ORDER BY c.created_at DESC, c.id DESC LIMIT ?`,
        [...params, limit],
      );
      const humans = await actorSet();
      const timeline = [
        ...snapshots.map((row) => ({
          id: row.id,
          actor: row.actor,
          actor_kind: classifyActor(row.actor, humans),
          action: row.reason,
          memo_id: row.memo_id,
          title: row.title,
          version: row.version,
          created_at: row.created_at,
        })),
        ...comments.map((row) => ({
          id: row.id,
          actor: row.actor,
          actor_kind: classifyActor(row.actor, humans),
          action: "comment",
          memo_id: row.memo_id,
          title: row.title,
          version: null,
          created_at: row.created_at,
          snippet: row.snippet,
        })),
      ]
        .sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1))
        .slice(0, limit);
      return respondJsonWithEtag(c, { ok: true, limit, total: timeline.length, ...limitClamped, items: timeline });
    });

    // 2d. Version history — read+ (public in READ_ONLY_DEMO for a live note).
    //
    // 2026-12-23: the default answer is metadata only (`fields=meta`: version, reason, actor,
    // created_at, edit_reason, content_bytes, title) instead of every snapshot's full body
    // (limit=3 used to be 181 KB, limit=50 ≈ 2 MB). `?fields=full` brings the bodies back,
    // `?version=N` reads one snapshot with its body, and `?diff=42..43` (or `since=42&to=43`,
    // either side may be `current`) diffs any two versions in one call.
    app.get(`${prefix}/pages/:id/history`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const resolved = await resolveMemoId(deps.storage, c.req.param("id"));
      const id = resolved.id;
      // Arbitrary two-version diff: `?diff=from..to` (or `since=from&to=to`).
      const diffRaw = (c.req.query("diff") ?? "").trim();
      const sinceRaw = (c.req.query("since") ?? "").trim();
      const toRaw = (c.req.query("to") ?? "").trim();
      const diffSpec = diffRaw || (sinceRaw && toRaw ? `${sinceRaw}..${toRaw}` : "");
      const row = await deps.storage.first<MemoRow>(`SELECT version, title, updated_at, last_actor${diffSpec ? ", content" : ""}
        FROM memos WHERE id = ? AND status != 'trashed'`, [id]);
      if (!row) return c.text(errText("page_not_found", 404).body, 404);
      c.header("X-Current-Version", String(row.version));
      // A public demo should not hand an anonymous visitor text that was deliberately
      // deleted from the current note: snapshot metadata stays, the old body does not.
      const presented = (c.req.header("authorization") ?? "").startsWith("Bearer ");
      // The public demo token is published in the bundle, so it is anonymous in effect: a
      // visitor holding it must not read text the owner removed. Only a real read+ identity
      // (an owner's own token) sees snapshot bodies.
      const demoVisitor = c.get("auth").agentId === "demo-visitor";
      const redact = Boolean(deps.readOnlyDemo) && (!presented || demoVisitor);
      const humans = await actorSet();
      const currentSummary = { version: row.version, title: row.title, updated_at: row.updated_at, last_actor: row.last_actor };
      const bytesOf = (text: string) => new TextEncoder().encode(text).byteLength;

      // One snapshot by version, with its body.
      const versionRaw = (c.req.query("version") ?? "").trim();
      if (versionRaw) {
        if (!/^\d+$/.test(versionRaw) || Number(versionRaw) < 1) return c.text(errText("invalid_version", 400).body, 400);
        const version = Number(versionRaw);
        const item = await deps.storage.first<Record<string, unknown>>(
          "SELECT id, version, content, reason, actor, created_at, edit_reason FROM memo_snapshots WHERE memo_id = ? AND version = ? ORDER BY created_at DESC LIMIT 1",
          [id, version],
        );
        if (!item) {
          const versions = await deps.storage.query<{ version: number }>(
            "SELECT DISTINCT version FROM memo_snapshots WHERE memo_id = ? ORDER BY version DESC LIMIT 50",
            [id],
          );
          return c.json(
            {
              ok: false,
              error: "ERR|version_not_found",
              id,
              requested_version: version,
              current_version: row.version,
              available_versions: versions.map((v) => Number(v.version)),
            },
            404,
          );
        }
        const content = String(item.content ?? "");
        const base = {
          id: item.id,
          version: item.version,
          reason: item.reason,
          actor: item.actor,
          actor_kind: classifyActor(item.actor, humans),
          created_at: item.created_at,
          edit_reason: item.edit_reason ?? null,
          title: extractTitle(content),
          content_bytes: bytesOf(content),
        };
        const itemOut = redact ? { ...base, redacted: true } : { ...base, content };
        return c.json({
          ok: true,
          id,
          version,
          current: currentSummary,
          fields: "full",
          ...(redact ? { redacted: true } : {}),
          item: itemOut,
        });
      }

      if (diffSpec) {
        const m = /^(current|head|now|\d+)\.\.(current|head|now|\d+)$/i.exec(diffSpec);
        if (!m) return c.text(errText("invalid_diff", 400).body, 400);
        const resolveSide = async (token: string): Promise<{ ok: true; version: number; content: string } | { ok: false; version: number }> => {
          const t = token.toLowerCase();
          if (t === "current" || t === "head" || t === "now") return { ok: true, version: row.version, content: row.content };
          const version = Number(token);
          if (version === row.version) return { ok: true, version, content: row.content };
          const snap = await deps.storage.first<{ content: string }>(
            "SELECT content FROM memo_snapshots WHERE memo_id = ? AND version = ? ORDER BY created_at DESC LIMIT 1",
            [id, version],
          );
          return snap ? { ok: true, version, content: String(snap.content ?? "") } : { ok: false, version };
        };
        const [fromSide, toSide] = await Promise.all([resolveSide(m[1]), resolveSide(m[2])]);
        const missing = [!fromSide.ok ? fromSide.version : null, !toSide.ok ? toSide.version : null].filter((v): v is number => v !== null);
        if (!fromSide.ok || !toSide.ok) {
          const versions = await deps.storage.query<{ version: number }>(
            "SELECT DISTINCT version FROM memo_snapshots WHERE memo_id = ? ORDER BY version DESC LIMIT 50",
            [id],
          );
          return c.json(
            {
              ok: false,
              error: "ERR|version_not_found",
              id,
              missing_versions: missing,
              current_version: row.version,
              available_versions: [...new Set([row.version, ...versions.map((v) => Number(v.version))])],
            },
            404,
          );
        }
        const diff = diffBlocks(fromSide.content, toSide.content);
        const changed = publicBlocks(diff.changed_blocks);
        if (redact) {
          // A demo visitor learns which block ids changed, never the removed text.
          return c.json({
            ok: true,
            id,
            mode: "diff",
            from_version: fromSide.version,
            to_version: toSide.version,
            changed_block_ids: changed.map((b) => b.id),
            changed_blocks: [],
            removed_block_ids: diff.removed_block_ids,
            unchanged_count: diff.unchanged_count,
            redacted: true,
            current: currentSummary,
          });
        }
        return c.json({
          ok: true,
          id,
          mode: "diff",
          from_version: fromSide.version,
          to_version: toSide.version,
          changed_blocks: changed,
          removed_block_ids: diff.removed_block_ids,
          unchanged_count: diff.unchanged_count,
          from_bytes: bytesOf(fromSide.content),
          to_bytes: bytesOf(toSide.content),
          current: currentSummary,
        });
      }

      const limit = intParam(c.req.query("limit"), 50, 1, 200);
      const fieldsRaw = (c.req.query("fields") ?? "").trim().toLowerCase();
      if (fieldsRaw && fieldsRaw !== "meta" && fieldsRaw !== "full") {
        return c.text(errText("invalid_fields", 400).body, 400);
      }
      const fields = fieldsRaw === "full" ? "full" : "meta";
      const full = fields === "full" && !redact;
      const columns = full ? "content" : "title, content_bytes, lines_added, lines_removed";
      const [countRows, items] = (await deps.storage.batch([
        { sql: "SELECT COUNT(*) AS c FROM memo_snapshots WHERE memo_id = ?", params: [id] },
        {
          sql: `SELECT id, version, ${columns}, reason, actor, created_at, edit_reason FROM memo_snapshots
                WHERE memo_id = ? ORDER BY version DESC, created_at DESC LIMIT ?`,
          params: [id, limit],
        },
      ])) as [Array<{ c: number }>, Array<Record<string, unknown>>];
      if (!full) {
        const missing = items.filter(item => item.title == null || item.content_bytes == null ||
          item.lines_added == null || item.lines_removed == null);
        if (missing.length) {
          // Only legacy snapshots need their body and the immediately following revision.
          const bodies = await deps.storage.query<{ id: string; content: string; next: string }>(
            `SELECT s.id, s.content, COALESCE(
              (SELECT content FROM memo_snapshots WHERE memo_id = s.memo_id AND version > s.version ORDER BY version LIMIT 1),
              (SELECT content FROM memos WHERE id = s.memo_id)) AS next
             FROM memo_snapshots s WHERE s.memo_id = ? AND s.id IN (SELECT value FROM json_each(?))`,
            [id, JSON.stringify(missing.map(item => item.id))]);
          const byId = new Map(missing.map(item => [item.id, item]));
          if (bodies.length) await deps.storage.batch(bodies.map(({ id, content, next }) => {
            const [title, content_bytes, lines_added, lines_removed] = snapshotMeta(content, next);
            Object.assign(byId.get(id)!, { title, content_bytes, lines_added, lines_removed });
            return {
              sql: "UPDATE memo_snapshots SET title=?, content_bytes=?, lines_added=?, lines_removed=? WHERE id=?",
              params: [title, content_bytes, lines_added, lines_removed, id],
            };
          }));
        }
      }
      const rows = items.map(item => {
        const base = {
          id: item.id,
          version: item.version,
          reason: item.reason,
          actor: item.actor,
          actor_kind: classifyActor(item.actor, humans),
          created_at: item.created_at,
          edit_reason: item.edit_reason ?? null,
        };
        if (full) return { ...base, content: item.content };
        return {
          ...base,
          change_summary: { lines_added: item.lines_added, lines_removed: item.lines_removed },
          title: item.title,
          content_bytes: item.content_bytes,
          ...(redact ? { redacted: true } : {}),
        };
      });
      return c.json({
        ok: true,
        id,
        current: currentSummary,
        total: countRows[0]?.c ?? items.length,
        limit,
        fields,
        ...(redact ? { redacted: true } : {}),
        items: rows,
      });
    });

}
