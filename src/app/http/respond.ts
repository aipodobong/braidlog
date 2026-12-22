// Shaping a JSON answer: weak ETags/304 and the token-budget projection.
import type { Context } from "hono";
import { parseFieldsParam, projectFields, trimToTokenBudget } from "../../lib/search.js";
import { intParam } from "../../lib/params.js";

// --- Weak ETag / 304 conditional responses for list surfaces ---
function weakEtagOf(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ ((i & 0xff) << 8);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const hashHex = (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
  return `W/"${text.length.toString(16)}-${hashHex}"`;
}

/** Does an `If-None-Match` header name this ETag? Weak prefixes (`W/`) are ignored on both sides. */
function etagMatches(ifNoneMatch: string | undefined, etag: string): boolean {
  const header = (ifNoneMatch ?? "").trim();
  if (!header) return false;
  const bare = (value: string) => value.trim().replace(/^W\//i, "");
  return header
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === "*" || bare(part) === bare(etag));
}

function respondJsonWithEtag(c: Context, body: unknown): Response {
  const text = JSON.stringify(body);
  const etag = weakEtagOf(text);
  if (etagMatches(c.req.header("if-none-match"), etag)) {
    return c.body(null, 304, { ETag: etag, "Cache-Control": "no-cache", Vary: "Authorization" });
  }
  return c.body(text, 200, {
    ETag: etag,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-cache",
    Vary: "Authorization",
  });
}

/**
 * ETag/304 for a text (or JSON serialized elsewhere) answer.
 *
 * `format=toon` used to go out with no ETag at all, so a client that picked the compact wire
 * format gave up the 304 it would have had in JSON. Both formats now carry an ETag computed over
 * the bytes actually sent, so the representation is part of the validator by construction.
 */
function respondTextWithEtag(
  c: Context,
  text: string,
  contentType: string,
  opts?: { cacheControl?: string; vary?: string; extraHeaders?: Record<string, string> },
): Response {
  const etag = weakEtagOf(text);
  const headers: Record<string, string> = {
    ETag: etag,
    "Cache-Control": opts?.cacheControl ?? "no-cache",
    Vary: opts?.vary ?? "Authorization",
    ...(opts?.extraHeaders ?? {}),
  };
  if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304, headers);
  return c.body(text, 200, { ...headers, "Content-Type": contentType });
}

/**
 * Apply a caller's projection (`fields=a,b`) and token budget (`max_tokens=800`) to a page of
 * rows. Tokenomics v2: an agent that only needs `id,title` should not pay for summaries, and a
 * caller with a fixed context window gets the top rows plus `truncated: true` instead of a
 * payload it has to cut itself.
 */
function shapeRows(
  rows: Array<Record<string, unknown>>,
  fieldsRaw: string | null | undefined,
  maxTokensRaw: string | number | null | undefined,
): {
  items: Array<Record<string, unknown>>;
  truncated: boolean;
  estimated_tokens: number;
} {
  const fields = parseFieldsParam(fieldsRaw ?? undefined);
  // vooy QA #3/#7: list rows carry `tags_json` (the stored JSON string), while the note read
  // calls the same list `tags`. Asking for `fields=...,tags` therefore returned nothing. When
  // `tags` is requested, derive it from `tags_json` before the projection (and keep the shape
  // predictable: requested fields always come back, absent ones as null).
  let source = rows;
  if (fields?.includes("tags")) {
    source = rows.map((row) => {
      if (Object.hasOwn(row, "tags") || !Object.hasOwn(row, "tags_json")) return row;
      let tags: string[] = [];
      try {
        const parsed = JSON.parse(String(row.tags_json ?? "[]")) as unknown;
        if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === "string");
      } catch {
        tags = [];
      }
      return { ...row, tags };
    });
  }
  const projected = fields ? projectFields(source, fields) : source;
  const rawMax = intParam(maxTokensRaw === undefined || maxTokensRaw === null ? undefined : String(maxTokensRaw), 0, 0, 200_000);
  const budget = trimToTokenBudget(projected, Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 0);
  return { items: budget.items, truncated: budget.truncated, estimated_tokens: budget.estimated_tokens };
}

function shapePage(c: Context, rows: Array<Record<string, unknown>>) {
  return shapeRows(rows, c.req.query("fields"), c.req.query("max_tokens"));
}

/**
 * Add the insight columns on first use.
 *
 * `wrangler d1 migrations apply` needs the D1 permission, which a deploy-only token does not
 * have; the Worker adds these columns itself the first time an insight is stored (the same
 * on-demand pattern as the human-auth tables). Every statement is idempotent in effect: a
 * column that already exists raises and is ignored.
 */

/**
 * Does this caller want JSON error details? `?format=json` (the existing opt-in) or an
 * `Accept: application/json` header (what most agent HTTP clients send by default).
 */
function wantsJson(c: {
  req: { header: (name: string) => string | undefined; query: (name: string) => string | undefined };
}): boolean {
  if ((c.req.query("format") ?? "").trim().toLowerCase() === "json") return true;
  return /application\/json/i.test(c.req.header("accept") ?? "");
}

export { weakEtagOf, etagMatches, respondJsonWithEtag, respondTextWithEtag, shapeRows, shapePage, wantsJson };
