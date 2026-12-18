// Isolate-memory cache for agent token lookups.
//
// Every authenticated call used to pay one D1 read for its token row (~180 ms on staging, where
// D1 sits a continent away from the edge). A token that never expires does not change between
// calls unless an admin edits or revokes it through `/api/v1/tokens`, so its row is kept for 60
// seconds in module memory (which lives as long as the Worker isolate) and dropped at once when
// the admin token routes change it (`invalidateAgentToken`).
//
// Tokens that carry an expiry are deliberately NOT cached: their clock must be read from the row
// every time so an expiry takes effect at the second it was set for, even when a database update
// happened outside the API.
//
// The cache is module scope on purpose. `worker.ts` builds a fresh app (and a fresh auth helper)
// per request, so a per-app cache would be empty on every call and save nothing.
export interface CachedAgentToken {
  agentId: string;
  role: "read" | "write" | "admin";
  allowedFolders: string[] | null;
  commentOnly: boolean;
}

const TOKEN_CACHE_TTL_MS = 60_000;
const TOKEN_CACHE_MAX = 512;
const cache = new Map<string, { entry: CachedAgentToken; cachedAt: number }>();

export function getCachedAgentToken(hash: string): CachedAgentToken | null {
  const hit = cache.get(hash);
  if (!hit) return null;
  if (Date.now() - hit.cachedAt >= TOKEN_CACHE_TTL_MS) {
    cache.delete(hash);
    return null;
  }
  return hit.entry;
}

export function setCachedAgentToken(hash: string, entry: CachedAgentToken): void {
  if (cache.size >= TOKEN_CACHE_MAX) {
    const now = Date.now();
    for (const [key, value] of cache) {
      if (now - value.cachedAt >= TOKEN_CACHE_TTL_MS) cache.delete(key);
    }
    while (cache.size >= TOKEN_CACHE_MAX) {
      const oldest = cache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  cache.set(hash, { entry, cachedAt: Date.now() });
}

/** Drop one token's cached row (role/scope change, revocation). */
export function invalidateAgentToken(hash: string): void {
  cache.delete(hash);
}

/** Test/ops helper: forget every cached token row. */
export function clearAgentTokenCache(): void {
  cache.clear();
}

export const AGENT_TOKEN_CACHE_TTL_MS = TOKEN_CACHE_TTL_MS;
