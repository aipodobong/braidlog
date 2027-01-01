// Creating a note from Markdown or TOON (`POST /{prefix}/ingest`).
import { MAX_TAGS, MAX_INGEST_BYTES } from "../constants.js";
import { errText, errWithHint, receivedFields } from "../errors.js";
import { readTextWithLimit } from "../http/body.js";
import { noteWebUrl } from "../http/note-url.js";
import { tagsTooLong, parseMemoMeta } from "../notes/meta.js";
import { extractHeadingsL1, extractSummaryL0, extractTags, extractTitle, isJunkTag, normalizeTags, parseToonPayload, sha256Hex, stripFrontmatter } from "../../lib/note-utils.js";
import { checkNoteWrite, checkTokenWrite, knownMentionActors, syncMentions } from "../notes/guardrails.js";
import { validMutationId } from "../notes/write.js";
import { commitNoteContent } from "../notes/commit.js";
import { applyDocumentEdge } from "../../lib/note-section.js";
import { createWriteTimer, logWriteTiming, nowMs, scheduleWriteTail } from "../notes/after-write.js";
import type { AppContext } from "../context.js";
import type { MemoMeta } from "../notes/meta.js";
import type { ApiPrefix, App, MemoRow } from "../types.js";

export function registerIngestRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, actorSet, safeSyncWikilinkEdges, syncInboundWikilinks, lintNote, authenticate, emitChange } = ctx;

    // 3. Ingest
    app.post(`${prefix}/ingest`, async (c) => {
      const timer = createWriteTimer();
      const startedAt = nowMs();
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      timer.mark("auth", nowMs() - startedAt);
      const auth = c.get("auth");
      // #11 `?mode=upsert`: same folder + same title → append the body to that note instead of
      // creating a duplicate (create-otherwise-append). Also accepted as `mode` in a JSON body.
      let upsertMode = (c.req.query("mode") ?? "").trim().toLowerCase() === "upsert";
      // K3 + #4: refuse an oversized body before buffering/parsing it — including a chunked one
      // that declares no length at all.
      const readIngest = await readTextWithLimit(c, MAX_INGEST_BYTES).catch(() => null);
      if (!readIngest || !readIngest.ok) {
        return c.text("ERR|ingest_payload_too_large", 413);
      }
      const rawBody = readIngest.text;
      let content = "";
      let explicitTags: string[] = [];
      let mutationId: string | undefined;
      let meta: MemoMeta = {};
      const actor = auth.agentId; // Always token-derived; never allow TOON/body actor spoofing

      const ct = c.req.header("content-type") ?? "";
      if (ct.includes("application/json")) {
        try {
          const body = JSON.parse(rawBody) as Record<string, unknown>;
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return errWithHint(c, "invalid_ingest_payload", 400, "Body must be a JSON object; required field: 'content' (string).", {
              missing: "content",
              allowed_fields: ["content", "toon", "tags", "folder", "pinned", "status"],
            });
          }
          if (body.tags !== undefined && (!Array.isArray(body.tags) || !body.tags.every((t) => typeof t === "string"))) {
            return errWithHint(c, "invalid_tags", 400, "'tags' must be an array of strings.", {
              field: "tags",
              received_fields: receivedFields(body),
            });
          }
          const validatedMeta = parseMemoMeta(body);
          if (!validatedMeta.ok) return c.text(errText(validatedMeta.code, 400).body, 400);
          if (typeof body.mode === "string" && body.mode.trim().toLowerCase() === "upsert") upsertMode = true;
          if (upsertMode) {
            if (!validMutationId(body.mutation_id)) return c.text(errText("invalid_mutation_id", 400).body, 400);
            mutationId = body.mutation_id;
          }
          meta = { folder: validatedMeta.folder, pinned: validatedMeta.pinned, status: validatedMeta.status };
          explicitTags = normalizeTags(body.tags);
          if (body.toon !== undefined) {
            if (typeof body.toon !== "string") {
              return errWithHint(c, "invalid_ingest_payload", 400, "'toon' must be a string; or send 'content' (Markdown string).", {
                field: "toon",
                received_fields: receivedFields(body),
                allowed_fields: ["content", "toon", "tags", "folder", "pinned", "status"],
              });
            }
            const parsed = parseToonPayload(body.toon);
            content = parsed.content;
            explicitTags = [...explicitTags, ...(parsed.tags ?? [])];
          } else {
            if (typeof body.content !== "string") {
              return errWithHint(
                c,
                "invalid_ingest_payload",
                400,
                "Required field 'content' (Markdown string) is missing. Ingest takes { content } (or { toon }) — 'content_md' is the read/PUT name, not the ingest field.",
                {
                  missing: "content",
                  received_fields: receivedFields(body),
                  allowed_fields: ["content", "toon", "tags", "folder", "pinned", "status"],
                },
              );
            }
            content = body.content;
          }
        } catch {
          return errWithHint(c, "invalid_json", 400, "Body is not valid JSON. Send a JSON object with 'content' (or inline TOON text).");
        }
      } else {
        const parsed = parseToonPayload(rawBody);
        content = parsed.content;
        explicitTags = parsed.tags ?? [];
      }

      const cleanContent = stripFrontmatter(content);
      if (!cleanContent) {
        return errWithHint(c, "empty_content", 400, "Body is empty after frontmatter removal — send a non-empty 'content' string.");
      }
      // A comment-only token creates nothing; a scoped token may only create inside its folders.
      const guarded = checkTokenWrite(auth, { targetFolder: meta.folder ?? "", bodyWrite: true });
      if (guarded) {
        return guarded.json ? c.json(guarded.json, guarded.status) : c.text(guarded.body, guarded.status);
      }

      // #11 Upsert: the note keyed by the same folder + title receives this body at its end.
      if (upsertMode) {
        const title = extractTitle(cleanContent);
        const folder = meta.folder ?? "";
        const target = await timer.step("upsert_read", () =>
          deps.storage.first<MemoRow>(
            "SELECT * FROM memos WHERE title = ? AND COALESCE(folder, '') = ? AND status != 'trashed' ORDER BY updated_at DESC LIMIT 1",
            [title, folder],
          ),
        );
        if (target) {
          // Appending is a body write to that note: the lock and folder scope bind as for PUT.
          const targetGuard = checkNoteWrite(auth, target, { targetFolder: meta.folder ?? null });
          if (targetGuard) {
            return targetGuard.json ? c.json(targetGuard.json, targetGuard.status) : c.text(targetGuard.body, targetGuard.status);
          }
          const composed = applyDocumentEdge(target.content, { contentMd: cleanContent, position: "end" });
          if (!composed.ok) return c.text(errText("upsert_failed", 400).body, 400);
          const committed = await commitNoteContent({
            c,
            ctx,
            row: target,
            auth,
            nextContent: composed.content,
            mutationId,
            expectedVersion: target.version,
            reason: "append",
            route: "ingest.upsert",
            via: "ingest.upsert",
            editReason: "ingest upsert",
            timer,
            meta: { folder: meta.folder, pinned: meta.pinned, status: meta.status },
            explicitTags: explicitTags.length > 0 ? explicitTags : undefined,
          });
          if (!committed.ok) {
            if (committed.code === "conflict") {
              return c.json({ ok: false, error: "ERR|version_conflict", id: target.id, current_version: target.version }, 409, { "X-Current-Version": String(target.version) });
            }
            return c.text(errText(committed.code, 400).body, 400);
          }
          logWriteTiming("ingest.upsert", target.id, timer, { phase: "response" });
          return c.json(
            {
              ok: true,
              id: committed.id,
              version: committed.version,
              mutation_id: committed.mutation_id,
              title: committed.title,
              folder: committed.folder,
              url: noteWebUrl(committed.id),
              upserted: 1,
              created: 0,
              appended: 1,
              dedup: 0,
              updated_at: committed.updated_at,
            },
            200,
          );
        }
      }

      const ingestHash = await sha256Hex(cleanContent);
      const existing = await timer.step("dedup_read", () => deps.storage.first<{ id: string; version: number; status: string; content: string; tags_json: string; folder: string | null }>(
        "SELECT id, version, status, content, tags_json, folder FROM memos WHERE ingest_hash = ?",
        [ingestHash],
      ));
      if (existing) {
        // A dedup hit is still a write to the note that already exists: the tag merge and the
        // restore below touch it, so a token scoped to `allowed` must not reach a `secret` note
        // just because the body matches (QA muse P2). Only the folder is checked — the body itself
        // does not change, and a duplicate body is the same bytes either way.
        const dedupGuard = checkTokenWrite(auth, { targetFolder: existing.folder ?? "", bodyWrite: false });
        if (dedupGuard) {
          return dedupGuard.json ? c.json(dedupGuard.json, dedupGuard.status) : c.text(dedupGuard.body, dedupGuard.status);
        }
        // K2: an identical body can still carry new explicit tags; merge them instead of
        // returning a dedup hit that silently drops the caller's tags.
        let tagsApplied = 0;
        let mergedTags: string[] | null = null;
        if (explicitTags.length > 0) {
          const prevTags = JSON.parse(existing.tags_json || "[]") as string[];
          mergedTags = [...new Set([...prevTags, ...explicitTags].filter((tag) => !isJunkTag(tag)))];
          // #1/D-6: a re-ingest that adds tags to an existing note obeys the same 40-tag ceiling
          // as a fresh ingest, instead of quietly growing past it through the dedup path.
          if (mergedTags.length > MAX_TAGS) return c.text(errText("too_many_tags", 400).body, 400);
          if (mergedTags.length !== prevTags.length) {
            await deps.storage.execute("UPDATE memos SET tags_json = ? WHERE id = ?", [JSON.stringify(mergedTags), existing.id]);
            tagsApplied = 1;
          }
        }
        const tagPatch = tagsApplied ? { tags_applied: 1 } : {};
        if (existing.status === "trashed") {
          await deps.storage.execute(
            "UPDATE memos SET status = 'normal', deleted_at = NULL, last_actor = ?, updated_at = ? WHERE id = ?",
            [actor, new Date().toISOString(), existing.id],
          );
          await safeSyncWikilinkEdges(existing.id, existing.content);
          await syncInboundWikilinks(extractTitle(existing.content), existing.id).catch(() => 0);
          await emitChange(c, "note.restored", { id: existing.id, title: extractTitle(existing.content), version: existing.version }, actor, {
            via: "ingest_dedup_restore",
          });
          return c.json({ ok: true, id: existing.id, version: existing.version, dedup: 1, restored: 1, url: noteWebUrl(existing.id), ...tagPatch });
        }
        // Keep the graph honest even when dedup short-circuits the insert.
        await safeSyncWikilinkEdges(existing.id, existing.content);
        return c.json({ ok: true, id: existing.id, version: existing.version, dedup: 1, url: noteWebUrl(existing.id), ...tagPatch });
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const title = extractTitle(cleanContent);
      const summaryL0 = extractSummaryL0(cleanContent);
      const headings = extractHeadingsL1(cleanContent);
      const tags = [...new Set([...normalizeTags(explicitTags), ...extractTags(cleanContent)])];
      if (tagsTooLong(tags)) return c.text(errText("tag_too_long", 400).body, 400);
      if (tags.length > MAX_TAGS) {
        return c.text(errText("too_many_tags", 400).body, 400);
      }

      // Non-blocking remarks about the body (batch 9-D): an unclosed fence, a table row with the
      // wrong number of cells, a `[[link]]` no note answers to. They never refuse the write; they
      // travel back with it so the writer sees the problem in the same answer.
      const lint = await lintNote(cleanContent, title);

      try {
        await timer.step("insert", () => deps.storage.execute(
          `INSERT INTO memos (id, content, title, summary_l0, headings_json, tags_json, version, last_actor, status, ingest_hash, created_at, updated_at, folder, pinned)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            cleanContent,
            title,
            summaryL0,
            JSON.stringify(headings),
            JSON.stringify(tags),
            actor,
            meta.status ?? "normal",
            ingestHash,
            now,
            now,
            meta.folder ?? "",
            meta.pinned ? 1 : 0,
          ],
        ));
      } catch {
        const race = await deps.storage.first<{ id: string; version: number }>(
          "SELECT id, version FROM memos WHERE ingest_hash = ?",
          [ingestHash],
        );
        if (race) return c.json({ ok: true, id: race.id, version: race.version, dedup: 1, url: noteWebUrl(race.id) });
        return c.text(errText("ingest_failed", 500).body, 500);
      }

      // The row is stored: its embedding, edges and mentions are derived state and land behind
      // `ctx.waitUntil` on Workers, so a create answers as soon as D1 has the note.
      await scheduleWriteTail(c, "ingest", id, timer, [
        [
          "tail.vector",
          deps.vector
            ? () => deps.vector!.upsert(id, `${title}\n${summaryL0}\n${cleanContent.slice(0, 2000)}`, { title }).catch(() => undefined)
            : null,
        ],
        ["tail.wikilinks", () => safeSyncWikilinkEdges(id, cleanContent)],
        // A source written before this note existed gains its inbound edge now.
        ["tail.wikilink_inbound", () => syncInboundWikilinks(title, id).catch(() => 0)],
        [
          "tail.mentions",
          async () => {
            const knownActors = await knownMentionActors(deps, await actorSet());
            await syncMentions(deps, { memoId: id, sourceType: "note", sourceId: id, content: cleanContent, mentionedBy: actor, knownActors });
          },
        ],
      ]);
      await emitChange(c, "note.created", { id, title, version: 1 }, actor, { folder: meta.folder ?? "", tags });
      logWriteTiming("ingest", id, timer, { phase: "response" });
      return c.json(
        {
          ok: true,
          id,
          version: 1,
          title,
          dedup: 0,
          url: noteWebUrl(id),
          ...(upsertMode ? { upserted: 0, created: 1 } : {}),
          ...(lint.warnings.length ? { warnings: lint.warnings } : {}),
        },
        201,
      );
    });

}
