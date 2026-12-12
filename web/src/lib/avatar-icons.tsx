/**
 * The official pictures of the agents that live in this workspace.
 *
 * Before someone sets a face of their own, an agent that the product knows by name draws its own
 * mark instead of a hash-coloured initial — from the owner's own set of 128×128 transparent PNGs
 * in `public/avatars/`: the pickle mascot (`rina`, `rina2`, `pickle → pickle.png`), the fluffy
 * one (`muse`, `remy → muse.png`), the red bow-tied face (`manus-q → manus-q.png`), the glasses
 * blob (`keyring → keyring.png`) and the rounded-square radar mark (`hark → hark.png`). A name
 * nobody knows keeps the deterministic gradient avatar, so a new agent is still recognisable on
 * arrival.
 *
 * These are the *official* marks, not overrides: a face saved through 아바타 설정 wins over them
 * (`Avatar.tsx` checks the stored map first).
 *
 * Matching is deliberately loose — `rina`, `Rina`, `rina-main`, `rina2` and `리나` all find their
 * mark — because an actor id is a token, not a name.
 */

export type OfficialAvatarId = "owner" | "pickle" | "muse" | "remy" | "manus" | "keyring" | "hark";

export interface OfficialAvatar {
  id: OfficialAvatarId;
  /** Lower-case name fragments that resolve to this mark (matched on the first id token). */
  names: string[];
  label: string;
  ko: string;
  /** A static picture in `web/public`; without one the mark is drawn inline below. */
  image?: string;
}

/**
 * Order matters only for the settings list. `rina`/`rina2`/`pickle` share one mark on purpose:
 * they are the same household's assistants, and the pickle is the app's own symbol.
 */
export const OFFICIAL_AVATARS: OfficialAvatar[] = [
  {
    id: "owner",
    names: ["podobong", "포도봉", "owner-bootstrap", "owner-node", "owner"],
    label: "Podobong",
    ko: "포도봉",
    image: "/avatars/owner-pomeranian.png",
  },
  {
    id: "pickle",
    names: ["rina", "rina2", "lina", "pickle", "리나", "피클"],
    label: "Rina / Pickle",
    ko: "리나 · 피클",
    image: "/avatars/pickle.png",
  },
  {
    id: "muse",
    names: ["muse", "뮤즈"],
    label: "Muse",
    ko: "뮤즈",
    image: "/avatars/muse.png",
  },
  {
    id: "remy",
    names: ["remy", "레미"],
    label: "Remy",
    ko: "레미",
    image: "/avatars/remy.png",
  },
  {
    id: "manus",
    names: ["manus", "manus-q", "마누스", "마누스큐"],
    label: "Manus-Q",
    ko: "마누스큐",
    image: "/avatars/manus-q.png",
  },
  {
    id: "keyring",
    names: ["keyring", "키링"],
    label: "Keyring",
    ko: "키링",
    image: "/avatars/keyring.png",
  },
  {
    id: "hark",
    names: ["hark", "하크"],
    label: "Hark",
    ko: "하크",
    image: "/avatars/hark.png",
  },
];

const BY_NAME = new Map<string, OfficialAvatarId>();
for (const entry of OFFICIAL_AVATARS) for (const name of entry.names) BY_NAME.set(name, entry.id);

/**
 * `rina-main` → pickle, `Rina` → pickle, `muse` → muse, `someone-else` → null.
 * The first token is what is compared, so an actor id's scope suffix never hides its owner.
 */
export function officialAvatarId(label: string | null | undefined): OfficialAvatarId | null {
  const text = String(label ?? "").trim().toLowerCase();
  if (!text) return null;
  if (BY_NAME.has(text)) return BY_NAME.get(text) ?? null;
  for (const token of text.split(/[-_.:@+\s/]+/).filter(Boolean)) {
    const hit = BY_NAME.get(token);
    if (hit) return hit;
  }
  return null;
}

/** The static picture for a mark, if it has one (`pickle.png`, `muse.png`). */
export function officialAvatarImage(id: OfficialAvatarId): string | null {
  return OFFICIAL_AVATARS.find((item) => item.id === id)?.image ?? null;
}

/** The settings list, in a readable order, for a person who wants to see what exists. */
export function officialAvatarLabel(id: OfficialAvatarId, locale: "ko" | "en" | "ja" | "zh" | "es"): string {
  const entry = OFFICIAL_AVATARS.find((item) => item.id === id);
  if (!entry) return id;
  return locale === "ko" ? entry.ko : entry.label;
}

/**
 * One mark, drawn flat (no gradient ids) so two of them on one page can never collide. Each is a
 * soft disc with a 2-colour glyph that still reads at 14 px.
 */
export function OfficialAvatarSvg({
  id,
  size,
  className = "",
}: {
  id: OfficialAvatarId;
  size: number;
  className?: string;
}) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} className={`block rounded-full ${className}`} aria-hidden="true">
      {id === "pickle" && (
        <>
          <circle cx="16" cy="16" r="16" fill="#E9F3D6" />
          <g transform="rotate(-38 16 16)">
            <rect x="11.4" y="8.6" width="9.2" height="15" rx="4.6" fill="#7FAF45" />
            <circle cx="14.6" cy="12.6" r="1.15" fill="#AFCF77" />
            <circle cx="18.1" cy="16" r="1.15" fill="#AFCF77" />
            <circle cx="14.9" cy="19.6" r="1.15" fill="#AFCF77" />
          </g>
          <path d="M18.4 7.2c.7-1.4 2-2.2 3.5-2.2" stroke="#4E7124" strokeWidth="1.7" strokeLinecap="round" fill="none" />
        </>
      )}
      {id === "muse" && (
        <>
          <circle cx="16" cy="16" r="16" fill="#7C5CFF" />
          <path d="M16 5.5l2.6 7.9 7.9 2.6-7.9 2.6L16 26.5l-2.6-7.9L5.5 16l7.9-2.6z" fill="#FFFFFF" />
          <circle cx="23.5" cy="8.5" r="1.6" fill="#D9CCFF" />
        </>
      )}
      {id === "keyring" && (
        <>
          <circle cx="16" cy="16" r="16" fill="#E8A33D" />
          <circle cx="12.6" cy="12.2" r="4" fill="none" stroke="#FFFFFF" strokeWidth="2.5" />
          <path d="M15.4 15.4l8.2 8.2" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M20.6 20.6l2.1-2.1M23 23l2.1-2.1" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" />
        </>
      )}
      {id === "hark" && (
        <>
          <circle cx="16" cy="16" r="16" fill="#0E7490" />
          <path d="M8.6 20.5a8.4 8.4 0 0 1 14.8 0" stroke="#FFFFFF" strokeWidth="2" fill="none" strokeLinecap="round" />
          <path d="M12.2 20.5a4.6 4.6 0 0 1 7.6 0" stroke="#8CE0F2" strokeWidth="2" fill="none" strokeLinecap="round" />
          <circle cx="16" cy="20.5" r="2.1" fill="#FFFFFF" />
          <path d="M16 6.4v5.2" stroke="#8CE0F2" strokeWidth="2" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}
