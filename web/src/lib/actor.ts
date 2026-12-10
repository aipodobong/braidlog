export type ActorKind = "human" | "agent";

/**
 * C3: whose voice a note or comment is.
 *
 * The server classifies `last_actor`/`author` into `actor_kind` (`human` | `agent`) and the
 * client trusts that field whenever it is present. The fallback rule below only exists for an
 * old response, so the client keeps the same generic owner words and lets a deployment add its
 * own people at build time with `VITE_HUMAN_ACTORS` (comma-separated) — no personal handle is
 * baked into the source.
 */
const DEFAULT_HUMAN_ACTORS = ["human", "owner", "admin", "user", "web", "ui"];

const viteEnv = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;

const HUMAN_ACTORS = new Set([
  ...DEFAULT_HUMAN_ACTORS,
  ...String(viteEnv?.VITE_HUMAN_ACTORS ?? "")
    .split(",")
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean),
]);

export function actorKind(actor: string | null | undefined, serverKind?: string | null): ActorKind {
  if (serverKind === "human" || serverKind === "agent") return serverKind;
  const id = String(actor ?? "").trim().toLowerCase();
  if (!id) return "human";
  if (HUMAN_ACTORS.has(id)) return "human";
  if (/^(human|user|owner)[-_:. ]/.test(id)) return "human";
  return "agent";
}

/**
 * The name a person reads, when the stored id is an infrastructure word rather than a name.
 *
 * The bootstrap token is minted as `owner-bootstrap` (and the Node server as `owner-node`), which
 * is what the API and the activity log must keep saying — but as a byline under every note it
 * read as a machine id. The owner's assistant is Rina, so a card, a comment and the account menu
 * all say Rina while the token identity stays untouched.
 */
const DISPLAY_NAMES: Record<string, string> = {
  "owner-bootstrap": "Rina",
  "owner-node": "Rina",
  "demo-visitor": "Demo visitor",
};

export function actorName(actor: string | null | undefined): string {
  const name = String(actor ?? "").trim();
  if (!name) return "?";
  return DISPLAY_NAMES[name.toLowerCase()] ?? name;
}

/** `🤖 muse` for an agent, `👤 owner` for a person — one badge used by every surface. */
export function actorLabel(actor: string | null | undefined, _kind?: ActorKind): string {
  const name = String(actor ?? "").trim() || "?";
  const kind = actorKind(actor, _kind);
  return `${kind === "agent" ? "🤖" : "👤"} ${name}`;
}
