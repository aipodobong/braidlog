// True when a body still holds the conflict markers merge3() inserts for a manual decision.
// Fenced code blocks and inline code are removed first so Markdown examples never trigger it.
export function hasMergeMarkers(body: string): boolean {
  if (!body.includes("<<<<<<< mine")) return false;
  const text = body
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1\s*$/gm, "")
    .replace(/`[^`]*`/g, "");
  return /^<<<<<<< mine\r?\n[\s\S]*?^=======\r?\n[\s\S]*?^>>>>>>> theirs\r?$/m.test(text);
}
