/**
 * The addresses a note can arrive on from outside the app.
 *
 * A web-push notification opens `/?note=<id>` (a comment carries `#comments`, see
 * `src/lib/web-push.ts`), a shared link is `/memo/<id>`, and an older link may say `/?id=<id>`.
 * The boot route, `popstate` and the service worker message all go through this one parser so
 * the query form and the path form can never disagree about which note is meant.
 */

export interface NoteLinkTarget {
  id: string;
  /** The link asked for the discussion under the note (a comment notification lands here). */
  comments: boolean;
}

export interface LocationLike {
  pathname: string;
  search: string;
  hash: string;
}

const NOTE_PATH_RE = /^\/memo\/([^/]+)\/?$/;

function cleanId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

function decodeId(raw: string): string | null {
  try {
    return cleanId(decodeURIComponent(raw));
  } catch {
    return cleanId(raw);
  }
}

function isCommentsHash(hash: string): boolean {
  return /^#comments(?:$|[?&/])/i.test(hash);
}

/** Read the note a pathname + search + hash points at, or null when it points at nothing. */
export function noteTargetFromLocation(loc: LocationLike): NoteLinkTarget | null {
  const comments = isCommentsHash(loc.hash ?? "");
  const pathMatch = (loc.pathname ?? "").match(NOTE_PATH_RE);
  if (pathMatch) {
    const id = decodeId(pathMatch[1]);
    return id ? { id, comments } : null;
  }
  // The query form only belongs on the app root: a public share page (`/p/...`) keeps its own
  // address and must never open a private note behind it.
  if (loc.pathname !== "/" && loc.pathname !== "/index.html") return null;
  const params = new URLSearchParams(loc.search ?? "");
  const id = cleanId(params.get("note")) ?? cleanId(params.get("id"));
  return id ? { id, comments } : null;
}

/**
 * Read a note link from an absolute or relative URL. When `sameOrigin` is given, an address on
 * another origin is refused — a message from the service worker should only ever name this app.
 */
export function noteTargetFromUrl(raw: string, base: string, sameOrigin = false): NoteLinkTarget | null {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return null;
  }
  if (sameOrigin) {
    let baseOrigin: string;
    try {
      baseOrigin = new URL(base).origin;
    } catch {
      return null;
    }
    if (url.origin !== baseOrigin) return null;
  }
  return noteTargetFromLocation({ pathname: url.pathname, search: url.search, hash: url.hash });
}

/** The canonical address a note opens on: `/memo/<id>` (with `#comments` when asked). */
export function notePath(id: string, comments = false): string {
  return `/memo/${encodeURIComponent(id)}${comments ? "#comments" : ""}`;
}
