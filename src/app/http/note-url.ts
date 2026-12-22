// The human-facing address of a note: `/?note=<id>` is what the web app opens for an outside
// link (see `web/src/lib/note-link.ts`; a comment notification adds `#comments`). Write answers
// carry it so an agent never has to reverse-engineer the rule from the JS bundle (vooy QA #3).
export function noteWebUrl(id: string, opts?: { comments?: boolean }): string {
  return `/?note=${encodeURIComponent(id)}${opts?.comments ? "#comments" : ""}`;
}
