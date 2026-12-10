/**
 * A deterministic avatar: the same actor always draws the same picture.
 *
 * There is no avatar service and no photo behind a token id, so the picture is derived from the
 * name itself — two hues from a stable hash, a soft diagonal gradient, and the first letter. That
 * keeps it offline, instant and identical after a reload (a random seed would make the same
 * person change face on every open). An agent carries a small spark badge so the kind reads
 * without colour alone; the human/agent text label is still rendered beside it everywhere.
 */

import { useId } from "react";
import { actorKind, actorName } from "../lib/actor";
import type { ActorKind } from "../lib/actor";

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
