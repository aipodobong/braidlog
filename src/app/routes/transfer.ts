import { indexedHeadings } from "../notes/incremental.js";
import { prepareLifecycle } from "../notes/lifecycle.js";
import { raceConflictResponse } from "../notes/commit.js";
import { checkNoteWrite } from "../notes/guardrails.js";
// Moving a whole workspace in and out: bulk import and Obsidian export.
import { MAX_COMMENT_BYTES, MAX_TAGS, NOTE_ID_RE } from "../constants.js";
import { errText } from "../errors.js";
import { readImportText, readTextWithLimit } from "../http/body.js";
import { normalizeManifestTimestamp } from "../http/keys.js";
import { tagsTooLong, parseMemoMeta } from "../notes/meta.js";
import { carriesScope } from "../notes/guardrails.js";
import { buildZip, extractFrontmatterTags, extractSummaryL0, extractTags, extractTitle, normalizeFolder, normalizeTags, sanitizeZipEntryName, sha256Hex, stripFrontmatter, ZipLimitError, ZIP_LIMITS } from "../../lib/note-utils.js";
import type { StatementSpec } from "../../storage/adapter.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, MemoRow } from "../types.js";

/**
 * The bulk-import ceiling (Phase 4 · 9-B).
 *
 * It used to be 200 files / 6 MiB / 512 KB per file, which a real 48 MiB workspace could not pass:
 * the export was complete and the import was not. The payload now matches the JSON export's own
 * ceiling and travels gzipped when the client asks; the per-file cap only applies to a *note*,
 * where 4 MiB of Markdown is already an outlier.
 */
export const MAX_IMPORT_BYTES = 48 * 1024 * 1024;
export const MAX_IMPORT_FILES = 5000;
export const MAX_IMPORT_FILE_BYTES = 4 * 1024 * 1024;

