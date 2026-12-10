/**
 * Who gets a row in 아바타 설정.
 *
 * Pure and dependency-light on purpose: the workspace controller imports it on every render, so
 * it must not drag the modal (or its icons) into the entry chunk. The signed-in person comes
 * first; after that, an actor appears once however many places it wrote.
 */
import { actorKind, type ActorKind } from "./actor";

export interface AvatarActor {
  id: string;
  kind: ActorKind;
  /** Set when this row is the signed-in person. */
  me?: boolean;
}

export function avatarActorList(
  myName: string | null,
  myRole: string | null,
  actors: Array<{ name: string; kind: string }>,
  known: Array<{ id: string; kind: ActorKind }> = [],
): AvatarActor[] {
  const out: AvatarActor[] = [];
  const seen = new Set<string>();
  const push = (id: string, kind: ActorKind, me = false) => {
    const key = id.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ id: id.trim(), kind, me });
  };
  if (myName) push(myName, "human", true);
  for (const agent of known) push(agent.id, agent.kind);
  for (const actor of actors) {
    if (!actor.name) continue;
    push(actor.name, actorKind(actor.name, actor.kind));
  }
  // A workspace with no note yet still offers the person, so the menu is never empty.
  void myRole;
  return out;
}
