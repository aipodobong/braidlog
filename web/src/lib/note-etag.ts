/**
 * The ETag the server stamps on a full JSON page read (`src/app/routes/notes.ts`):
 *
 *   "v<version>-<updated_at>-<insight_updated_at>[-L<locked_at>]-<view>-<format>"
 *
 * The note cache stores the header the server actually sent and sends it back as
 * `If-None-Match`; this rebuild is the fallback for bodies saved before the header was kept and
 * for details the app produced itself (a patch, a save response). It must stay identical to the
 * server's full-JSON shape or revalidation drops back to 200 full bodies (the 2026-12-19
 * regression fixed on 2026-12-21). `tests/qa-note-etag-contract.test.ts` pins the two together.
 */
import type { MemoDetail } from "../types";

export function noteDetailEtag(detail: MemoDetail): string {
  const lock = detail.locked ? `-L${detail.locked_at ?? ""}` : "";
  return `"v${detail.version}-${detail.updated_at}-${detail.insight_updated_at ?? ""}${lock}-full-json"`;
}