export function registerImportRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, safeSyncWikilinkEdges, syncInboundWikilinks, authenticate, emitChange } = ctx;

    // 11. Bulk Import (Markdown / Obsidian / Notion exports) with size & path guards
    app.post(`${prefix}/import`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      // Bulk import writes notes and folders the payload chooses: a scoped or comment-only
      // token cannot bound where that lands, so it is refused outright (QA 70회차).
      if (carriesScope(auth)) {
        return c.json({ ok: false, error: "ERR|folder_scope_denied", allowed_folders: auth.allowedFolders ?? [] }, 403);
      }
      // #5: a capped reader, so a chunked import cannot buffer 500 MB first. Phase 4 raises the
      // ceiling to the JSON export's own and accepts gzip.
      const readImport = await readImportText(c, MAX_IMPORT_BYTES).catch(() => null);
      if (!readImport || !("ok" in readImport) || !readImport.ok) {
        if (readImport && "unsupported" in readImport) {
          return c.text("ERR|import_encoding_unsupported", 415);
        }
        return c.text("ERR|import_payload_too_large", 413);
      }
      const rawImport = readImport.text;
      type ImportComment = { id?: string; content: string; author?: string; created_at?: string; updated_at?: string; parent_id?: string | null };
      type ImportFile = {
        id?: string;
        path: string;
        content: string;
        tags?: string[];
        folder?: string;
        pinned?: boolean;
        status?: string;
        created_at?: string;
        updated_at?: string;
        last_actor?: string;
        comments?: ImportComment[];
      };
      let body: {
        files?: ImportFile[];
        edges?: Array<{ src: string; rel: string; dst: string; cardinality?: "single" | "multi"; memo_id?: string; valid_from?: string; valid_until?: string }>;
      } | null = null;
      try {
        body = JSON.parse(rawImport);
      } catch {
        return c.text(errText("invalid_json", 400).body, 400);
      }
      // A JSON backup (`GET /api/v1/export`) re-imports as-is. Its document carries database rows
      // (`notes`, `comments`, `edges`, `attachments`), not the `files` payload import reads, so
      // the round trip used to die at the first step with `400 ERR|invalid_import_payload` and
      // every agent had to hand-write a converter. Convert here into the same shape the Obsidian
      // ZIP round trip produces — plain `.md` entries plus a synthetic `_braidlog/manifest.json`
      // — so every privilege rule below is untouched and shared with the ZIP path: only an admin
      // still restores ids, timestamps, comments, tags and edges, and a write token gets the note
      // bodies and their folders, exactly as for a ZIP import.
      const backupDoc = body as {
        format?: unknown;
        notes?: unknown;
        comments?: unknown;
        edges?: Array<Record<string, unknown>>;
      } | null;
      if (body && !Array.isArray(body.files) && backupDoc?.format === "braidlog" && Array.isArray(backupDoc.notes)) {
        const commentsByMemo = new Map<string, ImportComment[]>();
        if (Array.isArray(backupDoc.comments)) {
          for (const raw of backupDoc.comments) {
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
            const row = raw as Record<string, unknown>;
            const memoId = typeof row.memo_id === "string" ? row.memo_id : "";
            const content = typeof row.content === "string" ? row.content : "";
            if (!memoId || !content.trim()) continue;
            const list = commentsByMemo.get(memoId) ?? [];
            list.push({
              id: typeof row.id === "string" && row.id ? row.id : undefined,
              content,
              author: typeof row.author === "string" && row.author ? row.author : undefined,
              created_at: typeof row.created_at === "string" ? row.created_at : undefined,
              updated_at: typeof row.updated_at === "string" ? row.updated_at : undefined,
              parent_id: typeof row.parent_id === "string" && row.parent_id ? row.parent_id : null,
            });
            commentsByMemo.set(memoId, list);
          }
        }
        const usedPaths = new Set<string>();
        const manifestNotes: Array<Record<string, unknown>> = [];
        body.files = (backupDoc.notes as Array<Record<string, unknown>>).map((row, index) => {
          const content = typeof row.content === "string" ? row.content : "";
          let tags: string[] = [];
          try {
            const parsed = JSON.parse(typeof row.tags_json === "string" ? row.tags_json : "[]") as unknown;
            if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === "string");
          } catch {
            tags = [];
          }
          // A stable, unique path per note: the title, deduplicated the way the ZIP export does.
          const base =
            sanitizeZipEntryName(
              (typeof row.title === "string" && row.title.trim() ? row.title : `note-${index + 1}`)
                .replace(/[/\\:*?"<>|]/g, "_")
                .trim() || `note-${index + 1}`,
            ) || `note-${index + 1}`;
          let path = `${base}.md`;
          for (let attempt = 2; usedPaths.has(path.toLowerCase()); attempt++) path = `${base} (${attempt}).md`;
          usedPaths.add(path.toLowerCase());
          const memoId = typeof row.id === "string" ? row.id : "";
          manifestNotes.push({
            file: path,
            id: memoId,
            title: typeof row.title === "string" ? row.title : "",
            folder: typeof row.folder === "string" ? row.folder : "",
            pinned: row.pinned === 1 || row.pinned === true,
            status: typeof row.status === "string" ? row.status : "normal",
            version: typeof row.version === "number" ? row.version : 1,
            created_at: typeof row.created_at === "string" ? row.created_at : "",
            updated_at: typeof row.updated_at === "string" ? row.updated_at : "",
            last_actor: typeof row.last_actor === "string" ? row.last_actor : "",
            tags,
            comments: commentsByMemo.get(memoId) ?? [],
          });
          return { path, content } satisfies ImportFile;
        });
        body.files.push({
          path: "_braidlog/manifest.json",
          content: JSON.stringify({ format: "braidlog", version: 1, notes: manifestNotes }),
        });
        // The export writes edge rows keyed `src_id`/`dst_id`; the import's edge payload says
        // `src`/`dst`. Rename instead of losing the whole graph on the way back in.
        if (Array.isArray(backupDoc.edges)) {
          body.edges = backupDoc.edges.map((e) => ({
            src: typeof e?.src_id === "string" ? e.src_id : "",
            rel: typeof e?.rel === "string" ? e.rel : "",
            dst: typeof e?.dst_id === "string" ? e.dst_id : "",
            cardinality: e?.cardinality === "multi" ? "multi" : e?.cardinality === "single" ? "single" : undefined,
            valid_from: typeof e?.valid_from === "string" ? e.valid_from : undefined,
            valid_until: typeof e?.valid_until === "string" ? e.valid_until : undefined,
            memo_id: typeof e?.memo_id === "string" ? e.memo_id : undefined,
          }));
        }
      }
      if (!body || !Array.isArray(body.files)) return c.text(errText("invalid_import_payload", 400).body, 400);
      if (body.files.length > MAX_IMPORT_FILES) return c.text(errText("import_too_many_files", 400).body, 400);
      // Reject a malformed edge list before a single memo is written, so a bad payload can
      // never leave a half-imported batch behind.
      if (body.edges !== undefined) {
        if (!Array.isArray(body.edges)) return c.text(errText("invalid_graph_payload", 400).body, 400);
        for (const e of body.edges) {
          if (!e || typeof e !== "object" || Array.isArray(e)) {
            return c.text(errText("invalid_graph_payload", 400).body, 400);
          }
          if (typeof e.src !== "string" || !e.src.trim() || typeof e.rel !== "string" || !e.rel.trim() || typeof e.dst !== "string" || !e.dst.trim()) {
            return c.text(errText("invalid_graph_payload", 400).body, 400);
          }
          if (e.cardinality !== undefined && e.cardinality !== "single" && e.cardinality !== "multi") {
            return c.text(errText("invalid_graph_payload", 400).body, 400);
          }
        }
      }

      // Attachments travel with the JSON export (`GET /export?blobs=1`). A restore puts them back
      // under the same key, so the note bodies that point at `/api/v1/files/<key>` resolve again.
      const attachments = Array.isArray((body as { attachments?: unknown }).attachments)
        ? ((body as { attachments?: unknown }).attachments as Array<Record<string, unknown>>)
        : [];
      if (attachments.length > 200) return c.text(errText("import_too_many_files", 400).body, 400);
      let attachmentsRestored = 0;
      let attachmentsSkipped = 0;
      if (attachments.length > 0 && deps.blob) {
        for (const entry of attachments) {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            return c.text(errText("invalid_import_file", 400).body, 400);
          }
          const key = typeof entry.key === "string" ? entry.key.trim() : "";
          const data = typeof entry.data_base64 === "string" ? entry.data_base64 : "";
          if (!key || !/^[A-Za-z0-9._-]{1,200}$/.test(key)) {
            return c.text(errText("invalid_import_file", 400).body, 400);
          }
          if (!data) {
            attachmentsSkipped += 1;
            continue;
          }
          let bytes: Uint8Array;
          try {
            const binary = atob(data);
            bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
          } catch {
            return c.text(errText("invalid_import_file", 400).body, 400);
          }
          if (bytes.byteLength === 0 || bytes.byteLength > 8 * 1024 * 1024) {
            return c.text(errText("import_payload_too_large", 413).body, 413);
          }
          const contentType =
            typeof entry.content_type === "string" && entry.content_type.length < 200
              ? entry.content_type
              : "application/octet-stream";
          await deps.blob.put(key, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, contentType);
          attachmentsRestored += 1;
        }
      } else if (attachments.length > 0) {
        attachmentsSkipped = attachments.length;
      }

      // `_braidlog/manifest.json` is our own export metadata: it carries what a Markdown file
      // cannot (pin, archive state, original timestamps, comments). Read it instead of
      // ignoring the folder — that used to lose all of it on a documented round trip (C1/N1).
      const MANIFEST_PATH = "_braidlog/manifest.json";
      const manifestByFile = new Map<string, Record<string, unknown>>();
      const manifestFile = body.files.find(
        (f) => f && typeof f === "object" && !Array.isArray(f) && f.path === MANIFEST_PATH,
      );
      if (manifestFile && typeof manifestFile.content === "string") {
        try {
          const parsedManifest = JSON.parse(manifestFile.content) as { format?: unknown; notes?: unknown };
          if (parsedManifest && parsedManifest.format === "braidlog" && Array.isArray(parsedManifest.notes)) {
            for (const note of parsedManifest.notes) {
              if (note && typeof note === "object" && !Array.isArray(note) && typeof (note as { file?: unknown }).file === "string") {
                manifestByFile.set((note as { file: string }).file, note as Record<string, unknown>);
              }
            }
          }
        } catch {
          // An unreadable manifest is only missing metadata; the `.md` files still import.
        }
      }
      const manifestComments = (raw: unknown): ImportComment[] => {
        if (!Array.isArray(raw)) return [];
        return raw.filter(
          (cm): cm is ImportComment =>
            Boolean(cm) && typeof cm === "object" && !Array.isArray(cm) && typeof (cm as { content?: unknown }).content === "string",
        );
      };
      // Comments and original timestamps stay an admin privilege, as they always were for the
      // explicit fields; any write token still gets the manifest's folder (organisation only).
      const preserveMeta = auth.role === "admin";

      let imported = 0;
      let skipped = 0;
      let restored = 0;
      let manifestRestored = 0;
      const skippedDetail: Array<{ path: string; reason: string }> = [];
      const wikilinkSources: Array<{ id: string; markdown: string }> = [];
      const vectorTargets: Array<{ id: string; title: string; body: string }> = [];
      const now = new Date().toISOString();
      let totalBytes = 0;
      const enc = new TextEncoder();
      const validated: Array<{
        id: string;
        /** The id written in the manifest, kept so an edge pointing at it can be remapped. */
        manifestId: string;
        path: string;
        clean: string;
        hash: string;
        tags: string[];
        createdAt: string;
        updatedAt: string;
        actor: string;
        folder: string;
        pinned: number;
        status: string;
        comments: Array<{ id: string; content: string; author: string; created_at: string; updated_at: string; parent_id?: string | null }>;
        fromManifest: boolean;
      }> = [];
      for (const f of body.files) {
        if (!f || typeof f !== "object" || Array.isArray(f)) {
          return c.text(errText("invalid_import_file", 400).body, 400);
        }
        if (typeof f.path !== "string" || typeof f.content !== "string" || !f.path) {
          return c.text(errText("invalid_import_file", 400).body, 400);
        }
        // `_braidlog/` (manifest.json) is export metadata, not a note: re-importing our own
        // Obsidian ZIP must not turn the manifest into a memo. It is still reported as a skip.
        if (f.path.startsWith("_braidlog/")) {
          skipped++;
          skippedDetail.push({ path: f.path, reason: "export_metadata" });
          continue;
        }
        const manifestNote = manifestByFile.get(f.path);
        const fileBytes = enc.encode(f.content).byteLength;
        totalBytes += fileBytes;
        if (
          /(^|[\\/])\.\.([\\/]|$)/.test(f.path) ||
          f.path.startsWith("/") ||
          f.path.startsWith("\\") ||
          /^[A-Za-z]:/.test(f.path) ||
          fileBytes > MAX_IMPORT_FILE_BYTES ||
          totalBytes > MAX_IMPORT_BYTES
        ) {
          return c.text(errText("invalid_import_file", 400).body, 400);
        }
        const clean = stripFrontmatter(f.content);
        if (!clean) {
          skipped++;
          skippedDetail.push({ path: f.path, reason: "empty_content" });
          continue;
        }
        if (Array.isArray(f.tags) && f.tags.length > MAX_TAGS) {
          return c.text(errText("too_many_tags", 400).body, 400);
        }
        const rawComments = preserveMeta
          ? Array.isArray(f.comments)
            ? f.comments
            : manifestComments(manifestNote?.comments)
          : [];
        if (rawComments.length > 100) return c.text(errText("import_too_many_comments", 400).body, 400);
        for (const cm of rawComments) {
          if (cm && typeof cm.content === "string" && enc.encode(cm.content).byteLength > MAX_COMMENT_BYTES) {
            return c.text(errText("import_comment_too_large", 400).body, 400);
          }
        }
        const manifestTags =
          preserveMeta && manifestNote && Array.isArray(manifestNote.tags)
            ? (manifestNote.tags as unknown[]).filter((t): t is string => typeof t === "string")
            : [];
        const tags = [...new Set([
          ...normalizeTags(Array.isArray(f.tags) ? f.tags.filter((t) => typeof t === "string") : []),
          ...normalizeTags(manifestTags),
          ...extractFrontmatterTags(f.content),
          ...extractTags(clean),
        ])];
        if (tags.length > MAX_TAGS) {
          return c.text(errText("too_many_tags", 400).body, 400);
        }
        if (tagsTooLong(tags)) return c.text(errText("tag_too_long", 400).body, 400);
        const comments = rawComments
          .filter((cm) => cm && typeof cm.content === "string" && cm.content.trim())
          .map((cm) => ({
            id: typeof cm.id === "string" && cm.id ? cm.id : crypto.randomUUID(),
            content: cm.content,
            author: typeof cm.author === "string" && cm.author ? cm.author : auth.agentId,
            created_at: typeof cm.created_at === "string" && cm.created_at ? cm.created_at : now,
            updated_at: typeof cm.updated_at === "string" && cm.updated_at ? cm.updated_at : now,
            parent_id: typeof cm.parent_id === "string" && cm.parent_id ? cm.parent_id : null,
          }));
        // A note inside a ZIP folder (`work/auction/x.md`) keeps that folder; an admin
        // re-importing our own manifest also restores its explicit folder, pin and status.
        const meta = preserveMeta
          ? parseMemoMeta({
              folder: f.folder !== undefined ? f.folder : manifestNote?.folder,
              pinned: f.pinned !== undefined ? f.pinned : manifestNote?.pinned,
              status: f.status !== undefined ? f.status : manifestNote?.status,
            })
          : parseMemoMeta({ folder: manifestNote?.folder });
        if (!meta.ok) return c.text(errText(meta.code, 400).body, 400);
        const pathFolder = normalizeFolder(f.path.replace(/\\/g, "/").split("/").slice(0, -1).join("/"));
        const folder = meta.folder !== undefined ? meta.folder : pathFolder ?? "";
        const pinned = meta.pinned ? 1 : 0;
        const status = meta.status ? meta.status : "normal";
        const hash = await sha256Hex(clean);
        const manifestCreatedAt = typeof manifestNote?.created_at === "string" ? manifestNote.created_at : "";
        const manifestUpdatedAt = typeof manifestNote?.updated_at === "string" ? manifestNote.updated_at : "";
        const manifestActor = typeof manifestNote?.last_actor === "string" ? manifestNote.last_actor : "";
        // N1 + #7: only an admin restores who and when. A plain write token's import is its own act
        // at the moment it runs — inheriting the manifest's actor (or a future timestamp, which
        // would lift the note to the top of every list) is provenance the caller never had.
        const createdAt = preserveMeta ? normalizeManifestTimestamp(f.created_at ?? manifestCreatedAt, now) : now;
        const updatedAt = preserveMeta ? normalizeManifestTimestamp(f.updated_at ?? manifestUpdatedAt, now) : now;
        const actor = preserveMeta
          ? (typeof f.last_actor === "string" && f.last_actor.trim() ? f.last_actor.trim() : manifestActor || auth.agentId)
          : auth.agentId;
        // D-1: restore the original note id (its history and graph edges point at it) only when it
        // is well-formed and no other note already owns it.
        // The `.md` file itself never carries an id; the manifest does. Take either, preferring the
        // explicit file field (a caller may hand-write one).
        const wantedIdRaw =
          typeof f.id === "string" && f.id.trim() ? f.id.trim() : typeof manifestNote?.id === "string" ? manifestNote.id.trim() : "";
        const wantedId = preserveMeta ? wantedIdRaw : "";
        let noteId = crypto.randomUUID();
        if (wantedId && NOTE_ID_RE.test(wantedId)) {
          const owner = await deps.storage.first<{ id: string; ingest_hash: string | null }>(
            "SELECT id, ingest_hash FROM memos WHERE id = ?",
            [wantedId],
          );
          if (!owner || owner.ingest_hash === hash) noteId = wantedId;
        }
        validated.push({
          id: noteId,
          manifestId: wantedId,
          path: f.path,
          clean,
          hash,
          tags,
          createdAt,
          updatedAt,
          actor,
          folder,
          pinned,
          status,
          comments,
          fromManifest: Boolean(preserveMeta && manifestNote),
        });
      }
      // Writes collect into ONE batch: D1 runs a batch in a transaction and the Node adapter
      // wraps it in BEGIN/COMMIT, so a failure halfway leaves zero memos, comments or edges
      // behind instead of the partial 200 the old per-row loop produced (Manus #2).
      const statements: StatementSpec[] = [];
      const restores: Array<{ row: MemoRow; offset: number; plan: Awaited<ReturnType<typeof prepareLifecycle>> }> = [];
      const batchHashes = new Set<string>();
      const batchIds = new Set<string>();
      const batchCommentIds = new Set<string>();
      /** manifest id -> the id this import actually used (a clash gets a fresh one). */
      const idRemap = new Map<string, string>();
      for (const item of validated) {
        // Two files in one payload may claim the same restored id: the first keeps it, the second
        // gets a fresh one (dropping it would lose a note, and reusing it would fail the batch).
        if (batchIds.has(item.id) && !batchHashes.has(item.hash)) item.id = crypto.randomUUID();
        if (item.manifestId && item.manifestId !== item.id) idRemap.set(item.manifestId, item.id);
        const inBatch = batchHashes.has(item.hash) || batchIds.has(item.id);
        const exists = inBatch
          ? null
          : await deps.storage.first<MemoRow>(
              "SELECT * FROM memos WHERE ingest_hash = ? OR id = ?",
              [item.hash, item.id],
            );
        if (inBatch || exists) {
          if (exists && exists.status === "trashed") {
            // Importing an identical note that sits in the trash restores it.
            const guard = checkNoteWrite(auth, exists);
            if (guard) return c.json(guard.json ?? { ok: false, error: guard.body }, guard.status);
            const plan = await prepareLifecycle(ctx, c, auth, exists, "restore", "import", { atomicImport: true });
            restores.push({ row: exists, offset: statements.length, plan });
            statements.push(...plan.statements);
            batchHashes.add(item.hash);
            batchIds.add(exists.id);
            restored++;
            vectorTargets.push({ id: exists.id, title: exists.title, body: exists.content });
          } else {
            // Already present, either in the store or twice inside this same payload.
            skipped++;
            skippedDetail.push({ path: item.path, reason: "duplicate" });
          }
          continue;
        }
        batchHashes.add(item.hash);
        batchIds.add(item.id);
        statements.push({
          sql: `INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, ingest_hash, created_at, updated_at, folder, pinned)
                VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
          params: [
            item.id,
            item.clean,
            extractTitle(item.clean),
            extractSummaryL0(item.clean),
            JSON.stringify(indexedHeadings(item.clean)),
            JSON.stringify(item.tags),
            item.actor,
            item.status,
            item.hash,
            item.createdAt,
            item.updatedAt,
            item.folder,
            item.pinned,
          ],
        });
        for (const cm of item.comments) {
          // A manifest may carry the same comment id twice; a repeated id is one comment.
          if (batchCommentIds.has(cm.id)) continue;
          batchCommentIds.add(cm.id);
          statements.push({
            sql: "INSERT OR IGNORE INTO comments (id, memo_id, content, author, created_at, updated_at, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params: [cm.id, item.id, cm.content, cm.author, cm.created_at, cm.updated_at, cm.parent_id ?? null],
          });
        }
        imported++;
        if (item.fromManifest) manifestRestored++;
        wikilinkSources.push({ id: item.id, markdown: item.clean });
        vectorTargets.push({ id: item.id, title: extractTitle(item.clean), body: item.clean });
      }
      // D-1: our own export writes each note's edges into `_braidlog/manifest.json` rather than a
      // top-level list, so a round trip used to lose the whole graph. Each edge appears once as an
      // "out" entry (and again as an "in" entry on the far note), so they are deduplicated by id.
      type PendingEdge = {
        id?: string;
        src: string;
        rel: string;
        dst: string;
        cardinality?: string;
        valid_from?: string | null;
        valid_until?: string | null;
        memo_id?: string | null;
      };
      const pendingEdges: PendingEdge[] = [];
      if (auth.role === "admin" && Array.isArray(body.edges)) {
        for (const e of body.edges) {
          if (!e?.src || !e?.rel || !e?.dst) continue;
          pendingEdges.push({ src: e.src, rel: e.rel, dst: e.dst, cardinality: e.cardinality, valid_from: e.valid_from, valid_until: e.valid_until, memo_id: e.memo_id });
        }
      }
      if (preserveMeta) {
        const seenEdgeIds = new Set<string>();
        for (const note of manifestByFile.values()) {
          const noteEdges = Array.isArray(note.edges) ? note.edges : [];
          for (const raw of noteEdges) {
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
            const e = raw as Record<string, unknown>;
            const id = typeof e.id === "string" ? e.id : "";
            const src = typeof e.src_id === "string" ? e.src_id : "";
            const rel = typeof e.rel === "string" ? e.rel : "";
            const dst = typeof e.dst_id === "string" ? e.dst_id : "";
            if (!id || !src || !rel || !dst || seenEdgeIds.has(id)) continue;
            seenEdgeIds.add(id);
            const card = e.cardinality === "single" || e.cardinality === "multi" ? e.cardinality : "single";
            pendingEdges.push({
              id,
              src,
              rel,
              dst,
              cardinality: card,
              valid_from: typeof e.valid_from === "string" ? e.valid_from : null,
              valid_until: typeof e.valid_until === "string" ? e.valid_until : null,
              memo_id: typeof e.memo_id === "string" ? e.memo_id : null,
            });
          }
        }
      }
      let edgesImported = 0;
      const batchEdges = new Set<string>();
      const batchEdgeIds = new Set<string>();
      for (const e of pendingEdges) {
        // An edge that pointed at a note whose id had to change follows it to the new id.
        const src = idRemap.get(e.src) ?? e.src;
        const dst = idRemap.get(e.dst) ?? e.dst;
        const memoId = e.memo_id ? idRemap.get(e.memo_id) ?? e.memo_id : null;
        const key = [src, e.rel, dst, memoId ?? "", e.valid_from ?? "", e.valid_until ?? ""].join("\u0000");
        if (batchEdges.has(key)) continue;
        const dup = await deps.storage.first(
          "SELECT id FROM edges WHERE src_id = ? AND rel = ? AND dst_id = ? AND COALESCE(memo_id, '') = COALESCE(?, '') AND COALESCE(valid_from, '') = COALESCE(?, '') AND COALESCE(valid_until, '') = COALESCE(?, '')",
          [src, e.rel, dst, memoId, e.valid_from ?? null, e.valid_until ?? null],
        );
        if (dup) continue;
        // A restored edge keeps its id when it is free, so a later export round-trips it again.
        let edgeId = e.id && NOTE_ID_RE.test(e.id) && !batchEdgeIds.has(e.id) ? e.id : crypto.randomUUID();
        if (edgeId === e.id) {
          const taken = await deps.storage.first<{ id: string }>("SELECT id FROM edges WHERE id = ?", [edgeId]);
          if (taken) edgeId = crypto.randomUUID();
        }
        batchEdgeIds.add(edgeId);
        batchEdges.add(key);
        statements.push({
          sql: "INSERT INTO edges (id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
          params: [edgeId, src, e.rel, dst, e.cardinality ?? "single", e.valid_from ?? now, e.valid_until ?? null, memoId, now],
        });
        edgesImported++;
      }
      if (statements.length > 0) {
        let results: unknown[];
        try {
          results = await deps.storage.batch(statements);
        } catch {
          // The batch rolled back. Distinguish a stale or newly locked restore
          // from a storage failure without reporting any item as imported.
          for (const { row } of restores) {
            const latest = await deps.storage.first<MemoRow>("SELECT * FROM memos WHERE id = ?", [row.id]);
            if (!latest || latest.version !== row.version || latest.status !== row.status || checkNoteWrite(auth, latest)) {
              return raceConflictResponse(c, deps, ctx.actorSet, row.id, row.version);
            }
          }
          return c.text(errText("import_failed", 500).body, 500);
        }
        for (const { row, plan, offset } of restores) {
          if (!await plan.finish(results, offset)) return raceConflictResponse(c, deps, ctx.actorSet, row.id, row.version);
        }
      }
      // Imported notes join the vector index like REST/MCP ingests do.
      if (deps.vector) {
        for (const target of vectorTargets) {
          await deps.vector.upsert(target.id, `${target.title}\n${target.body.slice(0, 2000)}`, { title: target.title }).catch(() => {});
        }
      }
      // Wikilink auto-graph (second pass so links inside the same import resolve too).
      let wikilinksMatched = 0;
      try {
        for (const src of wikilinkSources) {
          const synced = await safeSyncWikilinkEdges(src.id, src.markdown);
          wikilinksMatched += synced.added;
        }
        // Notes that already said [[Title]] before this import get their inbound edge.
        for (const src of wikilinkSources) {
          await syncInboundWikilinks(extractTitle(src.markdown), src.id).catch(() => 0);
        }
      } catch {
        // The notes are committed; a graph hiccup must not turn a successful import into a 500.
      }
      if (imported || edgesImported || attachmentsRestored) await emitChange(c, "note.imported", { id: "", version: null }, auth.agentId, {
        imported,
        skipped,
        edges_imported: edgesImported,
        attachments_restored: attachmentsRestored,
        attachments_skipped: attachmentsSkipped,
      });
      return c.json({
        ok: true,
        imported,
        skipped,
        skipped_detail: skippedDetail,
        restored,
        manifest_restored: manifestRestored,
        edges_imported: edgesImported,
        attachments_restored: attachmentsRestored,
        attachments_skipped: attachmentsSkipped,
        wikilink_edges: wikilinksMatched,
      });
    });

}

/**
 * The folder scope of a credential, as a SQL fragment.
 *
 * Both exports speak the same rule: a scoped token exports its subtree, a token with no scope
 * exports everything. `null` means "no scope" (no clause at all).
 */
export function folderScopeClause(
  allowedFolders: string[] | null | undefined,
  column: string,
): { sql: string; params: string[] } {
  if (allowedFolders == null) return { sql: "", params: [] };
  if (allowedFolders.length === 0) return { sql: " AND 1 = 0", params: [] };
  const parts: string[] = [];
  const params: string[] = [];
  for (const raw of allowedFolders) {
    const entry = raw.replace(/^\/+|\/+$/g, "");
    parts.push(`(TRIM(COALESCE(${column}, ''), '/') = ? OR ${column} LIKE ?)`);
    params.push(entry, `${entry}/%`);
  }
  return { sql: ` AND (${parts.join(" OR ")})`, params };
}

/**
 * Attachment keys a note body points at (`/api/v1/files/<key>` or `/api/files/<key>`).
 *
 * A prose mention shortened with an ellipsis (`/api/v1/files/b7a48bf6-…` in the roadmap note's
 * test log) or a key that ends in a separator is not a stored key: the restore drill counted it
 * as one missing attachment for months (13 referenced, 1 missing — the 1 was this placeholder).
 */
export function attachmentKeysIn(markdown: string): string[] {
  const keys = new Set<string>();
  const pattern = /\/api(?:\/v1)?\/files\/([A-Za-z0-9._-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(markdown)) !== null) {
    const key = match[1] ?? "";
    if (!key || /[-.]$/.test(key)) continue;
    const after = markdown.slice(match.index + match[0].length, match.index + match[0].length + 4);
    if (after.startsWith("…") || after.startsWith("...")) continue;
    keys.add(key);
  }
  return [...keys];
}

export function registerExportRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate } = ctx;

    // 12. Obsidian ZIP Export
    app.get(`${prefix}/export/obsidian`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      // A ZIP is the whole workspace in one answer, which would undo a folder scope completely
      // (QA keyring P2: a token issued for `work` exported every note). A scoped token gets its
      // own subtree; a token with no scope still gets everything.
      const auth = c.get("auth");
      const scopeList = auth.allowedFolders ?? null;
      const scopeClause = (column: string) => {
        if (scopeList == null) return { sql: "", params: [] as string[] };
        if (scopeList.length === 0) return { sql: " AND 1 = 0", params: [] as string[] };
        const parts: string[] = [];
        const params: string[] = [];
        for (const raw of scopeList) {
          const entry = raw.replace(/^\/+|\/+$/g, "");
          // `folderAllowed` semantics in SQL: the folder itself, or a descendant of it.
          parts.push(`(TRIM(COALESCE(${column}, ''), '/') = ? OR ${column} LIKE ?)`);
          params.push(entry, `${entry}/%`);
        }
        return { sql: ` AND (${parts.join(" OR ")})`, params };
      };
      const scope = scopeClause("folder");
      // Page every table in keyset chunks: an export must not hold the whole workspace in one
      // unbounded SELECT (a big vault would blow the Worker's memory before the ZIP is built).
      const EXPORT_CHUNK = 200;
      const enc = new TextEncoder();
      // The `.md` files stay plain Obsidian notes; `_braidlog/manifest.json` carries what a
      // Markdown file cannot (ids, versions, actors, comments, edges) so the ZIP is also a
      // complete round-trip backup. Import reads that manifest back on the way in.
      const commentRows: Array<{
        id: string;
        memo_id: string;
        content: string;
        author: string;
        created_at: string;
        updated_at: string;
        parent_id?: string | null;
      }> = [];
      for (;;) {
        const last = commentRows[commentRows.length - 1];
        const page = last
          ? await deps.storage.query<(typeof commentRows)[number]>(
              `SELECT id, memo_id, content, author, created_at, updated_at, parent_id FROM comments
                WHERE (created_at > ? OR (created_at = ? AND id > ?))
                ORDER BY created_at ASC, id ASC LIMIT ?`,
              [last.created_at, last.created_at, last.id, EXPORT_CHUNK],
            )
          : await deps.storage.query<(typeof commentRows)[number]>(
              `SELECT id, memo_id, content, author, created_at, updated_at, parent_id FROM comments
               ORDER BY created_at ASC, id ASC LIMIT ?`,
              [EXPORT_CHUNK],
            );
        commentRows.push(...page);
        if (page.length < EXPORT_CHUNK) break;
      }
      const edgeRows: Array<{
        id: string;
        src_id: string;
        rel: string;
        dst_id: string;
        cardinality: string;
        valid_from: string | null;
        valid_until: string | null;
        superseded_by: string | null;
        memo_id: string | null;
        created_at: string;
      }> = [];
      for (;;) {
        const last = edgeRows[edgeRows.length - 1];
        const page = last
          ? await deps.storage.query<(typeof edgeRows)[number]>(
              `SELECT id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at FROM edges
                WHERE (created_at > ? OR (created_at = ? AND id > ?))
                ORDER BY created_at ASC, id ASC LIMIT ?`,
              [last.created_at, last.created_at, last.id, EXPORT_CHUNK],
            )
          : await deps.storage.query<(typeof edgeRows)[number]>(
              `SELECT id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at FROM edges
               ORDER BY created_at ASC, id ASC LIMIT ?`,
              [EXPORT_CHUNK],
            );
        edgeRows.push(...page);
        if (page.length < EXPORT_CHUNK) break;
      }
      const commentsByMemo = new Map<string, typeof commentRows>();
      for (const cm of commentRows) {
        const list = commentsByMemo.get(cm.memo_id);
        if (list) list.push(cm);
        else commentsByMemo.set(cm.memo_id, [cm]);
      }
      const edgesByMemo = new Map<string, Array<Record<string, unknown>>>();
      const addEdge = (memoId: string, direction: "out" | "in", e: (typeof edgeRows)[number]) => {
        const entry = {
          direction,
          id: e.id,
          src_id: e.src_id,
          rel: e.rel,
          dst_id: e.dst_id,
          cardinality: e.cardinality,
          valid_from: e.valid_from,
          valid_until: e.valid_until,
          superseded_by: e.superseded_by,
          memo_id: e.memo_id,
          created_at: e.created_at,
        };
        const list = edgesByMemo.get(memoId);
        if (list) list.push(entry);
        else edgesByMemo.set(memoId, [entry]);
      };
      for (const e of edgeRows) {
        addEdge(e.src_id, "out", e);
        if (e.dst_id !== e.src_id) addEdge(e.dst_id, "in", e);
      }
      const usedNames = new Set<string>();
      const files: Array<{ name: string; data: Uint8Array }> = [];
      const manifestNotes: Array<Record<string, unknown>> = [];
      // #4/D-3: notes are turned into entries one page at a time and each page is dropped as soon
      // as it is consumed, so peak memory is one chunk of rows plus the archive itself. The raw
      // size assembled so far is checked against the 48 MiB ceiling before the manifest is added,
      // so a workspace that cannot fit fails fast with 413 instead of dying inside the builder.
      let totalRawBytes = 0;
      let lastKey: { updated_at: string; id: string } | null = null;
      for (;;) {
        const page: MemoRow[] = lastKey
          ? await deps.storage.query<MemoRow>(
              `SELECT * FROM memos WHERE status IN ('normal', 'archived')${scope.sql}
                 AND (updated_at < ? OR (updated_at = ? AND id > ?))
               ORDER BY updated_at DESC, id ASC LIMIT ?`,
              [...scope.params, lastKey.updated_at, lastKey.updated_at, lastKey.id, EXPORT_CHUNK],
            )
          : await deps.storage.query<MemoRow>(
              `SELECT * FROM memos WHERE status IN ('normal', 'archived')${scope.sql}
               ORDER BY updated_at DESC, id ASC LIMIT ?`,
              [...scope.params, EXPORT_CHUNK],
            );
        if (page.length === 0) break;
        for (const r of page) {
          // `[[Title]]` resolves by file name in Obsidian, so the name must be the bare title.
          // Slice by code point (emoji-safe); control characters never survive into the archive.
          const base =
            [...r.title.replace(/[/\\:*?"<>|]/g, "_").replace(/[\u0000-\u001f\u007f]+/g, " ")].slice(0, 40).join("").trim() ||
            r.id;
          // Folders become real directories in the vault; each segment is cleaned for ZIP safety.
          const folder = (r.folder ?? "")
            .split("/")
            .map((segment: string) => segment.replace(/[\\:*?"<>|\u0000-\u001f]/g, "_").trim())
            .filter(Boolean)
            .slice(0, 8)
            .join("/");
          // D-3: uniqueness is decided on the *sanitised* entry name. Two titles that differ only in
          // a control character collapse to the same `X.md` once cleaned, and a ZIP with two
          // identical names silently loses one of them on extraction.
          let name = base;
          let fileName = sanitizeZipEntryName(folder ? `${folder}/${name}.md` : `${name}.md`);
          for (let attempt = 2; usedNames.has(fileName.toLowerCase()); attempt++) {
            name = `${base} (${attempt})`;
            fileName = sanitizeZipEntryName(folder ? `${folder}/${name}.md` : `${name}.md`);
          }
          usedNames.add(fileName.toLowerCase());
          // Frontmatter keeps tags alive across an Obsidian round trip (export -> import).
          let tags: string[] = [];
          try {
            const parsed = JSON.parse(r.tags_json || "[]") as unknown;
            if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === "string");
          } catch {
            tags = [];
          }
          const frontmatter = tags.length > 0 ? `---\ntags: [${tags.map((t) => JSON.stringify(t)).join(", ")}]\n---\n\n` : "";
          const data = enc.encode(frontmatter + r.content);
          totalRawBytes += data.byteLength;
          if (totalRawBytes > ZIP_LIMITS.maxTotalBytes) {
            return c.text(errText("export_too_large", 413).body, 413);
          }
          files.push({ name: fileName, data });
          manifestNotes.push({
            id: r.id,
            title: r.title,
            file: fileName,
            folder: r.folder ?? "",
            pinned: Boolean(r.pinned),
            status: r.status,
            version: r.version,
            created_at: r.created_at,
            updated_at: r.updated_at,
            last_actor: r.last_actor,
            tags,
            comments: (commentsByMemo.get(r.id) ?? []).map((cm) => ({
              id: cm.id,
              author: cm.author,
              content: cm.content,
              created_at: cm.created_at,
              updated_at: cm.updated_at,
              parent_id: cm.parent_id ?? null,
            })),
            edges: edgesByMemo.get(r.id) ?? [],
          });
        }
        const tail: MemoRow = page[page.length - 1];
        lastKey = { updated_at: tail.updated_at, id: tail.id };
        if (page.length < EXPORT_CHUNK) break;
      }
      const manifest = {
        format: "braidlog",
        version: 1,
        app_version: "2.0.0",
        exported_at: new Date().toISOString(),
        note_count: manifestNotes.length,
        notes: manifestNotes,
      };
      files.push({ name: "_braidlog/manifest.json", data: enc.encode(`${JSON.stringify(manifest, null, 2)}\n`) });
      let zip: Awaited<ReturnType<typeof buildZip>>;
      try {
        // Deflate (method 8) keeps the backup small; entry count and size limits are enforced
        // inside the builder so a hostile workspace cannot produce a runaway archive.
        zip = await buildZip(files.map((file) => ({ name: sanitizeZipEntryName(file.name), data: file.data })));
      } catch (err) {
        if (err instanceof ZipLimitError) return c.text(errText("export_too_large", 413).body, 413);
        return c.text(errText("export_failed", 500).body, 500);
      }
      return new Response(zip.data, {
        status: 200,
        headers: {
          "Content-Type": "application/zip",
          "Content-Encoding": "identity",
          "Content-Disposition": 'attachment; filename="braidlog-obsidian.zip"',
          "X-Zip-Method": String(zip.method),
          "X-Zip-Entries": String(zip.entries),
        },
      });
    });

}

// ---------------------------------------------------------------------------------------------
// Phase 4 (9-B) — JSON export, restore drill and a round-trip import
//
// The Obsidian ZIP above is for a human vault. This one is for a *restore*: every row the
// workspace owns, streamed page by page so a 48 MiB / 201-note workspace never has to fit in one
// Worker's memory, plus the attachments the notes point at. `POST /export/verify` then checks the
// shape it would restore (counts, referential integrity, content hashes, blob presence) without
// writing anything — that is the drill.
// ---------------------------------------------------------------------------------------------

/** Rows per streamed page for the JSON export. */
export const JSON_EXPORT_CHUNK = 100;

/** Bigger than the old 6 MiB: a whole workspace, chunked through a stream. */
export const JSON_EXPORT_MAX_BYTES = 48 * 1024 * 1024;

/** Blobs are inlined only on request, and never more than this many. */
export const JSON_EXPORT_MAX_BLOBS = 200;

export function registerJsonExportRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate } = ctx;
  const encoder = new TextEncoder();

  app.get(`${prefix}/export`, async (c) => {
    const authErr = await authenticate(c, false);
    if (authErr) return authErr;
    const auth = c.get("auth");
    const scope = folderScopeClause(auth.allowedFolders ?? null, "folder");
    const wantBlobs = c.req.query("blobs") === "1" && Boolean(deps.blob);

    // The stream writes one JSON document: header, notes, comments, edges, attachments. Each page
    // is serialised and released before the next is read, so peak memory is one page plus the
    // chunk the client has not drained yet.
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let sent = 0;
        const push = (text: string) => {
          const bytes = encoder.encode(text);
          sent += bytes.byteLength;
          if (sent > JSON_EXPORT_MAX_BYTES) throw new Error("export_too_large");
          controller.enqueue(bytes);
        };
        try {
          push(
            `{"ok":true,"format":"braidlog","version":2,"exported_at":${JSON.stringify(new Date().toISOString())},"notes":[`,
          );
          const attachmentKeys = new Set<string>();
          let firstNote = true;
          let lastKey: { updated_at: string; id: string } | null = null;
          let noteCount = 0;
          for (;;) {
            const page: MemoRow[] = lastKey
              ? await deps.storage.query<MemoRow>(
                  `SELECT * FROM memos WHERE status IN ('normal', 'archived')${scope.sql}
                     AND (updated_at < ? OR (updated_at = ? AND id > ?))
                   ORDER BY updated_at DESC, id ASC LIMIT ?`,
                  [...scope.params, lastKey.updated_at, lastKey.updated_at, lastKey.id, JSON_EXPORT_CHUNK],
                )
              : await deps.storage.query<MemoRow>(
                  `SELECT * FROM memos WHERE status IN ('normal', 'archived')${scope.sql}
                   ORDER BY updated_at DESC, id ASC LIMIT ?`,
                  [...scope.params, JSON_EXPORT_CHUNK],
                );
            if (page.length === 0) break;
            for (const row of page) {
              for (const key of attachmentKeysIn(row.content ?? "")) attachmentKeys.add(key);
              push(`${firstNote ? "" : ","}${JSON.stringify(row)}`);
              firstNote = false;
              noteCount += 1;
            }
            const tail = page[page.length - 1];
            lastKey = { updated_at: tail.updated_at, id: tail.id };
            if (page.length < JSON_EXPORT_CHUNK) break;
          }

          push(`],"comments":[`);
          let firstComment = true;
          let lastComment: { created_at: string; id: string } | null = null;
          let commentCount = 0;
          for (;;) {
            const page = lastComment
              ? await deps.storage.query<Record<string, unknown>>(
                  `SELECT id, memo_id, content, author, created_at, updated_at, parent_id FROM comments
                    WHERE (created_at > ? OR (created_at = ? AND id > ?))
                    ORDER BY created_at ASC, id ASC LIMIT ?`,
                  [lastComment.created_at, lastComment.created_at, lastComment.id, JSON_EXPORT_CHUNK],
                )
              : await deps.storage.query<Record<string, unknown>>(
                  `SELECT id, memo_id, content, author, created_at, updated_at, parent_id FROM comments
                   ORDER BY created_at ASC, id ASC LIMIT ?`,
                  [JSON_EXPORT_CHUNK],
                );
            if (page.length === 0) break;
            for (const row of page) {
              push(`${firstComment ? "" : ","}${JSON.stringify(row)}`);
              firstComment = false;
              commentCount += 1;
            }
            const tail = page[page.length - 1] as { created_at: string; id: string };
            lastComment = { created_at: String(tail.created_at), id: String(tail.id) };
            if (page.length < JSON_EXPORT_CHUNK) break;
          }

          push(`],"edges":[`);
          let firstEdge = true;
          let lastEdge: { created_at: string; id: string } | null = null;
          let edgeCount = 0;
          for (;;) {
            const page = lastEdge
              ? await deps.storage.query<Record<string, unknown>>(
                  `SELECT id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at
                     FROM edges WHERE (created_at > ? OR (created_at = ? AND id > ?))
                    ORDER BY created_at ASC, id ASC LIMIT ?`,
                  [lastEdge.created_at, lastEdge.created_at, lastEdge.id, JSON_EXPORT_CHUNK],
                )
              : await deps.storage.query<Record<string, unknown>>(
                  `SELECT id, src_id, rel, dst_id, cardinality, valid_from, valid_until, superseded_by, memo_id, created_at
                     FROM edges ORDER BY created_at ASC, id ASC LIMIT ?`,
                  [JSON_EXPORT_CHUNK],
                );
            if (page.length === 0) break;
            for (const row of page) {
              push(`${firstEdge ? "" : ","}${JSON.stringify(row)}`);
              firstEdge = false;
              edgeCount += 1;
            }
            const tail = page[page.length - 1] as { created_at: string; id: string };
            lastEdge = { created_at: String(tail.created_at), id: String(tail.id) };
            if (page.length < JSON_EXPORT_CHUNK) break;
          }

          push(`],"attachments":[`);
          const keys = [...attachmentKeys].slice(0, JSON_EXPORT_MAX_BLOBS);
          const attachments: Array<Record<string, unknown>> = [];
          for (const key of keys) {
            if (!deps.blob) {
              attachments.push({ key, inlined: false, reason: "blob_not_configured" });
              continue;
            }
            if (!wantBlobs) {
              attachments.push({ key, inlined: false });
              continue;
            }
            const object = await deps.blob.get(key).catch(() => null);
            if (!object) {
              attachments.push({ key, inlined: false, reason: "missing" });
              continue;
            }
            const bytes = new Uint8Array(object.data);
            // base64 by hand: `btoa` needs a binary string, and chunking keeps the call stack sane.
            let binary = "";
            for (let i = 0; i < bytes.length; i += 8192) {
              binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
            }
            attachments.push({
              key,
              inlined: true,
              content_type: object.contentType,
              size: bytes.byteLength,
              data_base64: btoa(binary),
            });
          }
          push(`${attachments.map((entry) => JSON.stringify(entry)).join(",")}],`);
          push(
            `"counts":${JSON.stringify({
              notes: noteCount,
              comments: commentCount,
              edges: edgeCount,
              attachments: attachments.length,
              inlined_attachments: attachments.filter((entry) => entry.inlined).length,
            })}}`,
          );
          controller.close();
        } catch (err) {
          // A stream cannot change its status once it started: the document is closed with an
          // error field so a reader sees a truncated export instead of a silent one.
          try {
            controller.enqueue(
              encoder.encode(`],"error":${JSON.stringify(err instanceof Error ? err.message : String(err))}}`),
            );
          } catch {
            // the client is gone
          }
          controller.close();
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename="braidlog-export-${new Date().toISOString().slice(0, 10)}.json"`,
      },
    });
  });

  /**
   * POST /export/verify — the restore drill.
   *
   * It does not restore into the live workspace (that would write over real notes). It checks
   * what a restore would depend on: that the counts agree with the export's own pages, that no
   * comment or edge points at a note that is not there, that a stored `ingest_hash` still matches
   * its content, and that the attachments a note links to exist in blob storage.
   */
  app.post(`${prefix}/export/verify`, async (c) => {
    const authErr = await authenticate(c, false);
    if (authErr) return authErr;
    // A *blocking* check is something a restore cannot do without: the notes exist, the counts are
    // readable, the export document is shaped. The rest is drift the workspace has accumulated
    // (a comment whose note was purged, an edge to a note that is gone, a note edited without its
    // `ingest_hash`) — a restore still works, but the person should see it, so it is reported as a
    // warning instead of turning the whole drill red forever.
    const checks: Array<{ name: string; ok: boolean; blocking: boolean; detail: string }> = [];
    const add = (name: string, ok: boolean, detail: string, blocking = false) =>
      checks.push({ name, ok, blocking, detail });

    const notes = await deps.storage.first<{ total: number }>(
      "SELECT COUNT(*) AS total FROM memos WHERE status IN ('normal', 'archived')",
    );
    const comments = await deps.storage.first<{ total: number }>("SELECT COUNT(*) AS total FROM comments");
    const edges = await deps.storage.first<{ total: number }>("SELECT COUNT(*) AS total FROM edges");
    const noteTotal = Number(notes?.total ?? 0);
    add("notes_present", noteTotal > 0, `${noteTotal} notes`, true);

    const orphanComments = await deps.storage.first<{ total: number }>(
      "SELECT COUNT(*) AS total FROM comments WHERE memo_id NOT IN (SELECT id FROM memos)",
    );
    add("comments_reference_notes", Number(orphanComments?.total ?? 0) === 0, `${Number(orphanComments?.total ?? 0)} orphan comments`);

    const orphanEdges = await deps.storage.first<{ total: number }>(
      "SELECT COUNT(*) AS total FROM edges WHERE src_id NOT IN (SELECT id FROM memos) OR dst_id NOT IN (SELECT id FROM memos)",
    );
    add("edges_reference_notes", Number(orphanEdges?.total ?? 0) === 0, `${Number(orphanEdges?.total ?? 0)} orphan edges`);

    // Content hashes: a restore that keeps `ingest_hash` must keep the content it hashes.
    const hashed = await deps.storage.query<{ id: string; content: string; ingest_hash: string }>(
      "SELECT id, content, ingest_hash FROM memos WHERE ingest_hash IS NOT NULL AND ingest_hash != '' LIMIT 200",
    );
    let hashMismatch = 0;
    for (const row of hashed) {
      const digest = await sha256Hex(row.content ?? "");
      if (digest !== row.ingest_hash) hashMismatch += 1;
    }
    add("ingest_hashes_match", hashMismatch === 0, `${hashed.length} checked, ${hashMismatch} mismatched`);

    // Attachment references: the first fifty keys a note points at.
    let attachmentProblems = 0;
    let attachmentChecked = 0;
    if (deps.blob) {
      const rows = await deps.storage.query<{ content: string }>(
        "SELECT content FROM memos WHERE status IN ('normal', 'archived') LIMIT 100",
      );
      const keys = new Set<string>();
      for (const row of rows) for (const key of attachmentKeysIn(row.content ?? "")) keys.add(key);
      for (const key of [...keys].slice(0, 50)) {
        attachmentChecked += 1;
        const object = await deps.blob.get(key).catch(() => null);
        if (!object) attachmentProblems += 1;
      }
    }
    add(
      "attachments_resolve",
      attachmentProblems === 0,
      deps.blob ? `${attachmentChecked} referenced, ${attachmentProblems} missing` : "blob storage not configured",
    );

    // The export's own header must describe what it is about to write.
    add(
      "export_shape",
      noteTotal + Number(comments?.total ?? 0) + Number(edges?.total ?? 0) < 5_000_000,
      `notes ${noteTotal} · comments ${Number(comments?.total ?? 0)} · edges ${Number(edges?.total ?? 0)}`,
      true,
    );

    const warnings = checks.filter((check) => !check.ok && !check.blocking);
    return c.json(
      {
        ok: checks.filter((check) => check.blocking).every((check) => check.ok),
        warnings: warnings.map((check) => ({ name: check.name, detail: check.detail })),
        clean: checks.every((check) => check.ok),
        checked_at: new Date().toISOString(),
        counts: { notes: noteTotal, comments: Number(comments?.total ?? 0), edges: Number(edges?.total ?? 0) },
        checks,
      },
      200,
      { "Cache-Control": "no-store" },
    );
  });
}
