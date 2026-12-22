// The documented wire format (`ERR|<code>`) and the batch-result reader it relies on.
function errText(code: string, status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 503) {
  return { body: `ERR|${code}`, status };
}

/**
 * A 4xx/5xx answer that explains itself in one short line.
 *
 * The plain wire format keeps `ERR|<code>` as its first line so every existing client keeps
 * reading the code the same way, and adds the hint on the next line. A caller that asked for
 * JSON (`Accept: application/json` or `?format=json`) gets the structured form instead:
 * `{ ok: false, error: "ERR|<code>", hint, ...extra }`. Callers that send a wrong field name
 * (vooy QA: `title`/`content_md` on ingest, `body` on a comment) used to see only the bare code.
 */
type HintContext = {
  req: { header: (name: string) => string | undefined; query: (name: string) => string | undefined };
  json: (body: Record<string, unknown>, status: number) => Response;
  text: (body: string, status: number) => Response;
};

function hintsWanted(c: HintContext): boolean {
  if ((c.req.query("format") ?? "").trim().toLowerCase() === "json") return true;
  return /application\/json/i.test(c.req.header("accept") ?? "");
}

function errWithHint(
  c: HintContext,
  code: string,
  status: 400 | 404 | 409 | 413 | 500 | 503,
  hint: string,
  extra: Record<string, unknown> = {},
): Response {
  if (hintsWanted(c)) {
    return c.json({ ok: false, error: `ERR|${code}`, hint, ...extra }, status);
  }
  return c.text(`ERR|${code}\n${hint}`, status);
}

/**
 * The keys a caller actually sent, sorted and capped: enough to spot `content_md` where
 * `content` was expected without echoing a 1 MiB payload back into the error.
 */
function receivedFields(body: unknown): string[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  return Object.keys(body as Record<string, unknown>).sort().slice(0, 20);
}

/**
 * Rows touched by one statement of `storage.batch()`. Both adapters answer a write with the
 * affected-row count (`{ changes }`) and a SELECT with its rows, so a batch can carry the
 * optimistic-lock UPDATE and its conditional snapshot INSERT and still report a 409.
 */
function batchChanges(entry: unknown): number {
  if (entry && typeof entry === "object" && "changes" in (entry as Record<string, unknown>)) {
    const n = (entry as { changes?: unknown }).changes;
    return typeof n === "number" ? n : 0;
  }
  return Array.isArray(entry) ? entry.length : 0;
}

export { errText, errWithHint, hintsWanted, receivedFields, batchChanges };
