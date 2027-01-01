// Write-side bookkeeping shared by ingest, PUT, PATCH and import.
import { extractTags, isJunkTag, sha256Hex } from "../../lib/note-utils.js";
import type { AppDeps } from "../types.js";

export function validMutationId(value: unknown): value is string | undefined {
  return value === undefined || (
    typeof value === "string" && value.trim() !== "" && Array.from(value).length <= 128 && !/\p{Cc}/u.test(value)
  );
}

export function createNoteWriteHelpers(deps: AppDeps) {
  /**
   * K1: hashtags are derived from the body, so deleting `#old` must drop it. Tags that were
   * supplied explicitly (and never appeared as a hashtag) are the caller's, not the body's, so
   * they are carried over.
   */
  function computeTags(prevTagsJson: string, prevContent: string, nextContent: string): string[] {
    let prevTags: string[] = [];
    try {
      const parsed = JSON.parse(prevTagsJson || "[]") as unknown;
      if (Array.isArray(parsed)) prevTags = parsed.filter((t): t is string => typeof t === "string");
    } catch {
      prevTags = [];
    }
    const prevHashtags = new Set(extractTags(prevContent));
    // `isJunkTag` also drops what the old extractor had written into `tags_json`: those entries
    // look explicit now, and without this they would follow the note forever.
    const explicit = prevTags.filter((t) => !prevHashtags.has(t) && !isJunkTag(t));
    return [...new Set([...explicit, ...extractTags(nextContent)])];
  }

  // D1 can report zero changes for an applied UPDATE. The server-generated snapshot ID
  // distinguishes two requests even if a client reuses its mutation ID and content.
  async function memoWriteApplied(id: string, version: number, content: string, mutationId: string, snapshotId: string): Promise<boolean> {
    const row = await deps.storage.first<{ version: number; content: string; mutation_id: string | null }>(
      `SELECT version, content, mutation_id FROM memos WHERE id = ? AND status != 'trashed'
       AND EXISTS (SELECT 1 FROM memo_snapshots WHERE id = ?)`,
      [id, snapshotId],
    );
    return !!row && Number(row.version) === version && row.content === content && row.mutation_id === mutationId;
  }

  /**
   * Did this request's trash/restore write land?
   *
   * The same D1 caveat the flag shortcuts and the metadata PATCH work around: a batched UPDATE was
   * answered with `changes: 0` while it applied. A delete trusted that count and said 409, so the
   * live workspace showed "다른 곳에서 먼저 수정된 메모입니다" over a note that really had gone to the
   * trash — and the client, believing the conflict, never left the note. Read the row back.
   */
  async function memoStatusApplied(id: string, status: string, version: number, mutationId?: string): Promise<boolean> {
    const row = await deps.storage.first<{ status: string; version: number; mutation_id: string | null }>(
      "SELECT status, version, mutation_id FROM memos WHERE id = ?",
      [id],
    );
    return !!row && row.status === status && Number(row.version) === version
      && (mutationId === undefined || row.mutation_id === mutationId);
  }

  /**
   * The `ingest_hash` the body implies, before the clash question is asked.
   *
   * The clash used to be a separate `SELECT` on every save: one more D1 round trip, on a database
   * a continent away, to answer a question the write itself can answer. The statement now carries
   * `CASE WHEN EXISTS (…) THEN NULL ELSE ? END`, so the whole decision stays inside the one
   * batched UPDATE and the body is hashed locally (WebCrypto, no network).
   */
  async function memoIngestHash(content: string): Promise<string> {
    return sha256Hex(content);
  }

  return { computeTags, memoWriteApplied, memoStatusApplied, memoIngestHash };
}
