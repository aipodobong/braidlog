// The workspace half of the Markdown lint: the text checks come from `lib/markdown-lint.ts`,
// and the one check that needs the database — is there a note with this `[[title]]`? — lives here.
//
// It is deliberately a read-only side channel: a save never waits on it for its answer, and a
// failure inside it can only remove warnings, never fail the write.
import { findMissingWikilinks, lintMarkdown } from "../../lib/markdown-lint.js";
import { wikilinkKey } from "../../lib/note-utils.js";
import { knownMentionActors, unknownMentionWarnings } from "./guardrails.js";
import type { AppDeps } from "../types.js";

/** Titles this workspace knows, normalised to the key a wikilink resolves on. */
export function createMarkdownLint(deps: AppDeps, actorSet?: () => Promise<Iterable<string>>) {
  /** One indexed query per save, capped by the caller's link count (60). */
  async function knownTitles(keys: string[]): Promise<Set<string>> {
    if (keys.length === 0) return new Set();
    const placeholders = keys.map(() => "?").join(", ");
    const rows = await deps.storage.query<{ title: string }>(
      `SELECT DISTINCT title FROM memos
        WHERE status != 'trashed' AND LOWER(TRIM(title)) IN (${placeholders})`,
      keys,
    );
    const known = new Set<string>();
    for (const row of rows) known.add(wikilinkKey(row.title ?? ""));
    return known;
  }

  /**
   * Warnings for a body that is about to be stored (or was just stored): the text checks plus
   * every `[[link]]` that resolves to nothing. `ownTitle` is the title this body will carry, so a
   * note linking to itself is not reported as dangling.
   */
  async function lintNote(markdown: string, ownTitle?: string | null) {
    const base = lintMarkdown(markdown);
    let missing: Awaited<ReturnType<typeof findMissingWikilinks>> = [];
    try {
      missing = await findMissingWikilinks(markdown, knownTitles, ownTitle ?? null);
    } catch {
      // A lint pass that cannot read the titles reports the text checks only.
    }
    // A handle like `@hark에게` resolves to `hark`; one that matches no actor is a warning.
    let unknownMentions: Awaited<ReturnType<typeof unknownMentionWarnings>> = [];
    if (actorSet) {
      try {
        const directory = await knownMentionActors(deps, await actorSet());
        unknownMentions = unknownMentionWarnings(markdown, directory);
      } catch {
        // Cannot read the actor list: report the text and link checks only.
      }
    }
    const warnings = [...base.warnings, ...missing, ...unknownMentions].sort((a, b) => a.line - b.line);
    return { warnings, counts: { ...base.counts, wikilinks: missing.length } };
  }

  return { lintNote, knownTitles };
}
