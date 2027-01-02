import { withReadTiming } from "../http/timing.js";
import { parseReadOptionsFromQuery } from "../notes/read-options.js";
import { readNoteCore, readColumns, readShareState } from "../notes/read.js";
import { errText, errWithHint, hintsWanted } from "../errors.js";
import { validityState } from "../notes/validity.js";
import { etagMatches, weakEtagOf } from "../http/respond.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App, MemoRow } from "../types.js";
import { resolveMemoId } from "./notes.js";

export function registerNoteReadRoute(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate } = ctx;

  /** A short, quote-free token for a representation part of the ETag. */
  const repToken = (value: string) => weakEtagOf(value).replace(/^W\/"/, "").replace(/"$/, "");

  // The work marker (0017) changes what a page read returns without bumping `version`, so its
  // state + actor + expiry enter the ETag as a short ASCII token (the actor id may be Hangul).
  const workTag = (row: MemoRow) =>
    row.work_state
      ? `-W${weakEtagOf(`${row.work_state}|${row.work_actor ?? ""}|${row.work_until ?? ""}|${row.work_at ?? ""}|${row.work_note ?? ""}`).replace(/^W\/"/, "").replace(/"$/, "")}`
      : "";
  const pageEtag = (row: MemoRow, representation: string, format: string) =>
    `"v${row.version}-${row.updated_at}-${row.insight_updated_at ?? ""}${row.locked ? `-L${row.locked_at ?? ""}` : ""}${workTag(row)}${validityState(row) === "expired" ? "-expired" : ""}-${representation}-${format}"`;

  // HEAD /pages/:id — metadata only: ETag + X-Current-Version, no body (item #9).
  app.get(`${prefix}/pages/:id`, async (c, next) => {
    if (c.req.method !== "HEAD") return next();
    const resolved = await resolveMemoId(deps.storage, c.req.param("id") ?? "");
    const [authErr, row] = await Promise.all([
      authenticate(c, false),
      deps.storage.first<MemoRow>("SELECT id, version, updated_at, status, expired_at, superseded_by, insight_updated_at, locked, locked_at, work_state, work_actor, work_until, work_at, work_note FROM memos WHERE id = ?", [resolved.id]),
    ]);
    if (authErr) return authErr;
    if (!row) return c.body(null, 404);
    if (row.status === "trashed") return c.body(null, 404);
    const etag = pageEtag(row, "full", "json");
    const headers: Record<string, string> = {
      ETag: etag,
      "Cache-Control": "private, no-cache",
      Vary: "Authorization, If-None-Match, Accept-Encoding",
      "X-Current-Version": String(row.version),
      "X-Updated-At": String(row.updated_at),
      "Content-Type": "application/json; charset=utf-8",
    };
    if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304, headers);
    return c.body(null, 200, headers);
  });

    // 5. Read Page (ETag/304 per view+format, view=summary|outline|full|meta|status,
    // include=content_md|blocks|all|none, ?format=toon compact wire format,
    // ?since_version=<N> incremental diff, ?section=<heading>&depth&occurrence / ?from=bN&count=M
    // section/window read, ?todos=open|done|all, ?fields= projection)
    app.get(`${prefix}/pages/:id`, withReadTiming, async (c) => {
      // A short id prefix (`a897fccc`) resolves to its one note before the read below.
      const resolved = await resolveMemoId(deps.storage, c.req.param("id"));
      const id = resolved.id;
      const parsed = parseReadOptionsFromQuery(new URL(c.req.url).searchParams);
      // The token check and the row read do not depend on each other, and the staging D1 sits a
      // continent away from the edge: running the two together turns what used to be sequential
      // round trips into one. Nothing is returned unless the caller passes the check below.
      const [authErr, row] = await Promise.all([
        authenticate(c, false),
        deps.storage.first<MemoRow>(`SELECT ${parsed.ok ? readColumns(parsed.options) : "id, status"} FROM memos WHERE id = ?`, [id]),
      ]);
      if (authErr) return authErr;

      // M1: trashed notes are never served by a read endpoint. (`?reason=delete` used to
      // bypass this and leaked deleted notes to any reader.) Restore is the only way back.
      if (!row) return c.text(errText("page_not_found", 404).body, 404);
      if (row.status === "trashed") return c.text(errText("page_trashed", 404).body, 404);

      if (!parsed.ok) return c.text("ERR|" + parsed.code, 400);
      const { view, format, sinceVersion, fallback, maxBytes, foldRequested, foldRaw, hasSection,
        sectionParam, depth, occurrence, hasFrom, fromParam, countParam, hasTodos, todoFilter,
        regularMode, fieldsParam, include } = parsed.options;
      c.set("readMode", sinceVersion !== null ? "diff" : regularMode);

      // The ETag names the representation a caller is asking for, not just the row: `view`
      // (summary/outline/full/meta/status), the `since_version` of a diff, a section/window/todo slice,
      // a field projection and the wire `format` are all part of it, so a summary ETag can never
      // answer 304 to a full read that was never sent.
      // The insight and lock markers stay too: neither bumps `version`, and both change the read.
      let representation: string;
      if (sinceVersion !== null) representation = `d${sinceVersion}`;
      else if (hasSection) representation = `sec-${repToken(`${sectionParam}|${depth ?? "all"}|${occurrence}`)}`;
      else if (hasFrom) representation = `win-${fromParam || "start"}-${countParam}`;
      else if (hasTodos) representation = `todos-${todoFilter}`;
      else representation = view;
      if (fieldsParam) representation += `-f${repToken(fieldsParam.join(","))}`;
      if ((sinceVersion !== null || regularMode !== "status") && include !== "content_md") representation += `-inc${include}`;
      if (foldRequested) representation += `-fold${foldRaw.replace(/[^a-z0-9]/g, "")}`;
      if (fallback) representation += `-fb${fallback}`;
      if (maxBytes !== undefined) representation += `-mb${maxBytes}`;
      // Link and publication changes do not bump the memo version.
      const state = await readShareState(ctx, row, parsed.options);
      if (state) {
        representation += `-ws-${repToken(JSON.stringify(state))}`;
      }
      const etag = pageEtag(row, representation, format);
      const baseHeaders: Record<string, string> = {
        ETag: etag,
        "Cache-Control": "private, no-cache",
        Vary: "Authorization, If-None-Match, Accept-Encoding",
        "X-Current-Version": String(row.version),
      };
      if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304, baseHeaders);
      const result = await readNoteCore(ctx, row, { ...parsed.options, state });
      if (!result.ok) {
        const { code, hint, status, extra } = result;
        const error = "ERR|" + code;
        if (code === "invalid_max_bytes") return c.text(error, 400);
        if (maxBytes !== undefined) {
          const json = hintsWanted(c);
          const wire = json ? JSON.stringify({ ok: false, error, hint, ...extra }) : `${error}\n${hint}`;
          if (new TextEncoder().encode(wire).byteLength > maxBytes) {
            return json ? c.json({ ok: false, error }, status) : c.text(error, status);
          }
        }
        return errWithHint(c, code, status, hint, extra);
      }
      c.set("readMode", result.mode);
      return c.body(result.wire, 200, {
        ...baseHeaders, "Content-Type": format === "toon" ? "text/plain; charset=utf-8" : "application/json",
      });
    });

}
