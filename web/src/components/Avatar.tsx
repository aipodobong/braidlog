/**
 * The face beside a name.
 *
 * Three sources, in this order:
 *
 *   1. the face this workspace set for the actor (`actor_avatars`, via `useAvatars()`);
 *   2. the official mark of an agent the product knows by name (Rina/Pickle, Muse, Keyring,
 *      Hark, Remy — see `avatar-icons.tsx`);
 *   3. the deterministic picture derived from the name itself.
 *
 * The deterministic one is the floor, not the default: two hues from a stable FNV-1a hash, a soft
 * diagonal gradient and the first letter. That keeps an unknown actor offline, instant and
 * identical after a reload (a random seed would make the same person change face on every open),
 * and an agent still carries a small spark badge. The human/agent word is always rendered beside
 * the picture, so nothing here is the only signal of who is speaking.
 */

import { useId, useState } from "react";
import { actorKind, actorName } from "../lib/actor";
import type { ActorKind } from "../lib/actor";
import { officialAvatarId, officialAvatarImage, OfficialAvatarSvg } from "../lib/avatar-icons";
import { avatarValueFor, avatarSourceType, safeAvatarValue, useAvatars } from "../lib/avatars";

/** FNV-1a: tiny, deterministic, and stable across engines (a `Math.random` seed is not). */
function hashName(name: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function Avatar({
  name,
  kind,
  size = 18,
  className = "",
}: {
  name: string | null | undefined;
  kind?: ActorKind | string | null;
  size?: number;
  className?: string;
}) {
  // Subscribed even when this actor has no face: a save anywhere re-renders every avatar once.
  useAvatars();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const raw = String(name ?? "").trim();
  const label = actorName(raw);
  const resolved = actorKind(raw, typeof kind === "string" ? kind : null);
  const hash = hashName(label.toLowerCase() || "?");
  const hue = hash % 360;
  // A second hue 42° away keeps the two-stop gradient from reading as one flat colour, and the
  // light/dark pair holds AA contrast for the initial in every theme.
  const hue2 = (hue + 42) % 360;
  const gradientId = `sn2-av-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const initial = (label.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();

  const custom = safeAvatarValue(avatarValueFor(raw) ?? avatarValueFor(label));
  if (custom && custom !== failedSrc) {
    if (avatarSourceType(custom) === "emoji") {
      const glyph = custom.slice(6).trim();
      return (
        <span
          className={`relative inline-flex shrink-0 items-center justify-center rounded-full ${className}`}
          style={{
            width: size,
            height: size,
            fontSize: Math.max(10, Math.round(size * 0.62)),
            lineHeight: 1,
            backgroundColor: "var(--surface-2, var(--surface))",
            border: "1px solid var(--border)",
          }}
          aria-hidden="true"
        >
          <span className="block leading-none">{glyph}</span>
        </span>
      );
    }
    return (
      <span
        className={`relative inline-flex shrink-0 items-center justify-center ${className}`}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <img
          src={custom}
          alt=""
          width={size}
          height={size}
          className="block rounded-full object-cover"
          style={{ width: size, height: size, backgroundColor: "var(--surface-2, var(--surface))" }}
          referrerPolicy="no-referrer"
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(custom)}
        />
      </span>
    );
  }

  const official = officialAvatarId(label);
  const officialPicture = official ? officialAvatarImage(official) : null;
  // A picture that failed to load falls through to the same mark drawn inline, then to the
  // deterministic avatar — a missing file never leaves an empty hole beside a name.
  if (official && (!officialPicture || officialPicture !== failedSrc)) {
    return (
      <span
        className={`relative inline-flex shrink-0 items-center justify-center ${className}`}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        {officialPicture ? (
          <img
            src={officialPicture}
            alt=""
            width={size}
            height={size}
            // The official PNGs are cut-outs with transparency, so the shape is the picture's:
            // rounding it would turn Hark's rounded square into a circle and clip the others.
            className="block object-contain"
            style={{ width: size, height: size }}
            draggable={false}
            decoding="async"
            onError={() => setFailedSrc(officialPicture)}
          />
        ) : (
          <OfficialAvatarSvg id={official} size={size} />
        )}
      </span>
    );
  }

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 32 32" width={size} height={size} className="block rounded-full">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={`hsl(${hue} 62% 52%)`} />
            <stop offset="100%" stopColor={`hsl(${hue2} 58% 38%)`} />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="16" fill={`url(#${gradientId})`} />
        <text
          x="16"
          y="16"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize="14"
          fontWeight="700"
          fill="#ffffff"
          style={{ fontFamily: "inherit" }}
        >
          {initial}
        </text>
        {resolved === "agent" && (
          <g>
            <circle cx="25.5" cy="25.5" r="6" fill="var(--bg)" />
            <text
              x="25.5"
              y="26"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize="8"
              fill="var(--accent)"
            >
              ✦
            </text>
          </g>
        )}
      </svg>
    </span>
  );
}
