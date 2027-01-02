import { ACTIVE_NOTE, validityFields } from "../notes/validity.js";
import type { StatementSpec } from "../../storage/adapter.js";
import { withStorageRetry } from "../../storage/transient.js";
import { LINK_SQL, linkVisibility, type LinkRow, noteVisibility, visibilityFilter, visibilityPosts } from "../notes/visibility.js";
// Search or list notes (`GET /{prefix}/query`), and the one implementation MCP `query_notes`
// calls too so both surfaces rank, page and clamp the same way.
import { errText } from "../errors.js";
import { escapeLike, parseCursor } from "../http/keys.js";
import { intParam, intParamClamped } from "../../lib/params.js";
import { MAX_TAG_LEN } from "../constants.js";
import { respondJsonWithEtag, respondTextWithEtag, shapeRows } from "../http/respond.js";
import { classifyActor, normalizeFolder, normalizeTags } from "../../lib/note-utils.js";
import { buildSearchSnippet } from "../../lib/note-snippet.js";
import { workFilterClause, workFromRow, type WorkColumns } from "../../lib/note-work.js";
import { idPrefixBounds } from "../../lib/note-id.js";
import { reciprocalRankFusion } from "../../lib/search.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

/** The raw query-string inputs both surfaces accept; every value is normalised inside. */
export interface QueryInput {
  q?: string | null;
  limit?: string | number | null;
  offset?: string | number | null;
  cursor?: string | null;
  status?: string | null;
  folder?: string | null;
  actor?: string | null;
  tag?: string | null;
  pinned?: string | number | boolean | null;
  visibility?: string | null;
  shared?: string | null;
  sort_by?: string | null;
  sort?: string | null;
  order?: string | null;
  fields?: string | null;
  max_tokens?: string | number | null;
  format?: string | null;
  /** `snippet=1`: add `snippet`, `matched_block_id` and `match_count` to each search hit. */
  snippet?: string | number | boolean | null;
  /** `work=doing|done|any`: filter by the per-note agent work marker (0017). */
  validity?: unknown;
  work?: string | null;
}

export type QueryOutcome =
  | { ok: false; status: 400; error: string }
  | { ok: true; format: "toon"; toon: string }
  | { ok: true; format: "json"; payload: Record<string, unknown> };

/**
 * A query that is keyboard noise rather than words: punctuation only, or a run of four or more
 * of the same character (`zzzznonexistentzzzz`). The semantic fallback used to send such a miss
 * to the AI synonym model — ~2 s and an AI daily-cap slot for a query that matched nothing — and
 * what came back depended on the day's model answer. A noise query now stops at FTS/LIKE with
 * `mode: "none", total: 0` instead of falling through.
 */
export function isNoiseQuery(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if (!/[\p{L}\p{N}]/u.test(s)) return true;
  if (/([\p{L}\p{N}])\1{3,}/u.test(s)) return true;
  return false;
}

