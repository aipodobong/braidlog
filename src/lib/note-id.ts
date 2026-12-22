// Short note ids: a chat line or log often copies the first 8 hex characters (`f9048809`) of a
// UUID. Both `/pages/:id` and `/query?q=<short8>` resolve such a prefix through the same rule:
// hyphens are optional, the canonical UUID shape decides where they sit, and the lookup is a
// primary-key range (`id >= prefix AND id < prefix\uffff`).

const ID_PREFIX_RE = /^[0-9a-f]{4,35}$/i;
const DASHED_ID_PREFIX_RE = /^[0-9a-f-]{4,35}$/i;

/** Re-spell a short id in the canonical UUID shape (`8-4-4-4-12`). */
export function canonicalIdPrefix(digits: string): string {
  const hex = digits.replace(/-/g, "").toLowerCase();
  let out = "";
  for (let i = 0; i < hex.length; i += 1) {
    if (i === 8 || i === 12 || i === 16 || i === 20) out += "-";
    out += hex[i];
  }
  return out;
}

/** A query string that looks like a note-id prefix (4–35 hex digits, hyphens optional). */
export function idPrefixBounds(raw: string): { prefix: string; lo: string; hi: string; pattern: string } | null {
  const id = raw.trim();
  if (!id) return null;
  const withoutDashes = id.replace(/-/g, "");
  if (!ID_PREFIX_RE.test(withoutDashes)) return null;
  if (id.includes("-") && !DASHED_ID_PREFIX_RE.test(id)) return null;
  const prefix = canonicalIdPrefix(withoutDashes);
  return { prefix, lo: prefix, hi: `${prefix}\uffff`, pattern: `${prefix}%` };
}