export async function executeNoteQuery(ctx: AppContext, input: QueryInput): Promise<QueryOutcome> {
  const { deps, actorSet, expandQueryCached } = ctx;
  // These count/list pairs contain only SELECTs. D1StorageAdapter.batch also serves
  // writes, so retry here where we know the whole group is safe to replay.
  const readBatch = (statements: StatementSpec[]) => withStorageRetry(() => deps.storage.batch(statements));

  const q = String(input.q ?? "").trim();
  const limitInfo = intParamClamped(input.limit === undefined || input.limit === null ? undefined : String(input.limit), 10, 1, 50);
  const limit = limitInfo.value;
  const limitClamped = limitInfo.clamped ? { limit_clamped: true } : {};
  const offset = intParam(input.offset === undefined || input.offset === null ? undefined : String(input.offset), 0, 0, 1_000_000);
  const format = String(input.format ?? "json").trim().toLowerCase();
  const snippetRaw = String(input.snippet ?? "").trim().toLowerCase();
  const wantsSnippet = snippetRaw === "1" || snippetRaw === "true" || snippetRaw === "yes";
  // One cursor parameter, two shapes: a keyset cursor pages the timestamp-ordered list,
  // an `off|<n>` cursor pages search results (relevance order has no stable key).
  // A cursor that is neither shape is a caller bug: answer 400 ERR|invalid_cursor instead of
  // silently starting over at page 1 (which made a typo look like "no more rows").
  const rawCursor = String(input.cursor ?? "").trim();
  const cursor = rawCursor ? parseCursor(rawCursor) : null;
  if (rawCursor && !cursor) return { ok: false, status: 400, error: "invalid_cursor" };
  const listKeyset = cursor?.kind === "keyset" ? cursor : null;
  const pageOffset = cursor?.kind === "offset" ? cursor.offset : offset;

  // `status` defaults to live notes; `archived` opens the archive and `all` covers both
  // (trash stays behind GET /trash so a deleted note never leaks into a public list).
  const statusRaw = String(input.status ?? "normal").trim().toLowerCase();
  if (statusRaw !== "normal" && statusRaw !== "archived" && statusRaw !== "all") {
    return { ok: false, status: 400, error: "invalid_status" };
  }
  const filters: string[] = [];
  const filterParams: Array<string | number | null> = [];
  if (statusRaw === "all") filters.push("m.status IN ('normal', 'archived')");
  else {
    filters.push("m.status = ?");
    filterParams.push(statusRaw);
  }

  const folderQuery = input.folder;
  if (folderQuery !== undefined && folderQuery !== null) {
    const folder = normalizeFolder(String(folderQuery));
    if (folder === null) return { ok: false, status: 400, error: "invalid_folder" };
    if (folder === "") filters.push("m.folder = ''");
    else {
      // Exact folder or any descendant: `work` also lists `work/auction`.
      filters.push("(m.folder = ? OR m.folder LIKE ? ESCAPE '\\')");
      filterParams.push(folder, `${escapeLike(folder)}/%`);
    }
  }

  const actorQuery = String(input.actor ?? "").trim();
  if (actorQuery) {
    if (actorQuery.length > 64) return { ok: false, status: 400, error: "invalid_actor" };
    filters.push("m.last_actor = ?");
    filterParams.push(actorQuery);
  }
  // #12: tag filtering used to be a client-side pass over the loaded page, so it silently
  // missed every note that was not on that page. The filter runs here instead; tags are stored
  // JSON-quoted, so `%"tag"%` matches the whole tag and not a prefix of a longer one.
  const pinnedQuery = String(input.pinned ?? "").trim().toLowerCase();
  if (pinnedQuery === "1" || pinnedQuery === "true") filters.push("m.pinned = 1");
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const sharedQuery = String(input.shared ?? "").trim().toLowerCase();
  if (sharedQuery === "1" || sharedQuery === "true" || sharedQuery === "yes") {
    filters.push(LINK_SQL);
    filterParams.push(nowIso);
  }
  if (input.visibility != null) {
    const filter = visibilityFilter(input.visibility, nowIso);
    if (!filter) return { ok: false, status: 400, error: "invalid_visibility" };
    filters.push(filter.sql);
    filterParams.push(...filter.params);
  }
  const tagQuery = String(input.tag ?? "").trim();
  if (tagQuery) {
    // The filter accepts exactly what the write side accepts (`MAX_TAG_LEN`): the old 100
    // ceiling refused to filter a tag the very same workspace had stored.
    if (tagQuery.length > MAX_TAG_LEN) return { ok: false, status: 400, error: "invalid_tag" };
    // One normaliser with the write side, then an exact match inside the JSON array.
    //
    // The old filter built `%"tag"%` and D1 refused long ones: `LIKE or GLOB pattern too
    // complex` — D1 caps a LIKE pattern at 50 bytes, and the quoted, escaped, `%`-wrapped
    // pattern passes that at a 47-character tag (a tag with `_` reaches it earlier, because
    // every `_` is escaped to `\_`). A real tag of 47+ characters answered 500
    // `ERR|internal_error` while the same tag on the write side was accepted. `json_each`
    // compares the label itself, so length stops mattering and no pattern is built at all.
    const tagList = normalizeTags(tagQuery);
    if (tagList.length !== 1) return { ok: false, status: 400, error: "invalid_tag" };
    filters.push("EXISTS (SELECT 1 FROM json_each(m.tags_json) WHERE json_each.value = ?)");
    filterParams.push(tagList[0]);
  }
  // Per-note agent work marker filter (0017): `work=doing` excludes expired claims.
  const workFilter = workFilterClause(input.work, new Date().toISOString());
  if (workFilter && "error" in workFilter) return { ok: false, status: 400, error: workFilter.error };
  if (workFilter) {
    filters.push(workFilter.sql);
    filterParams.push(...workFilter.params);
  }
  const validity = input.validity ?? "active";
  if (validity !== "active" && validity !== "retired" && validity !== "all") {
    return { ok: false, status: 400, error: "invalid_validity" };
  }
  const baseWhere = filters.join(" AND ");
  const match = validity === "active" ? ACTIVE_NOTE : validity === "retired" ? `NOT ${ACTIVE_NOTE}` : "1";
  const scopeWhere = `${baseWhere} AND ${match}`;
  const counts = `COUNT(*) FILTER (WHERE ${match}) AS cnt, COUNT(*) AS unfiltered`;
  let hidden = 0;
  function count(rows: { cnt: number; unfiltered?: number }[]) {
    const total = rows[0]?.cnt ?? 0;
    if (validity === "active") hidden = Math.max(hidden, (rows[0]?.unfiltered ?? total) - total);
    return total;
  }
  const exclusion = () => hidden ? {
    retired_excluded: hidden,
    hint: `${hidden} retired note(s) hidden (superseded/expired). pass validity=all to include.`,
  } : {};

  // Sorting: a whitelist, never a column name from the query string.
  //
  // `sort=title&order=asc` used to answer 200 with the default order — the parameters were
  // read by nobody, so the report could not tell "unsupported" from "ignored". The list now
  // orders by the column asked for, and an unknown column or direction is a 400 instead of a
  // silent default. The keyset cursor only describes the default order (`pinned`, then
  // `updated_at`), so any other order pages by offset (`off|<n>`) and says so.
  const SORT_COLUMNS: Record<string, string> = {
    updated_at: "m.updated_at",
    created_at: "m.created_at",
    title: "m.title COLLATE NOCASE",
  };
  const sortRaw = String(input.sort_by ?? input.sort ?? "").trim().toLowerCase();
  const orderRaw = String(input.order ?? "").trim().toLowerCase();
  if (sortRaw && !SORT_COLUMNS[sortRaw]) return { ok: false, status: 400, error: "invalid_sort" };
  if (orderRaw && orderRaw !== "asc" && orderRaw !== "desc") {
    return { ok: false, status: 400, error: "invalid_order" };
  }
  const sortColumn = sortRaw ? SORT_COLUMNS[sortRaw] : null;
  const sortDir = orderRaw === "asc" ? "ASC" : "DESC";
  // The default order (no parameters) keeps pinned-first; an explicit `updated_at desc` is the
  // same list, so it keeps it too.
  const pinnedFirst = !sortColumn || (sortRaw === "updated_at" && orderRaw !== "asc");
  const orderBy = sortColumn
    ? pinnedFirst
      ? `ORDER BY m.pinned DESC, ${sortColumn} ${sortDir}, m.id ${sortDir}`
      : `ORDER BY ${sortColumn} ${sortDir}, m.id ASC`
    : "ORDER BY m.pinned DESC, m.updated_at DESC, m.id DESC";
  const keysetEligible = pinnedFirst;

  const cleanCell = (v: unknown) => String(v ?? "").replace(/[\r\n|]+/g, " ").trim();
  // Old image titles can end mid-URL at 120 characters. Read a bounded prefix only for likely photos.
  const listColumns = `m.id, m.title, m.summary_l0, m.tags_json, m.version, m.last_actor, m.updated_at, m.folder, m.pinned, m.status, m.superseded_by, m.superseded_at, m.expired_at, m.work_state, m.work_actor, m.work_until, m.work_at, m.work_note, LENGTH(m.content) AS content_chars,
    CASE WHEN m.superseded_by IS NOT NULL THEN (SELECT title FROM memos WHERE id = m.superseded_by) END AS canonical_title,
    CASE WHEN m.title LIKE '![%' OR m.title = '사진 메모' THEN substr(m.content, 1, 600) END AS cover_head`;
  // C3: every listed note carries whose voice it is (`human` or `agent`) so the web UI can
  // show a `🤖 muse` / `👤 owner` badge without re-implementing the naming rule.
  const humanActorsForRequest = await actorSet();
  const mapListRow = ({ cover_head, canonical_title, ...row }: Record<string, unknown>): Record<string, unknown> => {
    const src = String(cover_head ?? row.title).match(/!\[[^\]]*\]\(([^)]*)\)/)?.[1];
    if (src?.startsWith("/") && !src.startsWith("//") && !/[\\\u0000-\u001f\u007f-\u009f]/.test(src)) {
      row.cover_image_url = src;
    }
    return {
      ...row,
      ...validityFields(row, typeof canonical_title === "string" ? canonical_title : null, now),
      actor_kind: classifyActor(row.last_actor, humanActorsForRequest),
      // The work marker as one object (null on a note nobody claimed); the raw columns stay too.
      work: workFromRow(row as WorkColumns),
    };
  };
  const withSharedFlags = async (rows: Array<Record<string, unknown>>): Promise<Array<Record<string, unknown>>> => {
    if (rows.length === 0) return rows;
    const ids = rows.map((r) => String(r.id));
    const ph = ids.map(() => "?").join(",");
    const [shares, posts] = await Promise.all([
      deps.storage.query<LinkRow & { memo_id: string }>(
        `SELECT memo_id, expires_at, suspended_at FROM public_shares WHERE memo_id IN (${ph})`, ids,
      ).catch(() => null),
      visibilityPosts(deps.storage, ids),
    ]);
    const byId = shares && new Map(shares.map(row => [row.memo_id, row]));
    return rows.map((r) => {
      const link = linkVisibility(byId ? byId.get(String(r.id)) ?? null : undefined, now);
      const shared = link === "unknown" ? null : link === "live";
      return {
        ...r, expires_at: byId?.get(String(r.id))?.expires_at ?? null, shared, share_state: shared === null ? "unknown" : shared ? "public" : "private",
        visibility: noteVisibility(r, link, posts, now),
      };
    });
  };
  const toToon = (mode: string, total: number, echoOffset: number, rows: Array<Record<string, unknown>>) => {
    const header = `OK|mode=${mode}|total=${total}|limit=${limit}|offset=${echoOffset}${wantsSnippet ? "|snippet=1" : ""}${hidden ? `|retired_excluded=${hidden}` : ""}`;
    return [
      header,
      ...rows.map(
        (it) =>
          `${cleanCell(it.id)}|${cleanCell(it.title)}|${cleanCell(it.summary_l0)}${wantsSnippet ? `|${cleanCell(it.snippet ?? "")}` : ""}${it.expires_at ? `|${cleanCell(it.expires_at)}` : ""}`,
      ),
    ].join("\n");
  };

  if (!q) {
    // P1-5 keyset cursor; pinned notes come first, then newest-updated. Any other sort order
    // is offset-paged, because the cursor carries `pinned|updated_at|id`.
    const useKeyset = Boolean(listKeyset) && keysetEligible;
    const echoOffset = useKeyset ? 0 : pageOffset;
    const listSql = useKeyset
      ? `SELECT ${listColumns}
           FROM memos m
          WHERE ${scopeWhere}
            AND (m.pinned < ? OR (m.pinned = ? AND (m.updated_at < ? OR (m.updated_at = ? AND m.id < ?))))
          ${orderBy} LIMIT ?`
      : `SELECT ${listColumns}
           FROM memos m
          WHERE ${scopeWhere}
          ${orderBy} LIMIT ? OFFSET ?`;
    const listParams = useKeyset
      ? [...filterParams, listKeyset!.pinned, listKeyset!.pinned, listKeyset!.updatedAt, listKeyset!.updatedAt, listKeyset!.id, limit + 1]
      : [...filterParams, limit + 1, echoOffset];
    const [cntRows, fetched] = (await readBatch([
      { sql: `SELECT ${counts} FROM memos m WHERE ${baseWhere}`, params: filterParams },
      { sql: listSql, params: listParams },
    ])) as [Array<{ cnt: number }>, Array<Record<string, unknown>>];
    const total = count(cntRows);
    const items = await withSharedFlags((fetched.length > limit ? fetched.slice(0, limit) : fetched).map(mapListRow));
    const shaped = shapeRows(items, input.fields, input.max_tokens);
    // B-03 (2026-12-29 token/speed audit): the cursor follows the rows actually returned. A
    // `max_tokens` cut used to keep the cursor of the untruncated page, so every row dropped from
    // the payload was skipped by the next page (10 rows cut to 3 → next offset 10).
    const returned = shaped.items.length;
    const hasMore = fetched.length > returned;
    const last = items[returned - 1];
    const next_cursor = !hasMore || !last
      ? null
      : keysetEligible
        ? `${Number(last.pinned ?? 0)}|${String(last.updated_at)}|${String(last.id)}`
        // An offset cursor: the next page of a title/created order, which has no stable key.
        : `off|${echoOffset + returned}`;
    if (format === "toon") {
      return { ok: true, format: "toon", toon: toToon("list", total, echoOffset, shaped.items) };
    }
    return {
      ok: true,
      format: "json",
      payload: {
        ok: true,
        mode: "list",
        total,
        limit,
        offset: echoOffset,
        has_more: hasMore,
        next_cursor,
        items: shaped.items,
        estimated_tokens: shaped.estimated_tokens,
        ...limitClamped, ...exclusion(),
        ...(shaped.truncated ? { truncated: true } : {}),
      },
    };
  }

  const tokens = q
    .split(/\s+/)
    .map((t) => t.replace(/["'*()]/g, "").trim())
    .filter(Boolean);
  const noiseQuery = isNoiseQuery(q);

  // Vectorize and FTS5 now run together instead of one after the other. An exact id or a
  // `tag:` filter is a pure index lookup, so it does not pay for an embedding at all.
  const simpleQuery = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i.test(q.trim()) || /^(id|tag):/i.test(q.trim()) || idPrefixBounds(q) !== null;
  const wantsVector = Boolean(deps.vector) && tokens.length > 0 && pageOffset === 0 && !simpleQuery && !noiseQuery;
  const vectorPromise: Promise<Array<{ id: string; score: number }>> = wantsVector
    ? deps.vector!.search(q, Math.min(50, limit + 20)).catch(() => [])
    : Promise.resolve([]);

  // Filter before fusion and slicing so a retired vector hit cannot consume a page slot.
  let keyword = "0";
  let keywordParams: string[] = [];
  async function eligibleIds(ids: string[]) {
    const rows = await deps.storage.query<{ id: string; eligible: number; keyword: number }>(
      `SELECT m.id, ${match} AS eligible, (${keyword}) AS keyword FROM memos m
        WHERE ${baseWhere} AND m.id IN (SELECT value FROM json_each(?))`,
      [...keywordParams, ...filterParams, JSON.stringify(ids)],
    );
    const allowed = new Set(rows.filter(row => row.eligible).map(row => row.id));
    // Count the union, including matches beyond the bounded keyword ranking.
    for (const row of rows) {
      if (row.keyword) continue;
      if (row.eligible) total++;
      else if (validity === "active") hidden++;
    }
    return ids.filter(id => allowed.has(id));
  }

  // Step 1: FTS5 unicode61 / LIKE safe instr()
  let items: Array<Record<string, unknown>> = [];
  let total = 0;
  let mode = "keyword";

  // vooy QA #6/#7: a short id prefix (4–35 hex digits, hyphens optional) is a direct primary-key
  // range lookup — the FTS index holds no ids, so `q=f9048809` used to answer total:0 even when
  // GET /pages/f9048809 found the note. When no id matches, the ordinary keyword search runs.
  const idPrefix = idPrefixBounds(q);
  if (idPrefix) {
    const [cntRows, idRows] = (await readBatch([
      {
        sql: `SELECT ${counts} FROM memos m WHERE ${baseWhere} AND m.id >= ? AND m.id < ? AND m.id LIKE ? ESCAPE '\\'`,
        params: [...filterParams, idPrefix.lo, idPrefix.hi, idPrefix.pattern],
      },
      {
        sql: `SELECT ${listColumns}
                FROM memos m
               WHERE ${scopeWhere} AND m.id >= ? AND m.id < ? AND m.id LIKE ? ESCAPE '\\'
               ${orderBy} LIMIT ? OFFSET ?`,
        params: [...filterParams, idPrefix.lo, idPrefix.hi, idPrefix.pattern, limit, pageOffset],
      },
    ])) as [Array<{ cnt: number }>, Array<Record<string, unknown>>];
    const idTotal = count(cntRows);
    if (idTotal > 0) {
      items = idRows;
      total = idTotal;
      mode = "id";
    }
  }

  /**
   * Fuse the keyword ranking with the semantic one (reciprocal rank fusion, k=60).
   *
   * Called with whichever keyword list found something — FTS5 on D1, or the `instr()` scan on
   * a SQLite build without FTS5 — so the same hybrid behaviour exists on both. The scoped
   * SELECT re-checks permission and status, because a vector index can still remember a note
   * that was trashed after it was embedded.
   */
  const fuseWithVector = async (baseIds: string[]): Promise<boolean> => {
    if (baseIds.length === 0) return false;
    const vectorHits = await vectorPromise;
    if (vectorHits.length === 0) return false;
    const vectorIds = [...vectorHits].sort((a, b) => b.score - a.score).map((hit) => hit.id);
    const fused = reciprocalRankFusion([baseIds, await eligibleIds(vectorIds)]);
    const pageIds = fused.slice(pageOffset, pageOffset + limit);
    if (pageIds.length === 0) return false;
    const placeholders = pageIds.map(() => "?").join(",");
    const rows = await deps.storage.query<Record<string, unknown>>(
      `SELECT ${listColumns}
         FROM memos m WHERE ${scopeWhere} AND m.id IN (${placeholders})`,
      [...filterParams, ...pageIds],
    );
    const byId = new Map(rows.map((row) => [String(row.id), row]));
    const ordered = pageIds
      .map((id) => byId.get(id))
      .filter((row): row is Record<string, unknown> => Boolean(row));
    if (ordered.length === 0) return false;
    items = ordered;
    mode = "hybrid";
    return true;
  };

  if (total === 0 && tokens.length > 0) {
    const ftsExpr = tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(" AND ");
    try {
      // The page query is LIMIT/OFFSET-bounded, so its row count is a page size —
      // never the total. Count the whole match set in the same batch.
      // Statement 2 is the ranking the vector fusion fuses with (LIMIT 60) and is sent only when a
      // vector search was started (wantsVector): without a vector adapter it was 60 ids on every
      // keyword search that nothing ever read (S-04, 2026-12-29 token/speed audit).
      // Read the other way round, every search on D1 answered with 60 bare `{ id }` rows
      // and ignored limit/offset — the search list lost its titles (contract test 44).
      const ftsSpecs: Array<{ sql: string; params: Array<string | number | null> }> = [
        {
          sql: `SELECT ${counts}
                FROM memos_fts f
                JOIN memos m ON m.id = f.memo_id
                WHERE memos_fts MATCH ? AND ${baseWhere}`,
          params: [ftsExpr, ...filterParams],
        },
      ];
      if (wantsVector) {
        ftsSpecs.push({
          sql: `SELECT m.id
                FROM memos_fts f
                JOIN memos m ON m.id = f.memo_id
                WHERE memos_fts MATCH ? AND ${scopeWhere}
                ORDER BY bm25(memos_fts) LIMIT 60`,
          params: [ftsExpr, ...filterParams],
        });
      }
      ftsSpecs.push({
        sql: `SELECT ${listColumns}
              FROM memos_fts f
              JOIN memos m ON m.id = f.memo_id
              WHERE memos_fts MATCH ? AND ${scopeWhere}
              ORDER BY m.pinned DESC,
                       (CASE WHEN lower(m.title) = lower(?) THEN 1 ELSE 0 END) DESC,
                       bm25(memos_fts)
              LIMIT ? OFFSET ?`,
        params: [ftsExpr, ...filterParams, q.trim(), limit, pageOffset],
      });
      const ftsBatch = await readBatch(ftsSpecs);
      const countRows = ftsBatch[0] as Array<{ cnt: number }>;
      const rankRows = (wantsVector ? ftsBatch[1] : []) as Array<{ id: string }>;
      const pageRows = (wantsVector ? ftsBatch[2] : ftsBatch[1]) as Array<Record<string, unknown>>;
      const ftsTotal = count(countRows);
      if (ftsTotal || hidden) {
        keyword = "m.id IN (SELECT memo_id FROM memos_fts WHERE memos_fts MATCH ?)";
        keywordParams = [ftsExpr];
      }
      // Keep mode=fts even when this page is past the last hit (offset > total):
      // a non-zero total must not fall through to the LIKE/vector fallbacks.
      if (ftsTotal > 0) {
        items = pageRows;
        total = ftsTotal;
        mode = "fts";
        await fuseWithVector(rankRows.map((row) => String(row.id)));
      }
    } catch {
      // FTS5 table/module absent: fall back to instr()
    }
  }

  // LIKE fallback stays unfiltered only while nothing matched at all.
  if (total === 0 && tokens.length > 0) {
    const where = tokens.map(() => "(instr(lower(m.content), lower(?)) > 0 OR instr(lower(m.title), lower(?)) > 0)").join(" AND ");
    const params = tokens.flatMap((t) => [t, t]);
    const [cntRows, listRows] = (await readBatch([
      { sql: `SELECT ${counts} FROM memos m WHERE ${baseWhere} AND ${where}`, params: [...filterParams, ...params] },
      {
        sql: `SELECT ${listColumns}
              FROM memos m WHERE ${scopeWhere} AND ${where}
              ORDER BY m.pinned DESC,
                       (CASE WHEN lower(m.title) = lower(?) THEN 1 ELSE 0 END) DESC,
                       m.updated_at DESC
              LIMIT ? OFFSET ?`,
        params: [...filterParams, ...params, q.trim(), limit, pageOffset],
      },
    ])) as [Array<{ cnt: number }>, Array<Record<string, unknown>>];
    items = listRows;
    const previousHidden = hidden;
    total = count(cntRows);
    if (total || hidden > previousHidden) {
      keyword = where;
      keywordParams = params;
    }
    // No FTS5 on this host: the same fusion still applies to the scan's ranking.
    if (total > 0) await fuseWithVector(listRows.map((row) => String(row.id)));
  }

  // Step 2: VectorAdapter fallback, paged in vector-score order (only when keyword search found nothing).
  // A noise query stops before the semantic steps: no embedding, no AI expansion, no daily cap.
  if (total === 0 && deps.vector && !noiseQuery) {
    const topK = Math.min(limit + pageOffset, 50);
    // Reuse the search already started above (S-11): when it covers this page's K, a second
    // embedding call for the same query was made and the first promise thrown away.
    const prefetchedK = Math.min(50, limit + 20);
    const matches =
      wantsVector && prefetchedK >= topK
        ? await vectorPromise
        : await deps.vector.search(q, topK).catch(() => []);
    const seen = new Set<string>();
    const ranked = [...matches]
      .sort((a, b) => b.score - a.score)
      .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
    const ids = ranked.length ? await eligibleIds(ranked.map(m => m.id)) : [];
    if (ids.length > 0) {
      const ph = ids.map(() => "?").join(",");
      const rows = await deps.storage.query<Record<string, unknown>>(
        `SELECT ${listColumns}
           FROM memos m WHERE ${scopeWhere} AND m.id IN (${ph})`,
        [...filterParams, ...ids],
      );
      // `IN (...)` rows come back in table order: re-apply score order, then page.
      const byId = new Map(rows.map((row) => [String(row.id), row]));
      const ordered = ids
        .map((id) => byId.get(id))
        .filter((row): row is Record<string, unknown> => Boolean(row));
      total = ordered.length;
      if (total > 0) {
        items = ordered.slice(pageOffset, pageOffset + limit);
        mode = "semantic";
      }
    }
  }

  // Step 3: AI synonym expansion — counted and paged, and valid at any offset when nothing else matched.
  let expansionInfo: { source: string; used_today: number; daily_cap: number } | null = null;
  if (total === 0 && deps.ai && !noiseQuery) {
    const expansion = await expandQueryCached(q);
    expansionInfo = { source: expansion.source, used_today: expansion.used_today, daily_cap: expansion.daily_cap };
    const synonyms = expansion.keywords;
    if (synonyms.length > 0) {
      const where = synonyms.map(() => "(instr(lower(m.content), lower(?)) > 0 OR instr(lower(m.title), lower(?)) > 0)").join(" OR ");
      const params = synonyms.flatMap((s) => [s, s]);
      const [countRows, rows] = (await readBatch([
        { sql: `SELECT ${counts} FROM memos m WHERE ${baseWhere} AND (${where})`, params: [...filterParams, ...params] },
        {
          sql: `SELECT ${listColumns}
                FROM memos m WHERE ${scopeWhere} AND (${where})
                ORDER BY m.pinned DESC, m.updated_at DESC LIMIT ? OFFSET ?`,
          params: [...filterParams, ...params, limit, pageOffset],
        },
      ])) as [Array<{ cnt: number }>, Array<Record<string, unknown>>];
      total = count(countRows);
      if (total > 0) {
        items = rows;
        mode = "semantic";
      }
    }
  }

  // Nothing matched by any path: say so in the mode instead of leaving "keyword" on an empty
  // answer, so a caller can tell "no results" from "the keyword engine answered".
  if (total === 0) mode = "none";

  items = items.map(mapListRow);
  items = await withSharedFlags(items);
  // #5 Search match snippets: where in the body did `q` hit? One batched read of the page's
  // notes, then a ~100-char window around the first match + the block id + the match count.
  if (wantsSnippet && q && items.length > 0) {
    const ids = items.map((it) => String(it.id));
    const placeholders = ids.map(() => "?").join(",");
    const contentRows = await deps.storage
      .query<{ id: string; content: string }>(`SELECT id, content FROM memos WHERE id IN (${placeholders})`, ids)
      .catch(() => []);
    const contentById = new Map(contentRows.map((r) => [String(r.id), String(r.content ?? "")]));
    items = items.map((it) => {
      const info = buildSearchSnippet(contentById.get(String(it.id)) ?? "", q);
      return { ...it, snippet: info.snippet, matched_block_id: info.matched_block_id, match_count: info.match_count };
    });
  }
  const shaped = shapeRows(items, input.fields, input.max_tokens);
  const searchHasMore = total > pageOffset + shaped.items.length;
  const nextCursor = searchHasMore ? `off|${pageOffset + shaped.items.length}` : null;
  const semanticUsed = mode === "semantic" || mode === "hybrid";
  if (format === "toon") {
    return { ok: true, format: "toon", toon: toToon(mode, total, pageOffset, shaped.items) };
  }
  return {
    ok: true,
    format: "json",
    payload: {
      ok: true,
      mode,
      total,
      limit,
      offset: pageOffset,
      has_more: searchHasMore,
      next_cursor: nextCursor,
      ...(expansionInfo ? { ai_expansion: expansionInfo } : {}),
      ...(semanticUsed ? { semantic_used: true } : {}),
      ...(noiseQuery ? { semantic_skipped: "noise_query" } : {}),
      items: shaped.items,
      estimated_tokens: shaped.estimated_tokens,
      ...limitClamped, ...exclusion(),
      ...(shaped.truncated ? { truncated: true } : {}),
    },
  };
}

export function registerQueryRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { authenticate } = ctx;

    // 4. Query (FTS5 -> Vector -> AI synonym), scoped by status / folder / actor
    app.get(`${prefix}/query`, async (c) => {
      const authErr = await authenticate(c, false);
      if (authErr) return authErr;
      const outcome = await executeNoteQuery(ctx, {
        q: c.req.query("q"),
        limit: c.req.query("limit"),
        offset: c.req.query("offset"),
        cursor: c.req.query("cursor"),
        status: c.req.query("status"),
        folder: c.req.query("folder"),
        actor: c.req.query("actor"),
        tag: c.req.query("tag"),
        pinned: c.req.query("pinned"),
        visibility: c.req.query("visibility"),
        shared: c.req.query("shared"),
        sort_by: c.req.query("sort_by"),
        sort: c.req.query("sort"),
        order: c.req.query("order"),
        fields: c.req.query("fields"),
        max_tokens: c.req.query("max_tokens"),
        format: c.req.query("format"),
        snippet: c.req.query("snippet"),
        validity: c.req.query("validity"),
        work: c.req.query("work"),
      });
      if (!outcome.ok) return c.text(errText(outcome.error, outcome.status).body, outcome.status);
      if (outcome.format === "toon") {
        return respondTextWithEtag(c, outcome.toon, "text/plain; charset=utf-8");
      }
      return respondJsonWithEtag(c, outcome.payload);
    });

    // 4c. Incremental delta feed — everything that changed after a cursor.
    //
    // A client that syncs (an agent, a mirror, another device) should not refetch the whole
    // workspace to find three edited notes. `since` is the `updated_at` it saw last; the answer is
    // ordered oldest-first and `next_since` is the cursor for the next call. A note that was
    // trashed is reported as a tombstone in `deleted`.
}
